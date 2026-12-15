/**
 * The optional video module: install / uninstall / status (phase 1).
 *
 * Rules (owner decisions): nothing is downloaded until the user clicks "Installer" on a card (the install route is
 * CSRF-protected and the agent has no tool that installs); everything goes to <state>/addons/video; every file is
 * pinned (URL + size + SHA-256, src/video/manifest.ts); uninstall removes the folder (the user's projects stay in the
 * workspace).
 *
 * Development on Linux (no module build exists for it): set AA_VIDEO_FFMPEG, AA_VIDEO_FFPROBE, AA_VIDEO_WHISPER,
 * AA_VIDEO_MODEL and optionally AA_VIDEO_FONTS to existing paths; the module then reports "ready" (override: true).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DownloadError, downloadFile, extractArchive, gunzipFile } from '../downloads.js';
import {
  DEFAULT_VOICE_MODEL,
  VIDEO_COMPONENTS,
  VIDEO_FONTS,
  VIDEO_MIN_DARWIN,
  VIDEO_MODULE_VERSION,
  VIDEO_PLATFORMS,
  VOICE_MODELS,
  assetReady,
  installDownloadSize,
  videoPlatformKey,
  type FontAsset,
  type VideoComponent,
  type VideoPlatform,
  type VoiceModel,
} from './manifest.js';
import { freeBytes } from './upload.js';

export type VideoPaths = { ffmpeg: string; ffprobe: string; whisper: string; model: string; fontsDir: string | null; modelId: string };

export type VideoModuleStatus = {
  state: 'absent' | 'installing' | 'ready' | 'error' | 'unsupported';
  version: string;
  platform: string;
  /** '' | 'platform' | 'macos_too_old' | 'pending_release' (macOS whisper-cli waits for the addon-video-1 release). */
  reason: string;
  download_bytes: number;
  received: number;
  total: number;
  step: string;
  error: string;
  code: string;
  override: boolean;
  installed_bytes: number;
  model: string;
  components: Array<{ id: string; license: string; size: number; source: string }>;
};

type Manifest = { components: VideoComponent[]; fonts: FontAsset[]; models: VoiceModel[] };

export class VideoModule {
  readonly root: string;
  private st: { state: VideoModuleStatus['state']; received: number; total: number; step: string; error: string; code: string } = {
    state: 'absent', received: 0, total: 0, step: '', error: '', code: '',
  };
  private abort: AbortController | null = null;
  private offers = new Map<string, number>();
  private manifest: Manifest;
  private platform: VideoPlatform | null;

  constructor(
    stateDir: string,
    private opts: { fetchImpl?: typeof fetch; manifest?: Partial<Manifest>; platform?: VideoPlatform | null; env?: NodeJS.ProcessEnv; darwinRelease?: string } = {}
  ) {
    this.root = path.join(stateDir, 'addons', 'video');
    this.manifest = { components: VIDEO_COMPONENTS, fonts: VIDEO_FONTS, models: VOICE_MODELS, ...(opts.manifest || {}) };
    // AA_VIDEO_PLATFORM: development only (show the install card on Linux for UI work); installing still needs that platform.
    const fake = (opts.env || process.env).AA_VIDEO_PLATFORM;
    this.platform = opts.platform !== undefined ? opts.platform : (VIDEO_PLATFORMS as readonly string[]).includes(String(fake)) ? (fake as VideoPlatform) : videoPlatformKey();
  }

  private env(): NodeJS.ProcessEnv {
    return this.opts.env || process.env;
  }

  /** Dev/test override (Linux): all four paths must exist. */
  private overridePaths(): VideoPaths | null {
    const e = this.env();
    const p = [e.AA_VIDEO_FFMPEG, e.AA_VIDEO_FFPROBE, e.AA_VIDEO_WHISPER, e.AA_VIDEO_MODEL];
    if (!p.every((x) => x && fs.existsSync(x))) return null;
    const fonts = e.AA_VIDEO_FONTS && fs.existsSync(e.AA_VIDEO_FONTS) ? path.resolve(e.AA_VIDEO_FONTS) : null;
    return { ffmpeg: path.resolve(p[0]!), ffprobe: path.resolve(p[1]!), whisper: path.resolve(p[2]!), model: path.resolve(p[3]!), fontsDir: fonts, modelId: path.basename(p[3]!) };
  }

  private readInstalled(): VideoPaths | null {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.root, 'installed.json'), 'utf-8'));
      const p: VideoPaths = {
        ffmpeg: path.join(this.root, j.ffmpeg), ffprobe: path.join(this.root, j.ffprobe), whisper: path.join(this.root, j.whisper),
        model: path.join(this.root, j.model), fontsDir: j.fontsDir ? path.join(this.root, j.fontsDir) : null, modelId: String(j.modelId || ''),
      };
      return [p.ffmpeg, p.ffprobe, p.whisper, p.model].every((x) => fs.existsSync(x)) ? p : null;
    } catch {
      return null;
    }
  }

  /** Paths of the installed programs, or null when the module is not ready. */
  paths(): VideoPaths | null {
    return this.overridePaths() || this.readInstalled();
  }

  ready(): boolean {
    return this.paths() !== null;
  }

  /** Why this computer cannot install the module ('' = it can). */
  unsupportedReason(): string {
    if (!this.platform) return 'platform';
    if (this.platform.startsWith('darwin')) {
      const [maj, min] = String(this.opts.darwinRelease ?? os.release()).split('.').map((x) => Number(x) || 0);
      if (maj < VIDEO_MIN_DARWIN[0] || (maj === VIDEO_MIN_DARWIN[0] && min < VIDEO_MIN_DARWIN[1])) return 'macos_too_old';
    }
    for (const c of this.manifest.components) if (!assetReady(c.assets[this.platform])) return 'pending_release';
    return '';
  }

  status(): VideoModuleStatus {
    const ov = this.overridePaths();
    const paths = ov || this.readInstalled();
    const reason = paths ? '' : this.unsupportedReason();
    let state = this.st.state;
    if (state !== 'installing') state = paths ? 'ready' : reason ? 'unsupported' : state === 'error' ? 'error' : 'absent';
    const p = this.platform;
    return {
      state,
      version: VIDEO_MODULE_VERSION,
      platform: p || process.platform + '-' + process.arch,
      reason,
      download_bytes: p ? installDownloadSize(p) : 0,
      received: this.st.received,
      total: this.st.total,
      step: this.st.step,
      error: this.st.error,
      code: this.st.code,
      override: Boolean(ov),
      installed_bytes: ov ? 0 : dirSize(this.root),
      model: paths?.modelId || '',
      components: this.manifest.components.map((c) => ({ id: c.id, license: c.license, size: p ? c.assets[p]?.size || 0 : 0, source: c.source })),
    };
  }

  /** The agent asked to offer the module in this conversation: the UI shows the install card (no download). */
  offer(taskId: string | null | undefined): void {
    if (taskId) this.offers.set(taskId, Date.now());
  }

  offered(taskId: string | null | undefined): boolean {
    return Boolean(taskId && this.offers.has(taskId));
  }

  dismiss(taskId: string | null | undefined): void {
    if (taskId) this.offers.delete(taskId);
  }

  /** Start the install in the background. Only called by the CSRF-protected route behind the card's button. */
  install(): VideoModuleStatus {
    if (this.st.state === 'installing' || this.ready()) return this.status();
    const reason = this.unsupportedReason();
    if (reason) {
      this.st = { ...this.st, state: 'error', error: reason, code: reason };
      return this.status();
    }
    this.abort = new AbortController();
    this.st = { state: 'installing', received: 0, total: installDownloadSize(this.platform!), step: 'check', error: '', code: '' };
    this.runInstall(this.abort.signal).then(
      () => {
        this.st = { ...this.st, state: 'ready', step: 'done' };
      },
      (e: any) => {
        const code = e?.name === 'AbortError' || this.abort?.signal.aborted ? 'cancelled' : e?.code || 'install_failed';
        this.st = { ...this.st, state: 'error', error: String(e?.message || e).slice(0, 300), code };
      }
    );
    return this.status();
  }

  /** Await the running install (tests). */
  async waitIdle(timeoutMs = 120000): Promise<VideoModuleStatus> {
    const t0 = Date.now();
    while (this.st.state === 'installing' && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 50));
    return this.status();
  }

  cancel(): VideoModuleStatus {
    this.abort?.abort();
    return this.status();
  }

  /** Remove the module folder. Projects (videos, exports) are in the workspace and stay. */
  uninstall(): VideoModuleStatus {
    if (this.st.state === 'installing') this.abort?.abort();
    fs.rmSync(this.root, { recursive: true, force: true });
    this.st = { state: 'absent', received: 0, total: 0, step: '', error: '', code: '' };
    return this.status();
  }

  private async runInstall(signal: AbortSignal): Promise<void> {
    const p = this.platform!;
    const root = this.root;
    const dl = path.join(root, 'downloads');
    fs.mkdirSync(dl, { recursive: true });
    const need = installDownloadSize(p) * 2.2; // archives + unpacked files
    const free = freeBytes(root);
    if (free !== null && free < need) throw new DownloadError('disk_full', String(Math.round(need / 1048576)) + ' MB needed, ' + Math.round(free / 1048576) + ' MB free');
    let base = 0;
    const get = async (url: string, dest: string, sha256: string, size: number, step: string) => {
      this.st.step = step;
      await downloadFile(url, dest, {
        sha256, size, signal, fetchImpl: this.opts.fetchImpl,
        onProgress: (r) => {
          this.st.received = base + r;
        },
      });
      base += size;
      this.st.received = base;
    };
    const exe = (n: string) => (p.startsWith('win32') ? n + '.exe' : n);
    const rel: Record<string, string> = {};
    for (const c of this.manifest.components) {
      const a = c.assets[p];
      const file = path.join(dl, path.basename(new URL(a.url).pathname));
      await get(a.url, file, a.sha256, a.size, c.id);
      if (a.format === 'gz') {
        const out = path.join(root, 'bin', exe(a.bin || c.id));
        await gunzipFile(file, out);
        rel[c.id] = path.relative(root, out);
      } else if (a.format === 'zip' || a.format === 'tar.gz') {
        const dir = path.join(root, 'bin', c.id);
        extractArchive(file, dir, a.keep || []);
        const found = findFile(dir, exe(a.bin || c.id));
        if (!found) throw new DownloadError('extract_failed', (a.bin || c.id) + ' not found in the archive');
        rel[c.id] = path.relative(root, found);
      } else {
        const out = path.join(root, 'bin', exe(a.bin || c.id));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.renameSync(file, out);
        rel[c.id] = path.relative(root, out);
      }
      if (!p.startsWith('win32')) fs.chmodSync(path.join(root, rel[c.id]), 0o755);
      fs.rmSync(file, { force: true });
      fs.rmSync(file + '.ok', { force: true });
    }
    for (const f of this.manifest.fonts) await get(f.url, path.join(root, 'fonts', f.file), f.sha256, f.size, 'fonts');
    fs.writeFileSync(path.join(root, 'fonts', 'NOTICE.txt'), 'Noto Sans (Copyright 2022 The Noto Project Authors) and Anton (Copyright 2020 The Anton Project Authors) are licensed under the SIL Open Font License 1.1 (OFL.txt).\n');
    const model = this.manifest.models.find((m) => m.id === DEFAULT_VOICE_MODEL) || this.manifest.models[0];
    await get(model.url, path.join(root, 'models', model.file), model.sha256, model.size, 'model');
    fs.rmSync(dl, { recursive: true, force: true });
    fs.writeFileSync(
      path.join(root, 'installed.json'),
      JSON.stringify({ version: VIDEO_MODULE_VERSION, platform: p, ffmpeg: rel.ffmpeg, ffprobe: rel.ffprobe, whisper: rel.whisper, model: path.join('models', model.file), modelId: model.id, fontsDir: 'fonts', at: new Date().toISOString() }, null, 2)
    );
  }
}

function findFile(dir: string, name: string): string | null {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const f = findFile(p, name);
      if (f) return f;
    } else if (e.name === name) return p;
  }
  return null;
}

function dirSize(dir: string): number {
  let n = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      n += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
    }
  } catch {
    /* absent */
  }
  return n;
}
