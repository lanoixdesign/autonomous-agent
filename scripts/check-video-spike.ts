/** Checks for the video module spike (pure code + the streaming upload prototype). No ffmpeg needed. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  VIDEO_ALLOWED_HOSTS,
  VIDEO_COMPONENTS,
  VIDEO_PLATFORMS,
  VOICE_MODELS,
  chooseVoiceModel,
  toolsDownloadSize,
  videoPlatformKey,
} from '../src/video/manifest.ts';
import { FILLER_PROMPT, defaultWhisperThreads, parseProgress, whisperArgs, wordsFromFullJson } from '../src/video/whisper.ts';
import { audioForWhisperArgs, checkSegments, parseFfmpegProgress, parseSilences, renderArgs, renderGraph, toSrt } from '../src/video/ffmpeg.ts';
import { projectSlug, uploadExt, videoUploadHandler } from '../src/video/upload.ts';

let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}

// ---- manifest ----
for (const c of VIDEO_COMPONENTS) {
  for (const p of VIDEO_PLATFORMS) {
    const a = c.assets[p];
    assert(!!a, `${c.id}: asset for ${p}`);
    if (!a) continue;
    const u = new URL(a.url);
    assert(u.protocol === 'https:', `${c.id}/${p}: https`);
    assert(VIDEO_ALLOWED_HOSTS.includes(u.hostname), `${c.id}/${p}: allowed host (${u.hostname})`);
    if (a.status === 'pending-release') {
      assert(a.sha256 === '' && a.size === 0, `${c.id}/${p}: pending asset has no hash yet`);
      assert(u.pathname.startsWith('/lanoixdesign/autonomous-agent/releases/download/addon-video-'), `${c.id}/${p}: pending assets come from our own module release`);
    } else {
      assert(/^[0-9a-f]{64}$/.test(a.sha256), `${c.id}/${p}: sha256`);
      assert(a.size > 1_000_000, `${c.id}/${p}: size`);
    }
    if (a.format === 'zip') assert((a.keep || []).some((k) => k.endsWith('whisper-cli.exe')), `${c.id}/${p}: zip keeps the executable`);
    for (const k of a.keep || []) assert(!k.includes('..') && !path.isAbsolute(k), `${c.id}/${p}: safe entry ${k}`);
  }
  assert(c.license.length > 2 && c.source.startsWith('https://'), `${c.id}: license and source`);
}
assert(VIDEO_COMPONENTS.find((c) => c.id === 'ffmpeg')?.license.startsWith('GPL'), 'ffmpeg is marked GPL');
for (const m of VOICE_MODELS) {
  assert(/^[0-9a-f]{64}$/.test(m.sha256) && m.size > 10_000_000, `model ${m.id}: hash and size`);
  assert(m.url.includes('/resolve/') && /\/resolve\/[0-9a-f]{40}\//.test(m.url), `model ${m.id}: pinned to a commit`);
  assert(!m.file.includes('.en'), `model ${m.id}: multilingual`);
}
assert(chooseVoiceModel(3.2) === 'small-q5_1' && chooseVoiceModel(2.9) === 'base-q5_1' && chooseVoiceModel(null) === 'base-q5_1', 'automatic model choice');
assert(videoPlatformKey('darwin', 'x64') === 'darwin-x64' && videoPlatformKey('linux', 'x64') === null, 'platform keys');
assert(toolsDownloadSize('win32-x64') > 60_000_000 && toolsDownloadSize('win32-x64') < 80_000_000, 'Windows tools ≈ 68 MB');

// ---- whisper ----
const fx = JSON.parse(fs.readFileSync(path.join(import.meta.dir, 'fixtures/video/whisper-jfk-ojf.json'), 'utf-8'));
const { language, words } = wordsFromFullJson(fx);
assert(language === 'en', 'language from JSON');
assert(words.length >= 20 && words.length <= 24, `about 22 words (got ${words.length})`);
assert(words.every((w, i) => w.i === i && w.e >= w.s && !w.w.startsWith('[_')), 'words are ordered, timed, no special tokens');
assert(words.some((w) => /country/i.test(w.w)), 'contains "country"');
assert(words.every((w, i) => i === 0 || w.s >= words[i - 1].s), 'times increase');
assert(wordsFromFullJson(fx, 300).words[0].s >= 300, 'chunk offset is applied');
let threw = false;
try { wordsFromFullJson({}); } catch { threw = true; }
assert(threw, 'bad JSON throws');
const wa = whisperArgs({ model: 'm.bin', wav: 'audio.wav', outBase: 'out', lang: 'fr', threads: 3.7, prompt: FILLER_PROMPT.fr });
assert(wa.join(' ').includes('-l fr') && wa.includes('-ojf') && wa.includes('-pp') && wa.includes('3'), 'whisper args carry language, full JSON, progress, threads');
assert(defaultWhisperThreads(8) === 4 && defaultWhisperThreads(2) === 2 && defaultWhisperThreads(32) === 8, 'whisper threads rule');
assert(parseProgress('whisper_print_progress_callback: progress =  45%') === 45 && parseProgress('nothing') === null, 'progress parser');

// ---- ffmpeg ----
assert(audioForWhisperArgs('in.mp4', 'a.wav').join(' ').includes('-ac 1 -ar 16000 -c:a pcm_s16le'), 'audio recipe');
assert(audioForWhisperArgs('in.mp4', 'a.wav').join(' ').includes('-protocol_whitelist file,pipe'), 'no network protocols');
const sil = parseSilences('[silencedetect @ 0x1] silence_start: 2.0012\n[silencedetect @ 0x1] silence_end: 3.4987 | silence_duration: 1.4975\n[silencedetect] silence_start: 9.5', 10);
assert(sil.length === 2 && Math.abs(sil[0].start - 2.0012) < 1e-6 && sil[1].end === 10, 'silence parser');
assert(checkSegments([{ start: 0.5, end: 3 }, { start: 6, end: 10 }], 12) === null, 'valid segments');
assert(checkSegments([{ start: 2, end: 3 }, { start: 1, end: 4 }], 12) !== null, 'overlap refused');
assert(checkSegments([{ start: 0, end: 13 }], 12) !== null, 'outside refused');
const g = renderGraph([{ start: 0.5, end: 3 }, { start: 6, end: 10 }], '9:16', { file: 'subs.srt', fontsDir: 'fonts' });
assert(g.includes('concat=n=2:v=1:a=1[vc][ac]') && g.includes('boxblur') && g.includes('1080:1920') && g.includes('subtitles=subs.srt:fontsdir=fonts'), '9:16 graph');
assert(g.includes('afade=t=out:st=2.480:d=0.02'), 'fade-out placed at segment end');
assert(!renderGraph([{ start: 0, end: 2 }], '16:9').includes('subtitles'), 'no subtitles unless asked');
assert(renderGraph(Array.from({ length: 300 }, (_, i) => ({ start: i, end: i + 0.5 })), '1:1').includes('concat=n=300'), '300 segments');
assert(renderArgs('in.mp4', 'g.txt', 'o.mp4').includes('-filter_complex_script'), 'render uses a filter script');
assert(Math.abs((parseFfmpegProgress('out_time_us=1000000\nout_time_us=5000000\n', 10) || 0) - 0.5) < 1e-9, 'ffmpeg progress');
const srt = toSrt([{ start: 0.5, end: 2.5, text: 'Bonjour {\\an8}tout le monde' }]);
assert(srt.startsWith('1\n00:00:00,500 --> 00:00:02,500\nBonjour tout le monde'), 'SRT format and ASS tags stripped');

// ---- streaming upload prototype ----
assert(projectSlug('../../Ma Vidéo été!.MP4') === 'ma-video-ete' && projectSlug('...') === 'video', 'slug');
assert(uploadExt('a.MOV') === '.mov' && uploadExt('a.exe') === null && uploadExt('x.mp4/..') === null, 'extension allow-list');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-video-'));
const app = express();
app.post('/video/upload', videoUploadHandler({ root: () => path.join(tmp, 'Montage'), checkCsrf: (r) => r.headers['x-csrf-token'] === 'ok', maxBytes: 3 * 1024 * 1024, free: () => null }));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/video/upload`;
const body = new Uint8Array(2 * 1024 * 1024).map((_, i) => i % 251);
const post = (q: string, data: Uint8Array | ReadableStream, csrf = 'ok') =>
  fetch(base + q, { method: 'POST', headers: { 'x-csrf-token': csrf, 'content-type': 'application/octet-stream' }, body: data as any });
let r = await post('?name=' + encodeURIComponent('Mon clip.mp4'), body);
const j: any = await r.json();
assert(r.status === 201 && j.bytes === body.length, `upload accepted (${r.status})`);
assert(j.project === 'mon-clip' && j.path === 'Montage/mon-clip/source.mp4', `project path (${j.path})`);
assert(fs.readFileSync(path.join(tmp, 'Montage/mon-clip/source.mp4')).length === body.length, 'file written');
assert(j.sha256 === new Bun.CryptoHasher('sha256').update(body).digest('hex'), 'sha256 on the fly');
r = await post('?name=Mon%20clip.mp4', body);
assert(r.status === 201 && ((await r.json()) as any).project === 'mon-clip-2', 'second upload gets a new folder');
r = await post('?name=x.mp4', body, 'bad');
assert(r.status === 403, 'CSRF refused');
r = await post('?name=x.exe', body);
assert(r.status === 400, 'type refused');
r = await post('?name=big.mp4', new Uint8Array(4 * 1024 * 1024));
assert(r.status === 413, `too large refused (${r.status})`);
// Without Content-Length (chunked stream), the byte counter must still stop it.
const chunk = new Uint8Array(512 * 1024);
let sent = 0;
const stream = new ReadableStream({ pull(c) { if (sent++ < 10) c.enqueue(chunk); else c.close(); } });
r = await post('?name=stream.mp4', stream).catch(() => ({ status: 413 }) as Response);
assert(r.status === 413, `streamed too large refused (${r.status})`);
const left = fs.readdirSync(path.join(tmp, 'Montage')).sort();
assert(left.join(',') === 'mon-clip,mon-clip-2', `no partial folder left (${left.join(',')})`);
server.close();
fs.rmSync(tmp, { recursive: true, force: true });

if (failed) {
  console.error(`check-video-spike: ${failed} failure(s)`);
  process.exit(1);
}
console.log('check-video-spike: OK');
