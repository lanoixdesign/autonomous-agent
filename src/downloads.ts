/**
 * Shared download helpers: resumable download with SHA-256/size checks, gunzip, and archive extraction.
 * Used by the local orchestrator engine (local-engine.ts) and the optional video module (src/video/).
 * Nothing here downloads on its own: callers decide when (the video module only after a user click).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

export class DownloadError extends Error {
  code: string;
  constructor(code: string, message = '') {
    super(message || code);
    this.code = code;
  }
}

export async function sha256File(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve());
  });
  return h.digest('hex');
}

/**
 * Download `url` to `dest` with resume (dest + '.part' and an HTTP Range request), progress and an
 * optional SHA-256 check. A finished file is marked with dest + '.ok' so it is not hashed again.
 */
export async function downloadFile(
  url: string,
  dest: string,
  opts: { sha256?: string; size?: number; signal?: AbortSignal; onProgress?: (received: number, total: number) => void; fetchImpl?: typeof fetch } = {}
): Promise<void> {
  const okMark = dest + '.ok';
  if (fs.existsSync(dest) && fs.existsSync(okMark) && (!opts.sha256 || fs.readFileSync(okMark, 'utf-8').trim() === opts.sha256)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + '.part';
  const doFetch = opts.fetchImpl || fetch;
  let start = fs.existsSync(part) ? fs.statSync(part).size : 0;
  if (opts.size && start > opts.size) {
    fs.rmSync(part, { force: true });
    start = 0;
  }
  if (!opts.size || start < opts.size) {
    const res = await doFetch(url, { headers: start ? { Range: `bytes=${start}-` } : {}, signal: opts.signal, redirect: 'follow' });
    if (res.status === 416 && opts.size && start === opts.size) {
      // already complete
    } else {
      if (!res.ok || !res.body) throw new DownloadError('download_failed', `HTTP ${res.status}`);
      if (start && res.status !== 206) start = 0; // server ignored Range: restart from scratch
      const len = Number(res.headers.get('content-length') || 0);
      const total = opts.size || (len ? start + len : 0);
      const out = fs.createWriteStream(part, { flags: start ? 'a' : 'w' });
      let received = start;
      let last = 0;
      try {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!out.write(Buffer.from(value))) await new Promise<void>((r) => out.once('drain', () => r()));
          received += value.byteLength;
          const now = Date.now();
          if (now - last > 250) {
            last = now;
            opts.onProgress?.(received, total);
          }
        }
      } finally {
        await new Promise<void>((r) => out.end(() => r()));
      }
      opts.onProgress?.(received, total);
    }
  }
  if (opts.size && fs.statSync(part).size !== opts.size) throw new DownloadError('download_incomplete', 'size mismatch');
  if (opts.sha256) {
    const got = await sha256File(part);
    if (got !== opts.sha256) {
      fs.rmSync(part, { force: true });
      throw new DownloadError('checksum_mismatch', 'SHA-256 mismatch: the file was removed, try again');
    }
  }
  fs.renameSync(part, dest);
  fs.writeFileSync(okMark, opts.sha256 || 'ok');
}

/** Decompress a .gz file to dest (Node zlib, no external tool). Writes dest + '.part' then renames. */
export async function gunzipFile(src: string, dest: string): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + '.part';
  try {
    await pipeline(fs.createReadStream(src), zlib.createGunzip(), fs.createWriteStream(part));
  } catch (e: any) {
    fs.rmSync(part, { force: true });
    throw new DownloadError('extract_failed', String(e?.message || e).slice(0, 300));
  }
  fs.renameSync(part, dest);
}

/**
 * The tar program to use. On Windows, always the bsdtar shipped in System32 (Windows 10+): a GNU tar found
 * earlier in PATH (Git for Windows) reads "D:\\x" as a remote host and fails (seen on the CI runners).
 */
export function tarProgram(platform: string = process.platform, systemRoot: string = process.env.SystemRoot || 'C:\\Windows'): string {
  return platform === 'win32' ? path.win32.join(systemRoot, 'System32', 'tar.exe') : 'tar';
}

/** Extract an archive (.tar.gz or .zip) into dir with the system tar; optional list of entries to keep. */
export function extractArchive(archive: string, dir: string, entries: string[] = []): void {
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync(tarProgram(), ['-xf', archive, '-C', dir, ...entries], { encoding: 'utf-8', windowsHide: true });
  if (r.status !== 0) throw new DownloadError('extract_failed', String(r.stderr || r.error || '').slice(0, 300));
}
