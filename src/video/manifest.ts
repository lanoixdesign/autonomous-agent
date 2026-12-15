/**
 * Video module ("Montage vidéo") — pinned download manifest. PHASE 0 (spike): nothing in the app imports this yet,
 * and nothing is downloaded unless the user clicks (Phase 1). The manifest lives in the code on purpose: changing a
 * binary means a reviewed PR and an app release (no remote manifest).
 *
 * Hashes come from the GitHub release API "digest" field and the Hugging Face LFS oid, checked again by
 * scripts/video-spike-run.ts after download (14/12/2026).
 */

export const VIDEO_MODULE_VERSION = '0.1.0';
/** macOS 13.3 = Darwin 22.4 (same floor as the app window and the llama.cpp engine). */
export const VIDEO_MIN_DARWIN = [22, 4] as const;
export const VIDEO_PLATFORMS = ['darwin-arm64', 'darwin-x64', 'win32-x64'] as const;
export type VideoPlatform = (typeof VIDEO_PLATFORMS)[number];

/** Hosts a module download may come from (checked by scripts/check-video-spike.ts). */
export const VIDEO_ALLOWED_HOSTS = ['github.com', 'huggingface.co'];

export type VideoAsset = {
  url: string;
  /** Lowercase hex SHA-256 of the downloaded file; '' only while status is 'pending-release'. */
  sha256: string;
  size: number;
  /** How to unpack: 'gz' = one gzip-compressed executable, 'zip' = archive (only 'keep' entries are extracted). */
  format: 'gz' | 'zip' | 'tar.gz' | 'raw';
  /** Executable name once installed (without .exe). */
  bin?: string;
  /** For archives: entries to keep (exact names inside the archive). */
  keep?: string[];
  status?: 'pinned' | 'pending-release';
};

export type VideoComponent = {
  id: 'ffmpeg' | 'ffprobe' | 'whisper';
  license: string;
  source: string;
  notice: string;
  assets: Record<VideoPlatform, VideoAsset>;
};

const FFS = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/';
const FFS_NOTICE = 'FFmpeg 6.1.1 static build by the ffmpeg-static project (GPL-3.0: includes libx264, libx265, libass). Run as a separate program; the app itself stays MIT.';

export const WHISPER_CPP_TAG = 'b5907'; // whisper.cpp 1.9.6
const WSP = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_CPP_TAG}/`;
/** Release of THIS repository that carries the macOS whisper-cli builds (published 15/12/2026 with Micaël's OK, not marked "Latest"). */
export const VIDEO_MODULE_RELEASE_TAG = 'addon-video-1';
const OWN = `https://github.com/lanoixdesign/autonomous-agent/releases/download/${VIDEO_MODULE_RELEASE_TAG}/`;

const WIN_WHISPER_KEEP = [
  'Release/whisper-cli.exe',
  'Release/whisper.dll',
  'Release/ggml.dll',
  'Release/ggml-base.dll',
  'Release/ggml-cpu-x64.dll',
  'Release/ggml-cpu-sse42.dll',
  'Release/ggml-cpu-sandybridge.dll',
  'Release/ggml-cpu-haswell.dll',
  'Release/ggml-cpu-skylakex.dll',
  'Release/ggml-cpu-cannonlake.dll',
  'Release/ggml-cpu-cascadelake.dll',
  'Release/ggml-cpu-icelake.dll',
  'Release/ggml-cpu-alderlake.dll',
];

export const VIDEO_COMPONENTS: VideoComponent[] = [
  {
    id: 'ffmpeg',
    license: 'GPL-3.0-or-later',
    source: 'https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1 (FFmpeg source: https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz)',
    notice: FFS_NOTICE,
    assets: {
      'darwin-arm64': { url: FFS + 'ffmpeg-darwin-arm64.gz', sha256: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa', size: 19246198, format: 'gz', bin: 'ffmpeg' },
      'darwin-x64': { url: FFS + 'ffmpeg-darwin-x64.gz', sha256: '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106', size: 25296431, format: 'gz', bin: 'ffmpeg' },
      'win32-x64': { url: FFS + 'ffmpeg-win32-x64.gz', sha256: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77', size: 29581307, format: 'gz', bin: 'ffmpeg' },
    },
  },
  {
    id: 'ffprobe',
    license: 'GPL-3.0-or-later',
    source: 'https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1',
    notice: FFS_NOTICE,
    assets: {
      'darwin-arm64': { url: FFS + 'ffprobe-darwin-arm64.gz', sha256: 'd986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be', size: 19207077, format: 'gz', bin: 'ffprobe' },
      'darwin-x64': { url: FFS + 'ffprobe-darwin-x64.gz', sha256: 'd4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186', size: 25239438, format: 'gz', bin: 'ffprobe' },
      'win32-x64': { url: FFS + 'ffprobe-win32-x64.gz', sha256: 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d', size: 29521644, format: 'gz', bin: 'ffprobe' },
    },
  },
  {
    id: 'whisper',
    license: 'MIT',
    source: `https://github.com/ggml-org/whisper.cpp/tree/${WHISPER_CPP_TAG}`,
    notice: 'whisper.cpp (MIT). macOS builds are compiled by .github/workflows/video-module.yml from the same tag.',
    assets: {
      'darwin-arm64': { url: OWN + 'whisper-cli-darwin-arm64.tar.gz', sha256: 'b7ba04c6a83be5650781bca4faa7f14034489aafc3e76faccd8d40546900ba7b', size: 2125053, format: 'tar.gz', bin: 'whisper-cli' },
      'darwin-x64': { url: OWN + 'whisper-cli-darwin-x64.tar.gz', sha256: '9160007cf42940b311fdb3f1d92661c4ffcedc3f8f9ee77595150910aac23628', size: 1293452, format: 'tar.gz', bin: 'whisper-cli' },
      'win32-x64': { url: WSP + 'whisper-bin-x64.zip', sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b', size: 9168428, format: 'zip', bin: 'whisper-cli', keep: WIN_WHISPER_KEEP },
    },
  },
];

/** Hugging Face revision of ggerganov/whisper.cpp the model files are pinned to. */
export const WHISPER_MODELS_REVISION = '5359861c739e955e79d9a303bcbc70fb988958b1';
const HF = `https://huggingface.co/ggerganov/whisper.cpp/resolve/${WHISPER_MODELS_REVISION}/`;

export type VoiceModel = { id: string; file: string; url: string; sha256: string; size: number; license: string; tier: 'fast' | 'balanced' | 'precise' };

export const VOICE_MODELS: VoiceModel[] = [
  { id: 'base-q5_1', file: 'ggml-base-q5_1.bin', url: HF + 'ggml-base-q5_1.bin', sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898', size: 59707625, license: 'MIT', tier: 'fast' },
  { id: 'small-q5_1', file: 'ggml-small-q5_1.bin', url: HF + 'ggml-small-q5_1.bin', sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb', size: 190085487, license: 'MIT', tier: 'balanced' },
  { id: 'large-v3-turbo-q5_0', file: 'ggml-large-v3-turbo-q5_0.bin', url: HF + 'ggml-large-v3-turbo-q5_0.bin', sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2', size: 574041195, license: 'MIT', tier: 'precise' },
];

/**
 * Automatic model choice (owner decision, 14/12/2026): measured speed factor = audio seconds / compute seconds
 * on a short sample with the base model. >= 3 → small, otherwise base. Never the large model automatically.
 */
export function chooseVoiceModel(speedFactorBase: number | null): VoiceModel['id'] {
  if (speedFactorBase != null && Number.isFinite(speedFactorBase) && speedFactorBase >= 3) return 'small-q5_1';
  return 'base-q5_1';
}

export function videoPlatformKey(platform: string = process.platform, arch: string = process.arch): VideoPlatform | null {
  const k = `${platform}-${arch}`;
  return (VIDEO_PLATFORMS as readonly string[]).includes(k) ? (k as VideoPlatform) : null;
}

/** Bytes to download for the tools (ffmpeg + ffprobe + whisper) on one platform; pending assets count as 0. */
export function toolsDownloadSize(p: VideoPlatform): number {
  return VIDEO_COMPONENTS.reduce((n, c) => n + (c.assets[p]?.size || 0), 0);
}

/** Commits the subtitle fonts are pinned to (OFL-1.1). The module release may carry them later; same SHA-256. */
const NOTO = 'https://github.com/notofonts/notofonts.github.io/raw/697036293e33348e51314b5faaf0ae280b42b25d/fonts/NotoSans/hinted/ttf/';
const GFONTS = 'https://github.com/google/fonts/raw/97b86ff6f36da243cc5de16185f9e82eebec2970/ofl/anton/';

export type FontAsset = { file: string; family: string; url: string; sha256: string; size: number; license: string };

/** Fonts for burned-in subtitles: the macOS ffmpeg builds have no fontconfig, so libass gets fontsdir=fonts. */
export const VIDEO_FONTS: FontAsset[] = [
  { file: 'NotoSans-Bold.ttf', family: 'Noto Sans', url: NOTO + 'NotoSans-Bold.ttf', sha256: '1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913', size: 631484, license: 'OFL-1.1' },
  { file: 'NotoSans-Regular.ttf', family: 'Noto Sans', url: NOTO + 'NotoSans-Regular.ttf', sha256: '478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823', size: 621572, license: 'OFL-1.1' },
  { file: 'Anton-Regular.ttf', family: 'Anton', url: GFONTS + 'Anton-Regular.ttf', sha256: 'a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab', size: 170812, license: 'OFL-1.1' },
  { file: 'OFL.txt', family: '', url: GFONTS + 'OFL.txt', sha256: 'ee67e6ee22790b7929f1a3769ca2801d565c64b5a9096942c1adf5596de9c9e4', size: 4484, license: 'OFL-1.1' },
];

/** Default voice model installed with the module (60 MB); the user can switch later (phase 5 settings). */
export const DEFAULT_VOICE_MODEL = 'base-q5_1';

/** Total bytes downloaded by an install on this platform (tools + fonts + default voice model). */
export function installDownloadSize(p: VideoPlatform): number {
  const model = VOICE_MODELS.find((v) => v.id === DEFAULT_VOICE_MODEL)!;
  return toolsDownloadSize(p) + VIDEO_FONTS.reduce((n, f) => n + f.size, 0) + model.size;
}

/** True when an asset can be installed (its hash is known; 'pending-release' = waiting for a module release). */
export function assetReady(a: VideoAsset | undefined): boolean {
  return Boolean(a && a.status !== 'pending-release' && /^[0-9a-f]{64}$/.test(a.sha256) && a.size > 0);
}
