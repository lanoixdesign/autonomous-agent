/**
 * Checks for the video module, phase 1 (bun run lint). No real ffmpeg/whisper needed: fake programs and a fake
 * download server. The real programs are exercised by scripts/video-e2e.ts and .github/workflows/video-module.yml.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';
import { DEFAULT_STYLE, PRESET_STYLES, applyStyle, assColor, buildAss, captionsFrom, cleanWord, normalizeStyle, retimeWords } from '../src/video/ass.ts';
import { VIDEO_COMPONENTS, VIDEO_FONTS, VIDEO_ALLOWED_HOSTS, assetReady, installDownloadSize } from '../src/video/manifest.ts';
import { VideoModule } from '../src/video/module.ts';
import { registerVideoRoutes } from '../src/video/routes.ts';
import { setVideoRuntime } from '../src/video/runtime.ts';
import { VideoService, dropPauses, outToSource } from '../src/video/service.ts';
import { VIDEO_TOOL_NAMES, syncVideoTools, videoAddonTool, videoTools } from '../src/video/tools.ts';
import { defaultTools } from '../src/tools.ts';
import { renderPage } from '../src/ui/render.ts';
import { VIDEO_CHAT_JS } from '../src/ui/video-chat.ts';
import type { ToolContext, ToolDef } from '../src/types.ts';

let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-video-check-'));

// ------------------------------------------------------------------ manifest
for (const f of VIDEO_FONTS) assert(VIDEO_ALLOWED_HOSTS.includes(new URL(f.url).hostname) && /^[0-9a-f]{64}$/.test(f.sha256) && f.size > 0, 'font pinned: ' + f.file);
for (const p of ['darwin-arm64', 'darwin-x64'] as const) { const a = VIDEO_COMPONENTS.find((c) => c.id === 'whisper')!.assets[p]; assert(assetReady(a) && a!.url === `https://github.com/lanoixdesign/autonomous-agent/releases/download/addon-video-1/whisper-cli-${p}.tar.gz`, 'macOS whisper pinned to the addon-video-1 release: ' + p); }
assert(installDownloadSize('win32-x64') > 100 * 1048576 && installDownloadSize('win32-x64') < 200 * 1048576, 'Windows install ≈ 120-130 MB');

// ------------------------------------------------------------------ styles / ASS
{
  const w = (i: number, t: string, s: number, e: number) => ({ i, w: t, s, e, p: 0.9 });
  const words = [w(0, 'Bonjour', 0.5, 0.9), w(1, 'à', 0.9, 1.0), w(2, 'tous.', 1.0, 1.4), w(3, 'Euh', 3.0, 3.3), w(4, 'voilà', 6.2, 6.6), w(5, '{\\an8}piège', 6.7, 7.1)];
  let r = applyStyle(DEFAULT_STYLE, { preset: 'tiktok' });
  assert(r.style.preset === 'tiktok' && r.style.uppercase && r.style.max_words === 3, 'preset tiktok');
  r = applyStyle(DEFAULT_STYLE, { color: 'jaune', position: 'haut', size_change: 'bigger', outline: 99, max_words: 0, font: 'Comic Sans' });
  assert(r.style.color === '#FFD400' && r.style.position === 'top' && r.style.size === Math.round(64 * 1.15) && r.style.outline === 8 && r.style.max_words === 1, 'FR words, bounds');
  assert(r.errors.includes('font') && r.style.font === 'Noto Sans', 'unknown font refused');
  assert(applyStyle(DEFAULT_STYLE, { preset: 'TikTok surligné' }).style.preset === 'tiktok' && applyStyle(DEFAULT_STYLE, { preset: 'banner' }).style.preset === 'bandeau', 'preset aliases');
  assert(normalizeStyle({ preset: 'x', size: 'big', evil: 1 }).preset === 'classique' && !('evil' in normalizeStyle({ evil: 1 })), 'normalizeStyle drops junk');
  assert(assColor('#FFD400') === '&H0000D4FF' && assColor('#000000', 60) === '&H66000000', 'ASS colours are &HAABBGGRR');
  assert(cleanWord('{\\an8}piège') === 'an8piège', 'ASS control characters removed from words');
  const kept = retimeWords(words, [{ start: 0.4, end: 1.5 }, { start: 6.0, end: 7.5 }]);
  assert(kept.length === 5 && kept[3].w === 'voilà' && Math.abs(kept[3].s - 1.3) < 0.01, 'retime onto the edited timeline');
  const caps = captionsFrom(kept, 7);
  assert(caps.length === 2 && caps[0].words.length === 3, 'captions split after a full stop');
  const cls = buildAss(PRESET_STYLES.classique, caps, 1920, 1080);
  assert(cls.includes('PlayResX: 1920') && cls.includes('Style: Default,Noto Sans,64,') && (cls.match(/^Dialogue:/gm) || []).length === 2, 'classique ASS');
  assert(!/\{\\an8\}/.test(cls), 'no injected override tag');
  const tk = buildAss(PRESET_STYLES.tiktok, captionsFrom(kept, 3), 1920, 1080);
  assert((tk.match(/^Dialogue:/gm) || []).length === kept.length && tk.includes('{\\c&H00D4FF&}BONJOUR{\\c&HFFFFFF&}'), 'tiktok: one event per word, spoken word highlighted');
  const band = buildAss(PRESET_STYLES.bandeau, caps, 1080, 1920);
  assert(band.includes(',3,') && band.includes('PlayResY: 1920'), 'bandeau uses an opaque box (BorderStyle 3)');
}

// ------------------------------------------------------------------ plan helpers
{
  const d = dropPauses([{ start: 0, end: 21.36 }], [{ start: 6.2, end: 8.71 }, { start: 15.91, end: 17.71 }, { start: 3, end: 3.4 }]);
  assert(d.length === 3 && d[0].end === 6.4 && d[1].start === 8.51 && d[2].start === 17.51, 'long pauses dropped, short ones kept');
  assert(outToSource(7, [{ start: 0, end: 6.4 }, { start: 8.51, end: 16.11 }]) === 9.11, 'output → source time');
}

// ------------------------------------------------------------------ fake programs + fake download server
const progDir = path.join(tmp, 'prog');
fs.mkdirSync(progDir, { recursive: true });
const probeJson = JSON.stringify({ format: { duration: '12.5' }, streams: [{ codec_type: 'video', width: 1280, height: 720, avg_frame_rate: '25/1' }, { codec_type: 'audio' }] });
fs.writeFileSync(path.join(progDir, 'ffprobe'), "#!/bin/sh\necho '" + probeJson + "'\n", { mode: 0o755 });
fs.writeFileSync(path.join(progDir, 'ffmpeg'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(path.join(progDir, 'whisper-cli'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(path.join(progDir, 'model.bin'), 'x');
const files: Record<string, Buffer> = {
  '/ffmpeg.gz': zlib.gzipSync('#!/bin/sh\necho ffmpeg\n'),
  '/ffprobe.gz': zlib.gzipSync('#!/bin/sh\necho ffprobe\n'),
  '/font.ttf': Buffer.from('font'),
  '/model.bin': Buffer.from('model'),
};
fs.mkdirSync(path.join(tmp, 'w'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'w', 'whisper-cli'), '#!/bin/sh\necho whisper\n');
spawnSync('tar', ['-czf', path.join(tmp, 'w.tar.gz'), '-C', path.join(tmp, 'w'), 'whisper-cli']);
files['/w.tar.gz'] = fs.readFileSync(path.join(tmp, 'w.tar.gz'));
let downloads = 0;
const fakeFetch = (async (url: any) => {
  downloads++;
  const b = files[new URL(String(url)).pathname];
  return b ? new Response(b, { status: 200, headers: { 'content-length': String(b.length) } }) : new Response('no', { status: 404 });
}) as unknown as typeof fetch;
const asset = (p: string, format: any, bin?: string) => ({ url: 'https://github.com' + p, sha256: sha(files[p]), size: files[p].length, format, bin });
const comp = (id: any, a: any) => ({ id, license: 'x', source: 'x', notice: 'x', assets: { 'darwin-arm64': a, 'darwin-x64': a, 'win32-x64': a } as any });
const manifest = {
  components: [comp('ffmpeg', asset('/ffmpeg.gz', 'gz', 'ffmpeg')), comp('ffprobe', asset('/ffprobe.gz', 'gz', 'ffprobe')), comp('whisper', asset('/w.tar.gz', 'tar.gz', 'whisper-cli'))],
  fonts: [{ file: 'A.ttf', family: 'A', url: 'https://github.com/font.ttf', sha256: sha(files['/font.ttf']), size: 4, license: 'OFL-1.1' }],
  models: [{ id: 'base-q5_1', file: 'm.bin', url: 'https://huggingface.co/model.bin', sha256: sha(files['/model.bin']), size: 5, license: 'MIT', tier: 'fast' as const }],
};

// ------------------------------------------------------------------ module: install only on request
{
  const noEnv = {} as NodeJS.ProcessEnv;
  assert(new VideoModule(tmp + '/s0', { platform: null, env: noEnv }).status().reason === 'platform', 'Linux: unsupported without overrides');
  assert(new VideoModule(tmp + '/s0', { platform: 'darwin-arm64', env: noEnv, darwinRelease: '23.1.0' }).status().reason === '', 'macOS arm64 ready once the release is published');
  assert(new VideoModule(tmp + '/s0', { platform: 'darwin-x64', env: noEnv, darwinRelease: '22.3.0' }).status().reason === 'macos_too_old', 'macOS 13.2 refused');
  const m = new VideoModule(path.join(tmp, 's1'), { platform: 'darwin-arm64', env: noEnv, darwinRelease: '23.1.0', manifest, fetchImpl: fakeFetch });
  assert(m.status().state === 'absent' && downloads === 0, 'nothing downloaded before install()');
  m.offer('t1');
  assert(m.offered('t1') && !m.offered('t2') && downloads === 0, 'an offer only shows the card');
  m.install();
  const st = await m.waitIdle(20000);
  assert(st.state === 'ready' && m.paths() && fs.existsSync(m.paths()!.whisper) && fs.existsSync(path.join(m.root, 'fonts', 'A.ttf')), 'install: tools, fonts and model in place (' + st.error + ')');
  assert(!fs.existsSync(path.join(m.root, 'downloads')), 'download folder cleaned');
  assert(m.uninstall().state === 'absent' && !fs.existsSync(m.root), 'uninstall removes the module folder');
  const bad = new VideoModule(path.join(tmp, 's2'), { platform: 'darwin-arm64', env: noEnv, darwinRelease: '23.1.0', manifest: { ...manifest, models: [{ ...manifest.models[0], sha256: '0'.repeat(64) }] }, fetchImpl: fakeFetch });
  bad.install();
  const bs = await bad.waitIdle(20000);
  assert(bs.state === 'error' && bs.code === 'checksum_mismatch' && !bad.ready(), 'wrong hash → error, module not ready');
}

// ------------------------------------------------------------------ tools appear only once installed
const absent = new VideoModule(path.join(tmp, 's3'), { platform: 'win32-x64', env: {} as NodeJS.ProcessEnv });
const ws = path.join(tmp, 'ws');
const stateDir = path.join(tmp, 'state');
const env = { AA_VIDEO_FFMPEG: path.join(progDir, 'ffmpeg'), AA_VIDEO_FFPROBE: path.join(progDir, 'ffprobe'), AA_VIDEO_WHISPER: path.join(progDir, 'whisper-cli'), AA_VIDEO_MODEL: path.join(progDir, 'model.bin') } as NodeJS.ProcessEnv;
const ready = new VideoModule(stateDir, { env });
const ctx = { taskId: 't1', maxOutput: 6000 } as unknown as ToolContext;
{
  const names = defaultTools().map((t) => t.name);
  assert(names.includes('video_addon') && !VIDEO_TOOL_NAMES.some((n) => names.includes(n)), 'only video_addon is a default tool');
  assert(!videoTools().some((t) => /publish|upload|send|post/.test(t.name)), 'no publishing tool');
  const map = new Map<string, ToolDef>();
  setVideoRuntime(new VideoService(absent, ws, stateDir));
  syncVideoTools(map, null);
  assert(map.size === 0, 'module absent → no video tools');
  const out = String(await videoAddonTool.execute(ctx, {}));
  assert(/not installed/.test(out) && /nothing is downloaded/i.test(out) && absent.offered('t1') && absent.status().state === 'absent', 'video_addon offers the card, downloads nothing');
  setVideoRuntime(new VideoService(ready, ws, stateDir));
  syncVideoTools(map, ['web_search']);
  assert(map.size === 0, 'agent without video_addon gets no video tools');
  syncVideoTools(map, null);
  assert(VIDEO_TOOL_NAMES.every((n) => map.has(n)), 'module ready → video tools added');
  setVideoRuntime(new VideoService(absent, ws, stateDir));
  syncVideoTools(map, null);
  assert(!VIDEO_TOOL_NAMES.some((n) => map.has(n)), 'uninstalled → video tools removed');
}

// ------------------------------------------------------------------ service gate + routes
const svc = new VideoService(ready, ws, stateDir);
setVideoRuntime(svc);
const app = express();
app.use(express.json());
registerVideoRoutes(app, { service: svc, checkCsrf: (req) => req.headers['x-csrf-token'] === 'ok', maxBytes: 1024 * 1024 });
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const base = 'http://127.0.0.1:' + (server.address() as any).port;
const call = (method: string, p: string, body?: any, csrf = true, raw?: Buffer) =>
  fetch(base + p, { method, headers: { 'content-type': raw ? 'application/octet-stream' : 'application/json', ...(csrf ? { 'x-csrf-token': 'ok' } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
try {
  assert((await call('POST', '/app/video/install', {}, false)).status === 403, 'install needs the CSRF token (the agent cannot call it)');
  assert((await call('POST', '/video/upload?name=a.mp4', undefined, false, Buffer.from('x'))).status === 403, 'upload needs CSRF');
  const up = await call('POST', '/video/upload?name=Ma%20vid%C3%A9o.mp4&task=t1&agent=a1', undefined, true, Buffer.alloc(2048, 1));
  const uj: any = await up.json();
  assert(up.status === 201 && uj.project === 'ma-video' && uj.view?.probe?.duration === 12.5, 'upload → project created and probed (' + up.status + ' ' + JSON.stringify(uj).slice(0, 200) + ')');
  assert((await call('POST', '/video/upload?name=big.mp4', undefined, true, Buffer.alloc(2 * 1024 * 1024, 1))).status === 413, 'over the limit → 413');
  assert((await call('POST', '/video/upload?name=evil.exe', undefined, true, Buffer.from('x'))).status === 400, 'not a video → 400');
  const list: any = await (await call('GET', '/video/projects?task=t1')).json();
  assert(list.projects.length === 1 && list.projects[0].style.preset === 'classique', 'project listed for its conversation, Classique by default');

  let p = svc.require('ma-video');
  assert(svc.setPlan(p, 'x', [{ start: 5, end: 3 }]).error, 'invalid plan refused');
  assert(!svc.setPlan(p, 'Court', [{ start: 0.5, end: 4 }, { start: 6, end: 10 }]).error, 'valid plan saved');
  p = svc.require('ma-video');
  let refused = '';
  try {
    await svc.render(p.id);
  } catch (e: any) {
    refused = e.message;
  }
  assert(/refused/.test(refused), 'render refused before the user validates');
  const plan = (await (await call('GET', '/video/projects/ma-video')).json()) as any;
  assert((await call('POST', '/video/projects/ma-video/validate', { sha: plan.plan.sha }, false)).status === 403, 'validate needs CSRF');
  assert((await call('POST', '/video/projects/ma-video/validate', { sha: 'x' })).status === 409, 'validate with an old plan → 409');
  assert(svc.validate(svc.require('ma-video'), plan.plan.sha) && svc.isValidated(svc.require('ma-video')), 'validation with the shown plan');
  svc.setStyle(svc.require('ma-video'), { preset: 'tiktok' });
  assert(!svc.isValidated(svc.require('ma-video')), 'changing the style needs a new validation');
  assert(svc.rememberedStyle('a1').preset === 'tiktok' && svc.rememberedStyle('other').preset === 'tiktok', 'style remembered (agent, then user fallback)');
  const r404 = await call('GET', '/video/projects/ma-video/file?path=source.mp4');
  assert(r404.status === 404, 'the file route only serves generated files');
  assert((await call('GET', '/video/projects/..%2F..%2Fetc/file?path=x')).status === 404, 'project id is checked');
  const tools = new Map<string, ToolDef>();
  syncVideoTools(tools, null);
  const renderTool = tools.get('video_render')!;
  let toolErr = '';
  try {
    await renderTool.execute(ctx, { project: 'ma-video' });
  } catch (e: any) {
    toolErr = e.message;
  }
  assert(/refused/.test(toolErr) && renderTool.category === 'write', 'video_render tool refused without the click');
  const other = { ...ctx, taskId: 'other' } as ToolContext;
  let cross = '';
  try {
    await tools.get('video_status')!.execute(other, { project: 'ma-video' });
  } catch (e: any) {
    cross = e.message;
  }
  assert(/another conversation/.test(cross), 'a project stays in its conversation');
} finally {
  server.close();
}

// ------------------------------------------------------------------ chat UI
{
  const page = renderPage('chat', 'fr');
  assert(page.includes('videodock') && page.includes('/video/upload') && page.indexOf('videodock') > page.indexOf('</style>'), 'video card script injected in the chat page');
  try {
    new Function(VIDEO_CHAT_JS);
  } catch (e: any) {
    assert(false, 'chat script parses: ' + e.message);
  }
  const block = (lang: string) => {
    const m = new RegExp(lang + ':\\{([\\s\\S]*?)\\n\\}').exec(VIDEO_CHAT_JS);
    return m ? [...m[1].matchAll(/"([a-z.A-Z_]+)":/g)].map((x) => x[1]).sort() : [];
  };
  const fr = block('fr'), en = block('en');
  assert(fr.length > 40 && fr.join() === en.join(), 'same FR and EN keys (' + fr.length + '/' + en.length + ')');
  // Bun may keep non-ASCII characters of String.raw as \uXXXX escapes (same text once in the browser): decode first.
  const js = VIDEO_CHAT_JS.replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
  assert(/C'est prêt ✓/.test(js) && /Rien n'est fabriqué avant ton clic/.test(js), 'beginner FR copy with tu');
}

fs.rmSync(tmp, { recursive: true, force: true });
if (failed) {
  console.error('check-video-module: ' + failed + ' failure(s)');
  process.exit(1);
}
console.log('check-video-module: ok');
