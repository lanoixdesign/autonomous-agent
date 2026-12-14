/**
 * Streaming upload for videos — PHASE 0 prototype, NOT mounted in server.ts yet (Phase 1 mounts it behind the module).
 *
 * The current upload path sends files as base64 inside JSON (20 MB per file, 50 MB per message): a video does not fit.
 * Here the browser sends the raw bytes (fetch(url, {method:'POST', body: file})) and we stream them to disk:
 *   - CSRF checked before reading the body;
 *   - name sanitised, extension allow-list, one new project folder per upload;
 *   - Content-Length checked up front, and bytes counted while streaming (the limit holds without Content-Length);
 *   - written to "<file>.part", renamed only when complete; any error removes the partial file;
 *   - SHA-256 computed on the fly.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';

export const VIDEO_MAX_BYTES = 4 * 1024 ** 3; // owner decision: 4 GB
export const VIDEO_EXTS = ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.mp3', '.wav', '.m4a', '.ogg'];

export function projectSlug(name: string): string {
  const base = path.basename(String(name || '')).replace(/\.[^.]*$/, '');
  const slug = base
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'video';
}

export function uploadExt(name: string): string | null {
  const ext = path.extname(path.basename(String(name || ''))).toLowerCase();
  return VIDEO_EXTS.includes(ext) ? ext : null;
}

/** Free bytes on the disk holding dir, or null when unknown. */
export function freeBytes(dir: string): number | null {
  try {
    const st = (fs as any).statfsSync?.(dir);
    return st ? Number(st.bavail) * Number(st.bsize) : null;
  } catch {
    return null;
  }
}

export type UploadOpts = {
  /** Folder that receives one sub-folder per project (Phase 1: <workspace>/Montage). */
  root: () => string;
  checkCsrf: (req: Request) => boolean;
  maxBytes?: number;
  free?: (dir: string) => number | null;
};

export function videoUploadHandler(opts: UploadOpts) {
  const max = opts.maxBytes ?? VIDEO_MAX_BYTES;
  return (req: Request, res: Response): void => {
    const fail = (status: number, code: string) => {
      if (!res.headersSent) res.status(status).json({ error: code, code });
      req.resume(); // drain so the client gets the answer
    };
    if (!opts.checkCsrf(req)) return fail(403, 'csrf');
    const name = String(req.query.name || '');
    const ext = uploadExt(name);
    if (!ext) return fail(400, 'unsupported_type');
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > max) return fail(413, 'too_large');
    const root = path.resolve(opts.root());
    fs.mkdirSync(root, { recursive: true });
    const free = (opts.free || freeBytes)(root);
    if (free !== null && declared && free < declared * 1.1 + 200 * 1024 ** 2) return fail(507, 'disk_full');

    const slug = projectSlug(name);
    let dir = '';
    for (let i = 0; i < 1000 && !dir; i++) {
      const cand = path.join(root, i ? `${slug}-${i + 1}` : slug);
      try {
        fs.mkdirSync(cand); // fails if it exists: never reuse a project folder
        dir = cand;
      } catch {
        /* taken */
      }
    }
    if (!dir) return fail(409, 'too_many_projects');
    const final = path.join(dir, 'source' + ext);
    const part = final + '.part';
    const out = fs.createWriteStream(part, { flags: 'wx', mode: 0o600 });
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    let done = false;
    const abort = (status: number, code: string) => {
      if (done) return;
      done = true;
      out.destroy();
      fs.rmSync(part, { force: true });
      fs.rmSync(dir, { recursive: true, force: true });
      fail(status, code);
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      bytes += chunk.length;
      if (bytes > max) return abort(413, 'too_large');
      hash.update(chunk);
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });
    req.on('aborted', () => abort(400, 'aborted'));
    req.on('error', () => abort(400, 'aborted'));
    out.on('error', () => abort(500, 'write_failed'));
    req.on('end', () => {
      if (done) return;
      if (!bytes) return abort(400, 'empty');
      out.end(() => {
        if (done) return;
        done = true;
        fs.renameSync(part, final);
        res.status(201).json({ project: path.basename(dir), path: path.relative(path.dirname(root), final).split(path.sep).join('/'), bytes, sha256: hash.digest('hex') });
      });
    });
  };
}
