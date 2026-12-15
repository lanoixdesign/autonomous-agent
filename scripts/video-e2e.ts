/**
 * End-to-end run of the video module service with real programs (NOT part of bun run lint).
 *   AA_VIDEO_FFMPEG=… AA_VIDEO_FFPROBE=… AA_VIDEO_WHISPER=… AA_VIDEO_MODEL=… AA_VIDEO_FONTS=… \
 *   bun scripts/video-e2e.ts <video> [--lang fr] [--out dir]
 * Copies the video into a fresh workspace, then probe → transcribe → plan (drops the longest pause) → each subtitle
 * preset (preview) → user validation → 16:9 render + .srt, and prints timings.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VideoModule } from '../src/video/module.ts';
import { VideoService } from '../src/video/service.ts';

const src = process.argv[2];
const lang = (process.argv.includes('--lang') ? process.argv[process.argv.indexOf('--lang') + 1] : 'fr') as 'fr' | 'en' | 'auto';
const out = process.argv.includes('--out') ? path.resolve(process.argv[process.argv.indexOf('--out') + 1]) : fs.mkdtempSync(path.join(os.tmpdir(), 'aa-video-e2e-'));
if (!src || !fs.existsSync(src)) {
  console.error('usage: bun scripts/video-e2e.ts <video> [--lang fr] [--out dir]');
  process.exit(2);
}
const ws = path.join(out, 'workspace'), state = path.join(out, 'state');
fs.mkdirSync(ws, { recursive: true });
const s = new VideoService(new VideoModule(state), ws, state);
if (!s.module.ready()) {
  console.error('module not ready: set the AA_VIDEO_* paths');
  process.exit(2);
}
const id = 'e2e-' + Date.now().toString(36);
fs.mkdirSync(path.join(s.projectsRoot(), id), { recursive: true });
fs.copyFileSync(src, path.join(s.projectsRoot(), id, 'source' + path.extname(src)));
const t = () => Date.now();
let t0 = t();
let p = await s.createProject({ id, name: path.basename(src), source: 'source' + path.extname(src), bytes: fs.statSync(src).size, sha256: '', task_id: 'e2e', agent_id: null });
console.log('probe', JSON.stringify(p.probe), t() - t0, 'ms');
t0 = t();
const tj = await s.transcribe(id, lang);
const dur = p.probe!.duration;
console.log('transcribe', tj.state, tj.message, ((t() - t0) / 1000).toFixed(1) + ' s', '(' + (dur / ((t() - t0) / 1000)).toFixed(1) + 'x realtime)');
const words = s.words(s.require(id));
console.log('text:', words.map((w) => w.w).join(' '));
// Plan: drop every pause longer than 1.2 s between words.
const keep: Array<{ start: number; end: number; label: string }> = [];
let start = Math.max(0, (words[0]?.s ?? 0) - 0.2);
for (let i = 1; i < words.length; i++) {
  if (words[i].s - words[i - 1].e > 1.2) {
    keep.push({ start, end: words[i - 1].e + 0.15, label: 'part ' + (keep.length + 1) });
    start = words[i].s - 0.15;
  }
}
keep.push({ start, end: Math.min(dur, (words[words.length - 1]?.e ?? dur) + 0.3), label: 'part ' + (keep.length + 1) });
p = s.require(id);
const r = s.setPlan(p, 'Sans les blancs', keep);
console.log('plan', r.error || JSON.stringify(r.project.plan!.segments));
let refused = '';
try {
  await s.render(id);
} catch (e: any) {
  refused = e.message;
}
console.log('render before validation refused:', Boolean(refused));
for (const preset of ['classique', 'tiktok', 'bandeau', 'minimal']) {
  s.setStyle(s.require(id), { preset });
  t0 = t();
  const j = await s.preview(id);
  const f = path.join(s.dir(id), j.message);
  if (j.state === 'done') fs.copyFileSync(f, path.join(out, 'preview-' + preset + '.jpg'));
  console.log('preview', preset, j.state, j.message, t() - t0, 'ms');
}
s.setStyle(s.require(id), { preset: 'tiktok' });
p = s.require(id);
console.log('validate wrong sha:', s.validate(p, 'x'.repeat(64)), '· right sha:', s.validate(p, s.planSha(p)));
t0 = t();
const rj = await s.render(id);
console.log('render', rj.state, rj.message, t() - t0, 'ms');
const o = s.require(id).outputs.at(-1);
const ok = tj.state === 'done' && words.length > 0 && Boolean(refused) && rj.state === 'done' && Boolean(o);
console.log(ok ? 'E2E OK' : 'E2E FAILED');
if (!ok) process.exitCode = 1;
if (o) {
  fs.copyFileSync(path.join(s.dir(id), o.file), path.join(out, 'render.mp4'));
  if (o.srt) fs.copyFileSync(path.join(s.dir(id), o.srt), path.join(out, 'render.srt'));
  console.log('output', o.seconds + ' s', '→', out);
}
