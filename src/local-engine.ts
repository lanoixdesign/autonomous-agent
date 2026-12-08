/**
 * Embedded inference engine of the local orchestrator.
 *
 * Nothing is bundled in the app: on first activation we download, into the app's state dir,
 *   1. a pinned llama.cpp `llama-server` CPU build for this platform (~13-26 MB, SHA-256 checked), and
 *   2. the model GGUF (built-in: Ministral 3 3B Instruct 2512 Q4_K_M, ~2.15 GB, SHA-256 checked),
 * with progress and resume (HTTP Range). The server runs on 127.0.0.1 only and speaks the OpenAI API,
 * with JSON-schema (grammar) constrained output.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const LLAMA_CPP_TAG = 'b13072';

type EngineAsset = { file: string; sha256: string; size: number };
/** Official llama.cpp release assets (github.com/ggml-org/llama.cpp/releases/tag/b13072), digests from GitHub. */
export const ENGINE_ASSETS: Record<string, EngineAsset> = {
  'darwin-arm64': { file: `llama-${LLAMA_CPP_TAG}-bin-macos-arm64.tar.gz`, sha256: '762d1aad80a7cbe810e6b2e25110c1e419aa342a9ab23a3f49d810704ffed42f', size: 17202957 },
  'darwin-x64': { file: `llama-${LLAMA_CPP_TAG}-bin-macos-x64.tar.gz`, sha256: '603eb3985019b3777a0666efc5667abe850217bb0ca3f8173bcc6d2e0ebfa0de', size: 12817410 },
  'win32-x64': { file: `llama-${LLAMA_CPP_TAG}-bin-win-cpu-x64.zip`, sha256: '858d8005cd941ff672af5d028ce9e41ee019e639c66e9939a00df0822f7c1437', size: 25641656 },
  'win32-arm64': { file: `llama-${LLAMA_CPP_TAG}-bin-win-cpu-arm64.zip`, sha256: 'b60b2f8a38c2b7cf1a7fcb3d35c3dc096b0aec13dbf6c1327f9bf1cf47488aee', size: 13569480 },
  'linux-x64': { file: `llama-${LLAMA_CPP_TAG}-bin-ubuntu-x64.tar.gz`, sha256: '0480ff05e12f124999d0a00b2786026910b559f30973178c88272030afac5d38', size: 23831320 },
  'linux-arm64': { file: `llama-${LLAMA_CPP_TAG}-bin-ubuntu-arm64.tar.gz`, sha256: '70cde2176155d84eae0349aeae41fbf642b89c1dc6f581d6a8d8c4eba9f95619', size: 19370236 },
};
export const ENGINE_BASE_URL = `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_TAG}/`;

/** Built-in model: Mistral AI's official GGUF, pinned to a revision (Apache 2.0). */
export const BUILTIN_MODEL = {
  id: 'ministral-3-3b-instruct-2512-q4_k_m',
  label: 'Ministral 3 3B Instruct (Mistral AI, Apache 2.0)',
  file: 'Ministral-3-3B-Instruct-2512-Q4_K_M.gguf',
  url: 'https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512-GGUF/resolve/eb599d408350ea2bb60452cb86be7c7b2fc28227/Ministral-3-3B-Instruct-2512-Q4_K_M.gguf',
  sha256: '9ed150d4367e68df0ac8e1540f6ddc65b42d0ee26378329d1ecbca60f93fc5f8',
  size: 2147023008,
  license: 'Apache-2.0',
} as const;

/** Minimums for the built-in model (weights ~2.2 GB + context ~0.5 GB + app). */
export const MIN_RAM_BYTES = 6 * 1024 ** 3;
export const MIN_CPUS = 4;
/** macOS 13.3 = Darwin 22.4: minimum of the official llama.cpp macOS binaries. */
export const MIN_DARWIN = [22, 4];

export type SystemCheck = {
  platform: string;
  arch: string;
  cpus: number;
  ram_gb: number;
  supported: boolean;
  reason: '' | 'platform' | 'macos_too_old' | 'low_memory' | 'few_cpus';
};

export function platformKey(platform: string = process.platform, arch: string = process.arch): string {
  return `${platform}-${arch}`;
}

export function checkSystem(opts: { platform?: string; arch?: string; cpus?: number; ram?: number; darwinRelease?: string } = {}): SystemCheck {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const cpus = opts.cpus ?? (os.availableParallelism?.() || os.cpus().length || 1);
  const ram = opts.ram ?? os.totalmem();
  const base = { platform, arch, cpus, ram_gb: Math.round((ram / 1024 ** 3) * 10) / 10 };
  if (!ENGINE_ASSETS[platformKey(platform, arch)]) return { ...base, supported: false, reason: 'platform' };
  if (platform === 'darwin') {
    const [maj, min] = String(opts.darwinRelease ?? os.release()).split('.').map((x) => Number(x) || 0);
    if (maj < MIN_DARWIN[0] || (maj === MIN_DARWIN[0] && min < MIN_DARWIN[1])) return { ...base, supported: false, reason: 'macos_too_old' };
  }
  if (ram < MIN_RAM_BYTES) return { ...base, supported: false, reason: 'low_memory' };
  if (cpus < MIN_CPUS) return { ...base, supported: false, reason: 'few_cpus' };
  return { ...base, supported: true, reason: '' };
}

export type Progress = { phase: 'engine' | 'model'; received: number; total: number };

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
      if (!res.ok || !res.body) throw new EngineError('download_failed', `HTTP ${res.status}`);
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
  if (opts.size && fs.statSync(part).size !== opts.size) throw new EngineError('download_incomplete', 'size mismatch');
  if (opts.sha256) {
    const got = await sha256File(part);
    if (got !== opts.sha256) {
      fs.rmSync(part, { force: true });
      throw new EngineError('checksum_mismatch', 'SHA-256 mismatch: the file was removed, try again');
    }
  }
  fs.renameSync(part, dest);
  fs.writeFileSync(okMark, opts.sha256 || 'ok');
}

export class EngineError extends Error {
  code: string;
  constructor(code: string, message = '') {
    super(message || code);
    this.code = code;
  }
}

/** First bytes of a GGUF file are the ASCII magic "GGUF". */
export function isGguf(file: string): boolean {
  try {
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(4);
    fs.readSync(fd, b, 0, 4, 0);
    fs.closeSync(fd);
    return b.toString('latin1') === 'GGUF';
  } catch {
    return false;
  }
}

export function engineDir(root: string): string {
  return path.join(root, 'engine', LLAMA_CPP_TAG);
}

export function serverBinary(root: string, platform = process.platform): string | null {
  const dir = engineDir(root);
  const name = platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  for (const p of [path.join(dir, name), path.join(dir, `llama-${LLAMA_CPP_TAG}`, name)]) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** Download + extract the llama.cpp server for this platform (system `tar`: bsdtar on Windows 10+/macOS). */
export async function installEngine(root: string, opts: { signal?: AbortSignal; onProgress?: (p: Progress) => void; fetchImpl?: typeof fetch } = {}): Promise<string> {
  const existing = serverBinary(root);
  if (existing) return existing;
  const asset = ENGINE_ASSETS[platformKey()];
  if (!asset) throw new EngineError('unsupported_platform');
  const dir = engineDir(root);
  const archive = path.join(root, 'downloads', asset.file);
  await downloadFile(ENGINE_BASE_URL + asset.file, archive, {
    sha256: asset.sha256,
    size: asset.size,
    signal: opts.signal,
    fetchImpl: opts.fetchImpl,
    onProgress: (received, total) => opts.onProgress?.({ phase: 'engine', received, total }),
  });
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync('tar', ['-xf', archive, '-C', dir], { encoding: 'utf-8', windowsHide: true });
  if (r.status !== 0) throw new EngineError('extract_failed', String(r.stderr || r.error || '').slice(0, 300));
  const bin = serverBinary(root);
  if (!bin) throw new EngineError('extract_failed', 'llama-server not found in the archive');
  if (process.platform !== 'win32') fs.chmodSync(bin, 0o755);
  fs.rmSync(archive, { force: true });
  fs.rmSync(archive + '.ok', { force: true });
  return bin;
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

/** Name of a running process ('' when unknown), so we never kill an unrelated process that reused the pid. */
function processName(pid: number): string {
  const r = process.platform === 'win32'
    ? spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf-8', windowsHide: true })
    : spawnSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf-8' });
  return r.status === 0 ? String(r.stdout || '').toLowerCase() : '';
}

/** A running llama-server child process (127.0.0.1 only). */
export class LlamaServer {
  private static live = new Set<LlamaServer>();
  private static hooked = false;
  proc: ChildProcess | null = null;
  port = 0;
  model = '';
  private logTail: string[] = [];
  private pidFile: string;

  constructor(private root: string) {
    this.pidFile = path.join(root, 'llama-server.pid');
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}/v1`;
  }

  running(): boolean {
    return Boolean(this.proc && this.proc.exitCode === null && !this.proc.killed);
  }

  lastLog(): string {
    return this.logTail.join('').slice(-800);
  }

  /** Kill a server left behind by a previous app run (the app can be killed without cleanup). */
  private killStale(): void {
    try {
      const pid = Number(fs.readFileSync(this.pidFile, 'utf-8').trim());
      if (pid > 0 && pid !== process.pid && processName(pid).includes('llama-server')) process.kill(pid);
    } catch {
      /* no stale server */
    }
    fs.rmSync(this.pidFile, { force: true });
  }

  async start(bin: string, model: string, opts: { ctx?: number; threads?: number; timeoutMs?: number } = {}): Promise<void> {
    if (this.running() && this.model === model) return;
    this.stop();
    this.killStale();
    this.port = await freePort();
    this.model = model;
    // --no-repack: keeps RAM at ~2.6 GB (weights stay memory-mapped) for the same speed on CPU.
    const threads = opts.threads ?? Math.max(2, Math.min(8, Math.floor((os.availableParallelism?.() || os.cpus().length || 4) / 2)));
    const args = ['-m', model, '--host', '127.0.0.1', '--port', String(this.port), '-c', String(opts.ctx ?? 4096), '-np', '1', '-t', String(threads), '--jinja', '--no-ui', '--no-repack'];
    const env = { ...process.env };
    if (process.platform === 'linux') env.LD_LIBRARY_PATH = [path.dirname(bin), env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    this.logTail = [];
    const proc = spawn(bin, args, { cwd: path.dirname(bin), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.proc = proc;
    const keep = (b: Buffer) => {
      this.logTail.push(b.toString('utf-8'));
      if (this.logTail.length > 40) this.logTail.shift();
    };
    proc.stdout?.on('data', keep);
    proc.stderr?.on('data', keep);
    if (proc.pid) fs.writeFileSync(this.pidFile, String(proc.pid));
    LlamaServer.live.add(this);
    LlamaServer.hookExit();
    const deadline = Date.now() + (opts.timeoutMs ?? 180000);
    while (Date.now() < deadline) {
      if (!this.running()) throw new EngineError('engine_crashed', this.lastLog());
      try {
        const r = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(2000) });
        if (r.ok) return;
      } catch {
        /* not ready yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    this.stop();
    throw new EngineError('engine_timeout', 'llama-server did not become ready');
  }

  /** Stop the engine with the app (only installed once an engine was started). */
  private static hookExit(): void {
    if (LlamaServer.hooked) return;
    LlamaServer.hooked = true;
    const stopAll = () => LlamaServer.live.forEach((s) => s.stop());
    process.once('exit', stopAll);
    for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
      process.once(sig, () => {
        stopAll();
        process.exit(code);
      });
    }
  }

  stop(): void {
    LlamaServer.live.delete(this);
    if (this.proc && this.proc.exitCode === null) {
      try {
        this.proc.kill();
      } catch {
        /* already gone */
      }
    }
    this.proc = null;
    fs.rmSync(this.pidFile, { force: true });
  }
}
