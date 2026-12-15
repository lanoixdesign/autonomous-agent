/**
 * Video module spike runner (NOT part of bun run lint). Used by .github/workflows/video-module.yml on macOS arm64,
 * macOS Intel and Windows x64 runners, and locally with overrides:
 *   bun scripts/video-spike-run.ts --out spike-out [--whisper path/to/whisper-cli] [--ffmpeg f --ffprobe p]
 * It downloads the pinned binaries (SHA-256 checked), runs the recipes of src/video/ffmpeg.ts and whisper-cli, checks
 * the results with ffprobe and writes report.json + report.md. No key or secret is read.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { downloadFile, sha256File } from '../src/local-engine.ts';
import { VIDEO_COMPONENTS, VOICE_MODELS, WHISPER_CPP_TAG, videoPlatformKey } from '../src/video/manifest.ts';
import { audioForWhisperArgs, parseSilences, renderArgs, renderGraph, silenceDetectArgs, toSrt, type Preset } from '../src/video/ffmpeg.ts';
import { FILLER_PROMPT, defaultWhisperThreads, whisperArgs, wordsFromFullJson } from '../src/video/whisper.ts';

const argv = process.argv.slice(2);
const opt = (k: string) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 ? argv[i + 1] : undefined;
};
const OUT = path.resolve(opt('out') || 'spike-out');
const BIN = path.join(OUT, 'bin');
const WORK = path.join(OUT, 'work');
fs.mkdirSync(BIN, { recursive: true });
fs.mkdirSync(WORK, { recursive: true });
const exe = process.platform === 'win32' ? '.exe' : '';
const plat = videoPlatformKey();
const report: Record<string, any> = { platform: `${process.platform}-${process.arch}`, os: os.release(), cpus: os.cpus().length, cpu: os.cpus()[0]?.model, checks: [] as any[] };
let failures = 0;
function check(name: string, ok: boolean, detail: any = '') {
  report.checks.push({ name, ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail !== '' ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
}
function run(bin: string, args: string[], cwd = WORK): { code: number; out: string; err: string; ms: number } {
  const t = Date.now();
  const r = spawnSync(bin, args, { cwd, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '', TEMP: process.env.TEMP || os.tmpdir(), HOME: process.env.HOME || '' } });
  return { code: r.status ?? -1, out: String(r.stdout || ''), err: String(r.stderr || r.error || ''), ms: Date.now() - t };
}

async function fetchTool(id: 'ffmpeg' | 'ffprobe'): Promise<string> {
  const override = opt(id);
  if (override) return override;
  if (!plat) throw new Error('no pinned asset for this platform: pass --' + id);
  const a = VIDEO_COMPONENTS.find((c) => c.id === id)!.assets[plat];
  const gz = path.join(OUT, 'downloads', path.basename(new URL(a.url).pathname));
  const t = Date.now();
  await downloadFile(a.url, gz, { sha256: a.sha256, size: a.size });
  const dest = path.join(BIN, id + exe);
  fs.writeFileSync(dest, zlib.gunzipSync(fs.readFileSync(gz)));
  if (process.platform !== 'win32') fs.chmodSync(dest, 0o755);
  check(`${id}: download + SHA-256 + gunzip`, fs.statSync(dest).size > 10_000_000, `${a.size} B in ${Date.now() - t} ms`);
  return dest;
}

async function fetchWhisper(): Promise<string | null> {
  const override = opt('whisper');
  if (override) return path.resolve(override);
  if (plat !== 'win32-x64') return null;
  const a = VIDEO_COMPONENTS.find((c) => c.id === 'whisper')!.assets[plat];
  const zip = path.join(OUT, 'downloads', 'whisper-bin-x64.zip');
  await downloadFile(a.url, zip, { sha256: a.sha256, size: a.size });
  const dir = path.join(BIN, 'whisper');
  fs.mkdirSync(dir, { recursive: true });
  // Extract only the kept entries. Windows: use the bsdtar shipped in System32 explicitly (GNU tar from Git-for-Windows reads 'D:\\x' as a remote host).
  const tarBin = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = run(tarBin, ['-xf', zip, '-C', dir, ...(a.keep || [])], OUT);
  check('whisper (Windows): download + SHA-256 + extract kept entries', r.code === 0, r.err.slice(0, 300));
  return path.join(dir, 'Release', 'whisper-cli.exe');
}

function signing(bin: string) {
  if (process.platform !== 'darwin') return;
  const cs = run('codesign', ['-dv', '--verbose=2', bin]);
  const v = run('codesign', ['--verify', '--strict', bin]);
  const arch = run('lipo', ['-archs', bin]);
  const minos = run('otool', ['-l', bin]);
  const m = /minos\s+([\d.]+)/.exec(minos.out) || /version\s+([\d.]+)\n\s+sdk/.exec(minos.out);
  const libs = run('otool', ['-L', bin]).out.split('\n').slice(1).map((l) => l.trim().split(' ')[0]).filter(Boolean);
  const xattr = run('xattr', ['-l', bin]).out.trim();
  const info = {
    signature: (cs.err.match(/Signature=.*|Authority=.*|flags=.*/g) || []).join(' | ') || cs.err.trim().slice(0, 200),
    verify: v.code === 0 ? 'valid' : v.err.trim().slice(0, 200),
    archs: arch.out.trim(),
    minos: m?.[1] || '?',
    non_system_libs: libs.filter((l) => !l.startsWith('/usr/lib/') && !l.startsWith('/System/')),
    quarantine: xattr.includes('quarantine'),
  };
  report.signing = { ...(report.signing || {}), [path.basename(bin)]: info };
  check(`${path.basename(bin)}: macOS signature / arch / min OS`, true, info);
}

function probe(ffprobe: string, file: string) {
  const r = run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(r.out || '{}');
  const v = (j.streams || []).find((s: any) => s.codec_type === 'video');
  const a = (j.streams || []).find((s: any) => s.codec_type === 'audio');
  return { duration: Number(j.format?.duration || 0), width: v?.width, height: v?.height, vcodec: v?.codec_name, acodec: a?.codec_name };
}

const ffmpeg = await fetchTool('ffmpeg');
const ffprobe = await fetchTool('ffprobe');
const ver = run(ffmpeg, ['-hide_banner', '-version']);
report.ffmpeg_version = ver.out.split('\n')[0];
check('ffmpeg runs', ver.code === 0, report.ffmpeg_version);
report.ffmpeg_config_has = Object.fromEntries(['--enable-gpl', '--enable-libx264', '--enable-libass', '--enable-libfreetype', '--enable-libfontconfig', '--enable-libmp3lame', '--enable-libopus', '--enable-videotoolbox'].map((f) => [f, ver.out.includes(f)]));
const filters = run(ffmpeg, ['-hide_banner', '-filters']).out;
const needF = ['subtitles', 'silencedetect', 'concat', 'trim', 'atrim', 'afade', 'boxblur', 'crop', 'pad', 'overlay', 'split', 'loudnorm'];
const missingF = needF.filter((f) => !new RegExp(`\\s${f}\\s`).test(filters));
check('ffmpeg filters present', missingF.length === 0, missingF.length ? 'missing: ' + missingF.join(',') : needF.join(','));
const enc = run(ffmpeg, ['-hide_banner', '-encoders']).out;
report.encoders = Object.fromEntries(['libx264', 'aac', 'h264_videotoolbox', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf'].map((e) => [e, new RegExp(`\\s${e}\\s`).test(enc)]));
check('encoders libx264 + aac', report.encoders.libx264 && report.encoders.aac, report.encoders);
signing(ffmpeg);
signing(ffprobe);

// ---- test media: 12 s 1280x720 with a tone that stops between 4 s and 5.5 s ----
let r = run(ffmpeg, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=12:size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12',
  '-af', "volume='if(between(t,4,5.5),0,1)':eval=frame", '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', 'src.mp4']);
check('generate test video', r.code === 0, r.code ? r.err.slice(-300) : '');
// portrait phone-like source (vertical) to check the 16:9 pad and 9:16 path
r = run(ffmpeg, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc2=duration=6:size=720x1280:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', 'portrait.mp4']);
check('generate portrait video', r.code === 0, r.code ? r.err.slice(-300) : '');

r = run(ffmpeg, silenceDetectArgs('src.mp4', -30, 0.6));
const sil = parseSilences(r.err, 12);
check('silencedetect finds the 4.0–5.5 s gap', sil.some((s) => Math.abs(s.start - 4) < 0.15 && Math.abs(s.end - 5.5) < 0.15), sil);

fs.writeFileSync(path.join(WORK, 'subs.srt'), toSrt([
  { start: 0.5, end: 2.4, text: 'Bonjour, ceci est un test ✓' },
  { start: 2.6, end: 6.0, text: "Deuxième phrase avec accents : éàçù — l'été" },
]));
// Font for libass (OFL). Real module: shipped in the module release; here fetched for the test only.
const fontsDir = path.join(WORK, 'fonts');
fs.mkdirSync(fontsDir, { recursive: true });
let haveFont = false;
try {
  const fr = await fetch('https://github.com/notofonts/notofonts.github.io/raw/main/fonts/NotoSans/hinted/ttf/NotoSans-Bold.ttf');
  if (fr.ok) {
    fs.writeFileSync(path.join(fontsDir, 'NotoSans-Bold.ttf'), Buffer.from(await fr.arrayBuffer()));
    haveFont = true;
  }
} catch { /* offline */ }
check('test font fetched (Noto Sans Bold, OFL)', haveFont);

const segs = [{ start: 0.5, end: 3.0 }, { start: 6.0, end: 10.0 }];
report.renders = {};
const cases: Array<{ name: string; src: string; preset: Preset; subs: boolean; fonts: boolean; quality?: 'fast' | 'good' }> = [
  { name: '16x9-plain', src: 'src.mp4', preset: '16:9', subs: false, fonts: false },
  { name: '9x16-subs-fontsdir', src: 'src.mp4', preset: '9:16', subs: true, fonts: true },
  { name: '1x1-subs-fontsdir', src: 'src.mp4', preset: '1:1', subs: true, fonts: true, quality: 'fast' },
  { name: '9x16-subs-no-fontsdir', src: 'src.mp4', preset: '9:16', subs: true, fonts: false },
  { name: 'portrait-16x9-subs', src: 'portrait.mp4', preset: '16:9', subs: true, fonts: true },
];
for (const c of cases) {
  const s = c.src === 'portrait.mp4' ? [{ start: 0.5, end: 2.5 }, { start: 3.5, end: 5.5 }] : segs;
  const want = s.reduce((n, x) => n + x.end - x.start, 0);
  const graph = `graph-${c.name}.txt`;
  fs.writeFileSync(path.join(WORK, graph), renderGraph(s, c.preset, c.subs ? { file: 'subs.srt', fontsDir: c.fonts && haveFont ? 'fonts' : undefined } : undefined));
  const out = `out-${c.name}.mp4`;
  r = run(ffmpeg, renderArgs(c.src, graph, out, c.quality || 'good'));
  const p = r.code === 0 ? probe(ffprobe, path.join(WORK, out)) : null;
  const fontWarn = (r.err.match(/fontselect[^\n]*|Glyph[^\n]*|font provider[^\n]*|fontconfig[^\n]*/gi) || []).slice(0, 3);
  report.renders[c.name] = { code: r.code, ms: r.ms, probe: p, font_messages: fontWarn, tail: r.code ? r.err.slice(-400) : '' };
  const [W, H] = c.preset === '16:9' ? [1920, 1080] : c.preset === '9:16' ? [1080, 1920] : [1080, 1080];
  check(`render ${c.name}`, !!p && p.width === W && p.height === H && Math.abs(p.duration - want) < 0.25 && p.vcodec === 'h264' && p.acodec === 'aac',
    p ? `${p.width}x${p.height} ${p.duration.toFixed(2)}s (want ${want}s) in ${r.ms} ms${fontWarn.length ? ' fonts: ' + fontWarn.join(' / ') : ''}` : r.err.slice(-300));
}
// a frame with subtitles for visual inspection (artifact)
run(ffmpeg, ['-hide_banner', '-y', '-ss', '1.0', '-i', 'out-9x16-subs-fontsdir.mp4', '-frames:v', '1', '-vf', 'scale=360:-2', 'frame-9x16-subs.jpg']);
run(ffmpeg, ['-hide_banner', '-y', '-ss', '1.0', '-i', 'out-9x16-subs-no-fontsdir.mp4', '-frames:v', '1', '-vf', 'scale=360:-2', 'frame-9x16-subs-nofont.jpg']);

// ---- whisper ----
const whisper = await fetchWhisper();
if (!whisper || !fs.existsSync(whisper)) {
  check('whisper-cli available', false, 'no whisper-cli for this platform (pass --whisper)');
} else {
  signing(whisper);
  const wv = run(whisper, ['--version']);
  check('whisper-cli runs', wv.code === 0 || /whisper/i.test(wv.out + wv.err), (wv.out + wv.err).trim().split('\n').pop());
  report.whisper_version = (wv.out + wv.err).trim().split('\n').pop();
  const model = VOICE_MODELS.find((m) => m.id === 'base-q5_1')!;
  const mp = path.join(OUT, 'models', model.file);
  await downloadFile(model.url, mp, { sha256: model.sha256, size: model.size });
  check('model base-q5_1: download + SHA-256', true, `${model.size} B`);
  const jfk = path.join(OUT, 'downloads', 'jfk.wav');
  await downloadFile(`https://raw.githubusercontent.com/ggml-org/whisper.cpp/${WHISPER_CPP_TAG}/samples/jfk.wav`, jfk);
  report.jfk_sha256 = await sha256File(jfk);
  // Through our own audio recipe (as for a video), then whisper: proves the WAV format we produce is accepted.
  r = run(ffmpeg, audioForWhisperArgs(jfk, 'jfk16k.wav'));
  check('audio recipe → 16 kHz mono WAV', r.code === 0, r.code ? r.err.slice(-200) : '');
  fs.copyFileSync(mp, path.join(WORK, 'model.bin'));
  const threads = defaultWhisperThreads(os.availableParallelism?.() || os.cpus().length);
  for (const [name, lang, prompt] of [['auto', 'auto', undefined], ['en-fillers', 'en', FILLER_PROMPT.en]] as const) {
    r = run(whisper, whisperArgs({ model: 'model.bin', wav: 'jfk16k.wav', outBase: `w-${name}`, lang, threads, prompt }));
    const jf = path.join(WORK, `w-${name}.json`);
    let words: any[] = [];
    let language = '';
    try {
      ({ words, language } = wordsFromFullJson(JSON.parse(fs.readFileSync(jf, 'utf-8'))));
    } catch (e: any) {
      report[`whisper_${name}_error`] = String(e?.message || e) + ' ' + r.err.slice(-300);
    }
    const speed = 11 / (r.ms / 1000);
    report[`whisper_${name}`] = { code: r.code, ms: r.ms, threads, speed_x_realtime: Math.round(speed * 100) / 100, language, words: words.length, text: words.map((w) => w.w).join(' '), progress_lines: (r.err.match(/progress = \d+%/g) || []).length };
    check(`whisper ${name}: words with timestamps`, words.length >= 18 && words.some((w) => /countr/i.test(w.w)), `${words.length} words, lang=${language}, ${r.ms} ms (≈${speed.toFixed(1)}× realtime incl. model load)`);
  }
}

report.failures = failures;
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
const md = [`### Video module spike — ${report.platform} (${report.cpu}, ${report.cpus} CPUs)`, '', '| Check | Result | Detail |', '|---|---|---|',
  ...report.checks.map((c: any) => `| ${c.name} | ${c.ok ? '✅' : '❌'} | ${String(typeof c.detail === 'string' ? c.detail : JSON.stringify(c.detail)).replace(/\|/g, '\\|').slice(0, 400)} |`)].join('\n');
fs.writeFileSync(path.join(OUT, 'report.md'), md + '\n');
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
console.log(failures ? `\n${failures} failure(s)` : '\nall checks passed');
process.exit(failures ? 1 : 0);
