/**
 * Video module service (phase 1): projects, background jobs (probe, transcription, preview, render) and the
 * validation gate. Used by the agent tools (src/video/tools.ts) and the routes (src/video/routes.ts).
 *
 * Gate: a render needs project.validated.sha === planSha(project). Only the CSRF route behind the "Valider" button
 * writes "validated"; changing the plan or the subtitle style changes planSha, so the user must validate again.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactText, scrubbedEnv } from '../redact.js';
import { DEFAULT_STYLE, applyStyle, buildAss, captionsFrom, normalizeStyle, retimeWords, srtCues, type Caption, type SubStyle } from './ass.js';
import { audioForWhisperArgs, checkSegments, frameArgs, parseFfmpegProgress, parseProbe, parseSilences, probeArgs, renderArgs, renderGraph, silenceDetectArgs, toSrt, type Probe, type Seg } from './ffmpeg.js';
import type { VideoModule, VideoPaths } from './module.js';
import { defaultWhisperThreads, parseProgress, whisperArgs, wordsFromFullJson, type Word } from './whisper.js';

/** Owner decision: 60 minutes max per video (and 4 GB, enforced by the upload route). */
export const VIDEO_MAX_SECONDS = 60 * 60;

export type PlanSegment = { start: number; end: number; label?: string };
export type JobInfo = { id: string; kind: 'probe' | 'transcribe' | 'preview' | 'render'; state: 'running' | 'done' | 'error' | 'cancelled'; percent: number; message: string; at: string };

export type VideoProject = {
  id: string;
  name: string;
  task_id: string | null;
  agent_id: string | null;
  source: string;
  bytes: number;
  sha256: string;
  created_at: string;
  probe?: Probe;
  transcript?: { language: string; words: number; at: string; model: string; seconds: number };
  plan?: { title: string; segments: PlanSegment[]; version: number; at: string };
  validated?: { sha: string; at: string };
  style: SubStyle;
  preview?: { file: string; at: string; sha: string };
  outputs: Array<{ file: string; srt: string; preset: '16:9'; at: string; seconds: number; render_ms: number }>;
  job?: JobInfo;
};

const ID_RE = /^[a-z0-9][a-z0-9-]{0,60}$/;

export class VideoService {
  private running = new Map<string, { child: ReturnType<typeof spawn> | null; cancelled: boolean }>();
  private heavy: Promise<unknown> = Promise.resolve();

  constructor(
    readonly module: VideoModule,
    private workspace: string,
    private stateDir: string
  ) {}

  projectsRoot(): string {
    return path.join(this.workspace, 'Montage');
  }

  dir(id: string): string {
    if (!ID_RE.test(id)) throw new Error('unknown video project: ' + id);
    return path.join(this.projectsRoot(), id);
  }

  get(id: string): VideoProject | null {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(this.dir(id), 'project.json'), 'utf-8'));
      p.style = normalizeStyle(p.style);
      p.outputs = Array.isArray(p.outputs) ? p.outputs : [];
      return p;
    } catch {
      return null;
    }
  }

  require(id: string): VideoProject {
    const p = this.get(String(id || ''));
    if (!p) throw new Error('unknown video project "' + id + '": call video_projects to see the projects of this conversation');
    return p;
  }

  save(p: VideoProject): void {
    const f = path.join(this.dir(p.id), 'project.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(p, null, 2));
    fs.renameSync(f + '.tmp', f);
  }

  list(taskId?: string | null): VideoProject[] {
    let ids: string[] = [];
    try {
      ids = fs.readdirSync(this.projectsRoot());
    } catch {
      return [];
    }
    return ids
      .filter((i) => ID_RE.test(i))
      .map((i) => this.get(i))
      .filter((p): p is VideoProject => Boolean(p) && (taskId === undefined || p!.task_id === taskId))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  // ------------------------------------------------------------ styles remembered per agent (in the state dir)
  private stylesFile(): string {
    return path.join(this.stateDir, 'video-styles.json');
  }

  rememberedStyle(agentId: string | null): SubStyle {
    try {
      const all = JSON.parse(fs.readFileSync(this.stylesFile(), 'utf-8'));
      return normalizeStyle(all[agentId || '_'] || all._ || DEFAULT_STYLE);
    } catch {
      return { ...DEFAULT_STYLE };
    }
  }

  rememberStyle(agentId: string | null, style: SubStyle): void {
    let all: Record<string, SubStyle> = {};
    try {
      all = JSON.parse(fs.readFileSync(this.stylesFile(), 'utf-8'));
    } catch {
      /* first time */
    }
    all[agentId || '_'] = style;
    all._ = style; // fallback: the user's last style
    fs.mkdirSync(this.stateDir, { recursive: true });
    fs.writeFileSync(this.stylesFile(), JSON.stringify(all, null, 2));
  }

  /** Called by the upload route once the file is on disk. */
  async createProject(info: { id: string; name: string; source: string; bytes: number; sha256: string; task_id: string | null; agent_id: string | null }): Promise<VideoProject> {
    const p: VideoProject = { ...info, created_at: new Date().toISOString(), style: this.rememberedStyle(info.agent_id), outputs: [] };
    this.save(p);
    try {
      await this.probe(p.id);
    } catch {
      /* reported in the project job */
    }
    return this.require(p.id);
  }

  /** Bind a project that was uploaded before the conversation existed. */
  claim(p: VideoProject, taskId: string | null | undefined, agentId?: string | null): VideoProject {
    if (!p.task_id && taskId) {
      p.task_id = taskId;
      if (agentId && !p.agent_id) p.agent_id = agentId;
      this.save(p);
    }
    return p;
  }

  planSha(p: VideoProject): string {
    return crypto.createHash('sha256').update(JSON.stringify({ s: p.plan?.segments || [], st: p.style, preset: '16:9' })).digest('hex');
  }

  isValidated(p: VideoProject): boolean {
    return Boolean(p.plan && p.validated && p.validated.sha === this.planSha(p));
  }

  silences(p: VideoProject): Seg[] {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir(p.id), 'transcript.json'), 'utf-8')).silences || [];
    } catch {
      return [];
    }
  }

  words(p: VideoProject): Word[] {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir(p.id), 'transcript.json'), 'utf-8')).words || [];
    } catch {
      return [];
    }
  }

  // ------------------------------------------------------------ plan / style / validation
  setPlan(p: VideoProject, title: string, segments: PlanSegment[], opts: { dropPauses?: boolean } = {}): { project: VideoProject; error: string | null; dropped: number } {
    let segs: PlanSegment[] = segments
      .map((s) => ({ start: round2(Number(s.start)), end: round2(Number(s.end)), label: String(s.label || '').slice(0, 80) }))
      .sort((a, b) => a.start - b.start);
    let dropped = 0;
    if (opts.dropPauses) {
      const before = segs.reduce((n, x) => n + x.end - x.start, 0);
      segs = dropPauses(segs, this.silences(p));
      dropped = round2(before - segs.reduce((n, x) => n + x.end - x.start, 0));
    }
    const dur = p.probe?.duration || 0;
    const err = checkSegments(segs, dur);
    if (err) return { project: p, error: err, dropped };
    p.plan = { title: String(title || '').slice(0, 120), segments: segs, version: (p.plan?.version || 0) + 1, at: new Date().toISOString() };
    this.save(p);
    return { project: p, error: null, dropped };
  }

  setStyle(p: VideoProject, patch: Record<string, any>): { project: VideoProject; errors: string[] } {
    const { style, errors } = applyStyle(p.style, patch);
    p.style = style;
    this.save(p);
    this.rememberStyle(p.agent_id, style);
    return { project: p, errors };
  }

  /** Only for the CSRF route behind the "Valider" button: the sha must be the one the user saw. */
  validate(p: VideoProject, sha: string): boolean {
    if (!p.plan || sha !== this.planSha(p)) return false;
    p.validated = { sha, at: new Date().toISOString() };
    this.save(p);
    return true;
  }

  // ------------------------------------------------------------ jobs
  private paths(): VideoPaths {
    const p = this.module.paths();
    if (!p) throw new Error('the video module is not installed');
    return p;
  }

  private setJob(p: VideoProject, job: JobInfo): void {
    const cur = this.get(p.id) || p;
    cur.job = job;
    this.save(cur);
    Object.assign(p, cur);
  }

  private exec(jobKey: string, bin: string, args: string[], cwd: string, onOut?: (s: string) => void, onErr?: (s: string) => void): Promise<{ code: number; out: string; err: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, { cwd, env: scrubbedEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const slot = this.running.get(jobKey);
      if (slot) slot.child = child;
      let out = '', err = '';
      child.stdout.on('data', (c: Buffer) => {
        const s = c.toString('utf-8');
        out = (out + s).slice(-200000);
        onOut?.(s);
      });
      child.stderr.on('data', (c: Buffer) => {
        const s = c.toString('utf-8');
        err = (err + s).slice(-20000);
        onErr?.(s);
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code: code ?? -1, out, err }));
    });
  }

  /** Run one job: heavy ones (transcribe, render) one at a time. The promise resolves when the job ends. */
  private job(p: VideoProject, kind: JobInfo['kind'], fn: (key: string, progress: (pc: number, msg?: string) => void) => Promise<string>): Promise<JobInfo> {
    const id = kind + '-' + Date.now().toString(36);
    const key = p.id;
    if (this.running.has(key)) throw new Error('a job is already running on this project (' + (p.job?.kind || '') + ')');
    this.running.set(key, { child: null, cancelled: false });
    const at = new Date().toISOString();
    this.setJob(p, { id, kind, state: 'running', percent: 0, message: '', at });
    let last = 0;
    const progress = (pc: number, msg = '') => {
      const now = Date.now();
      if (now - last < 400 && pc < 100) return;
      last = now;
      this.setJob(p, { id, kind, state: 'running', percent: Math.round(Math.max(0, Math.min(100, pc))), message: msg, at });
    };
    const run = async (): Promise<JobInfo> => {
      try {
        const msg = await fn(key, progress);
        const done: JobInfo = { id, kind, state: 'done', percent: 100, message: msg, at };
        this.setJob(p, done);
        return done;
      } catch (e: any) {
        const cancelled = this.running.get(key)?.cancelled;
        const fail: JobInfo = { id, kind, state: cancelled ? 'cancelled' : 'error', percent: 0, message: redactText(String(e?.message || e)).slice(0, 400), at };
        this.setJob(p, fail);
        return fail;
      } finally {
        this.running.delete(key);
      }
    };
    if (kind === 'transcribe' || kind === 'render') {
      const prev = this.heavy;
      const next = prev.catch(() => undefined).then(run);
      this.heavy = next;
      return next;
    }
    return run();
  }

  cancel(p: VideoProject): boolean {
    const slot = this.running.get(p.id);
    if (!slot) return false;
    slot.cancelled = true;
    slot.child?.kill();
    return true;
  }

  busy(p: VideoProject): boolean {
    return this.running.has(p.id);
  }

  async probe(id: string): Promise<JobInfo> {
    const p = this.require(id);
    const paths = this.paths();
    return this.job(p, 'probe', async (key) => {
      const r = await this.exec(key, paths.ffprobe, probeArgs(p.source), this.dir(p.id));
      if (r.code !== 0) throw new Error('this file cannot be read as a video (' + r.err.trim().split('\n').pop() + ')');
      const probe = parseProbe(JSON.parse(r.out));
      const cur = this.require(p.id);
      cur.probe = probe;
      this.save(cur);
      Object.assign(p, cur);
      if (!probe.has_audio) return 'no sound track';
      if (probe.duration > VIDEO_MAX_SECONDS) return 'too long';
      return 'ok';
    });
  }

  /** Local transcription: ffmpeg → 16 kHz WAV → whisper-cli (always with -l). */
  transcribe(id: string, lang: 'fr' | 'en' | 'auto'): Promise<JobInfo> {
    const p = this.require(id);
    if (!p.probe?.has_audio) throw new Error('this video has no sound track to transcribe');
    if (p.probe.duration > VIDEO_MAX_SECONDS) throw new Error('this video is longer than 60 minutes (limit of the module)');
    const paths = this.paths();
    const dir = this.dir(p.id);
    return this.job(p, 'transcribe', async (key, progress) => {
      const t0 = Date.now();
      fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
      progress(2, 'audio');
      const a = await this.exec(key, paths.ffmpeg, audioForWhisperArgs(p.source, 'work/audio.wav'), dir);
      if (a.code !== 0) throw new Error('could not extract the sound: ' + a.err.trim().split('\n').pop());
      progress(10, 'whisper');
      const args = whisperArgs({ model: paths.model, wav: 'work/audio.wav', outBase: 'work/whisper', lang, threads: defaultWhisperThreads(os.availableParallelism?.() || os.cpus().length) });
      const onLine = (s: string) => {
        const pc = parseProgress(s);
        if (pc != null) progress(10 + pc * 0.88, 'whisper');
      };
      const w = await this.exec(key, paths.whisper, args, dir, onLine, onLine);
      if (w.code !== 0) throw new Error('transcription failed: ' + w.err.trim().split('\n').slice(-2).join(' '));
      const parsed = wordsFromFullJson(JSON.parse(fs.readFileSync(path.join(dir, 'work', 'whisper.json'), 'utf-8')));
      // Pauses (Whisper stretches word ends over silences): help the agent place the cuts.
      progress(99, 'pauses');
      const sd = await this.exec(key, paths.ffmpeg, silenceDetectArgs('work/audio.wav', -30, 0.6), dir);
      const silences = sd.code === 0 ? parseSilences(sd.err, p.probe!.duration).map((x) => ({ start: round2(x.start), end: round2(x.end) })) : [];
      fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify({ language: parsed.language || lang, words: parsed.words, silences }, null, 1));
      fs.rmSync(path.join(dir, 'work', 'audio.wav'), { force: true });
      const cur = this.require(p.id);
      const seconds = Math.round((Date.now() - t0) / 100) / 10;
      cur.transcript = { language: parsed.language || lang, words: parsed.words.length, at: new Date().toISOString(), model: paths.modelId, seconds };
      this.save(cur);
      Object.assign(p, cur);
      return parsed.words.length + ' words in ' + seconds + ' s';
    });
  }

  /** Captions on the edited timeline (the whole video when there is no plan yet). */
  captions(p: VideoProject): Caption[] {
    const segs = p.plan?.segments || [{ start: 0, end: p.probe?.duration || 0 }];
    return captionsFrom(retimeWords(this.words(p), segs), p.style.max_words);
  }

  /** Still frame of the edited video with the current subtitle style. */
  preview(id: string, sampleText = 'Voici un exemple de sous-titre'): Promise<JobInfo> {
    const p = this.require(id);
    const paths = this.paths();
    const dir = this.dir(p.id);
    return this.job(p, 'preview', async (key) => {
      fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
      const segs = p.plan?.segments || [{ start: 0, end: p.probe?.duration || 0 }];
      const all = this.captions(p);
      const caps = all.some((c) => c.words.length >= 3) ? all.filter((c) => c.words.length >= 3) : all.filter((c) => c.words.length >= 2);
      let src: number;
      let preview: Caption[];
      if (caps.length) {
        const cap = caps[Math.min(caps.length - 1, Math.floor(caps.length * 0.3))];
        const mid = cap.words[Math.floor((cap.words.length - 1) / 2)];
        const ref = mid.s + 0.05;
        preview = [{ start: cap.start - ref, end: cap.end - ref, words: cap.words.map((w) => ({ ...w, s: w.s - ref, e: w.e - ref })) }];
        src = outToSource(ref, segs);
      } else {
        const ws = sampleText.split(/\s+/).slice(0, p.style.max_words);
        preview = [{ start: -0.5, end: 3, words: ws.map((w, i) => ({ i, w, s: i === 0 ? -0.5 : i * 0.3, e: (i + 1) * 0.3, p: 1 })) }];
        src = Math.min((p.probe?.duration || 1) * 0.3, 5);
      }
      fs.writeFileSync(path.join(dir, 'work', 'preview.ass'), buildAss(p.style, preview, 1920, 1080));
      const file = 'preview-' + Date.now().toString(36) + '.jpg';
      const subs = { file: 'work/preview.ass', fontsDir: paths.fontsDir ? path.relative(dir, paths.fontsDir).split(path.sep).join('/') : undefined };
      const r = await this.exec(key, paths.ffmpeg, frameArgs(p.source, src, '16:9', 'work/' + file, subs), dir);
      if (r.code !== 0) throw new Error('preview failed: ' + r.err.trim().split('\n').pop());
      const cur = this.require(p.id);
      if (cur.preview?.file && cur.preview.file !== 'work/' + file) fs.rmSync(path.join(dir, cur.preview.file), { force: true });
      cur.preview = { file: 'work/' + file, at: new Date().toISOString(), sha: this.planSha(cur) };
      this.save(cur);
      Object.assign(p, cur);
      return cur.preview.file;
    });
  }

  /** 16:9 render with burned-in styled subtitles + .srt. Refused unless the user validated this exact plan. */
  render(id: string): Promise<JobInfo> {
    const p = this.require(id);
    if (!this.isValidated(p)) throw new Error('refused: the user has not validated this plan. Ask them to click "Valider" on the plan card (changing the plan or the style needs a new validation).');
    const paths = this.paths();
    const dir = this.dir(p.id);
    return this.job(p, 'render', async (key, progress) => {
      const t0 = Date.now();
      const segs = p.plan!.segments;
      const total = segs.reduce((n, s) => n + s.end - s.start, 0);
      fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'exports'), { recursive: true });
      const caps = this.captions(p);
      const base = 'exports/' + p.id + '-16x9-v' + p.plan!.version;
      let subs;
      if (caps.length) {
        fs.writeFileSync(path.join(dir, 'work', 'subs.ass'), buildAss(p.style, caps, 1920, 1080));
        fs.writeFileSync(path.join(dir, base + '.srt'), toSrt(srtCues(caps)));
        subs = { file: 'work/subs.ass', ass: true, fontsDir: paths.fontsDir ? path.relative(dir, paths.fontsDir).split(path.sep).join('/') : undefined };
      }
      fs.writeFileSync(path.join(dir, 'work', 'graph.txt'), renderGraph(segs, '16:9', subs));
      const r = await this.exec(key, paths.ffmpeg, renderArgs(p.source, 'work/graph.txt', base + '.mp4'), dir, (s) => {
        const f = parseFfmpegProgress(s, total);
        if (f != null) progress(f * 100, 'render');
      });
      if (r.code !== 0) throw new Error('render failed: ' + r.err.trim().split('\n').slice(-2).join(' '));
      const cur = this.require(p.id);
      cur.outputs.push({ file: base + '.mp4', srt: caps.length ? base + '.srt' : '', preset: '16:9', at: new Date().toISOString(), seconds: round2(total), render_ms: Date.now() - t0 });
      this.save(cur);
      Object.assign(p, cur);
      return base + '.mp4';
    });
  }

  /** Wait for a job promise up to ms; returns the job (done) or null (still running). */
  static async within<T>(pr: Promise<T>, ms: number): Promise<T | null> {
    let timer: any;
    const t = new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)));
    try {
      return await Promise.race([pr, t]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Remove the pauses longer than minPause from keep-segments (a little silence stays on each side so speech is not
 * clipped). Parts shorter than 0.3 s are dropped.
 */
export function dropPauses(segs: PlanSegment[], silences: Array<{ start: number; end: number }>, minPause = 0.8, pad = 0.2): PlanSegment[] {
  const out: PlanSegment[] = [];
  for (const seg of segs) {
    let cur = seg.start;
    for (const x of silences) {
      if (x.end - x.start < minPause) continue;
      const a = Math.max(seg.start, x.start + pad), b = Math.min(seg.end, x.end - pad);
      if (b - a < minPause - 2 * pad || a <= cur) continue;
      if (a - cur >= 0.3) out.push({ ...seg, start: round2(cur), end: round2(a) });
      cur = b;
    }
    if (seg.end - cur >= 0.3) out.push({ ...seg, start: round2(cur), end: round2(seg.end) });
  }
  return out;
}

/** Output time → source time through the keep-segments. */
export function outToSource(t: number, segs: PlanSegment[]): number {
  let off = 0;
  for (const s of segs) {
    const d = s.end - s.start;
    if (t < off + d) return s.start + (t - off);
    off += d;
  }
  return segs.length ? segs[segs.length - 1].end - 0.05 : t;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
