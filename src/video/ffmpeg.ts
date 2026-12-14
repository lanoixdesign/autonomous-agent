/**
 * ffmpeg recipes for the video module — PHASE 0 spike, pure functions (no process is started here).
 * Checked on macOS arm64, macOS Intel and Windows x64 runners by scripts/video-spike-run.ts
 * (.github/workflows/video-module.yml). Every command is an argument array: never a shell string.
 */

export type Seg = { start: number; end: number };
export type Preset = '16:9' | '9:16' | '1:1';

/** Common safety flags: no stdin, no network/playlist protocols (a hostile file cannot make ffmpeg read elsewhere). */
export const SAFE_INPUT = ['-hide_banner', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe'];

/** 16 kHz mono PCM WAV for whisper-cli. */
export function audioForWhisperArgs(input: string, out: string): string[] {
  return [...SAFE_INPUT, '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out];
}

export function silenceDetectArgs(input: string, noiseDb = -30, minSec = 0.6): string[] {
  return [...SAFE_INPUT.filter((a) => a !== '-y'), '-i', input, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minSec}`, '-f', 'null', '-'];
}

/** Parse silencedetect lines from ffmpeg's stderr. An unterminated silence runs to "durationSec" when given. */
export function parseSilences(stderr: string, durationSec?: number): Seg[] {
  const out: Seg[] = [];
  let open: number | null = null;
  for (const line of String(stderr).split(/\r?\n/)) {
    const s = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (s) open = Math.max(0, Number(s[1]));
    const e = /silence_end:\s*([\d.]+)/.exec(line);
    if (e && open !== null) {
      out.push({ start: open, end: Number(e[1]) });
      open = null;
    }
  }
  if (open !== null && durationSec) out.push({ start: open, end: durationSec });
  return out;
}

export const PRESET_SIZE: Record<Preset, [number, number]> = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080] };

function fmt(n: number): string {
  return (Math.round(n * 1000) / 1000).toFixed(3);
}

/** Validate keep-segments: sorted, non-overlapping, inside [0, duration], each at least 0.1 s. */
export function checkSegments(segs: Seg[], duration: number): string | null {
  if (!segs.length) return 'no segment to keep';
  let last = -1;
  for (const s of segs) {
    if (!(Number.isFinite(s.start) && Number.isFinite(s.end))) return 'segment time is not a number';
    if (s.start < 0 || s.end > duration + 0.05) return 'segment outside the video';
    if (s.end - s.start < 0.1) return 'segment shorter than 0.1 s';
    if (s.start < last) return 'segments overlap or are not sorted';
    last = s.end;
  }
  return null;
}

/** ass: the file is a styled ASS script (src/video/ass.ts), burned as is; otherwise an .srt with a forced plain style. */
export type SubtitleOpt = { file: string; fontsDir?: string; fontName?: string; ass?: boolean };

/**
 * filter_complex script: cut + join (with 20 ms audio fades), then the output format, then optional burned subtitles.
 * Written to a file and passed with -filter_complex_script (no command-line length limit with many cuts).
 * Subtitle and font paths must be RELATIVE and simple (we run ffmpeg with cwd = project folder), which avoids the
 * "C\:" escaping trap of the subtitles filter on Windows.
 */
export function renderGraph(segs: Seg[], preset: Preset, subs?: SubtitleOpt, fade = 0.02): string {
  const lines: string[] = [];
  const pads: string[] = [];
  segs.forEach((s, i) => {
    const d = s.end - s.start;
    lines.push(`[0:v]trim=start=${fmt(s.start)}:end=${fmt(s.end)},setpts=PTS-STARTPTS[v${i}];`);
    lines.push(
      `[0:a]atrim=start=${fmt(s.start)}:end=${fmt(s.end)},asetpts=PTS-STARTPTS,afade=t=in:d=${fade},afade=t=out:st=${fmt(Math.max(0, d - fade))}:d=${fade}[a${i}];`
    );
    pads.push(`[v${i}][a${i}]`);
  });
  lines.push(`${pads.join('')}concat=n=${segs.length}:v=1:a=1[vc][ac];`);
  let chain = formatChain('[vc]', preset);
  if (subs?.ass) {
    chain += `,subtitles=${subs.file}${subs.fontsDir ? `:fontsdir=${subs.fontsDir}` : ''}`;
  } else if (subs) {
    const size = preset === '16:9' ? 16 : 14; // libass units at the default 384x288 script size, scaled to the frame
    const margin = preset === '9:16' ? 70 : 30;
    const style = `FontName=${subs.fontName || 'Noto Sans'},Bold=1,FontSize=${size},PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,Alignment=2,MarginV=${margin}`;
    const fonts = subs.fontsDir ? `:fontsdir=${subs.fontsDir}` : '';
    chain += `,subtitles=${subs.file}${fonts}:force_style='${style}'`;
  }
  lines.push(`${chain}[vout]`);
  return lines.join('\n') + '\n';
}

/** Output-format filter chain starting from a labelled video stream (no output label). */
export function formatChain(input: string, preset: Preset): string {
  const [W, H] = PRESET_SIZE[preset];
  if (preset === '16:9') return `${input}scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
  // Owner decision: blurred background, the whole picture stays visible (nobody is cut out).
  return (
    `${input}split[bgi][fgi];[bgi]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=20:5[bg];` +
    `[fgi]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1`
  );
}

/**
 * One still frame (JPEG) at source time "t", in the output format, with an optional ASS file timed from 0
 * (used for the subtitle style preview). Relative paths, cwd = project folder.
 */
export function frameArgs(input: string, t: number, preset: Preset, out: string, subs?: { file: string; fontsDir?: string }): string[] {
  let chain = formatChain('[0:v]', preset);
  if (subs) chain += `,subtitles=${subs.file}${subs.fontsDir ? `:fontsdir=${subs.fontsDir}` : ''}`;
  return [...SAFE_INPUT, '-ss', fmt(Math.max(0, t)), '-i', input, '-filter_complex', chain + '[v]', '-map', '[v]', '-frames:v', '1', '-q:v', '3', out];
}

/** ffprobe: JSON with format + streams. */
export function probeArgs(input: string): string[] {
  return ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-print_format', 'json', '-show_format', '-show_streams', input];
}

export type Probe = { duration: number; width: number; height: number; fps: number; has_audio: boolean; has_video: boolean; rotation: number };

export function parseProbe(json: any): Probe {
  const streams: any[] = Array.isArray(json?.streams) ? json.streams : [];
  const v = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = streams.find((s) => s.codec_type === 'audio');
  const rot = Number(v?.tags?.rotate || v?.side_data_list?.find((d: any) => d.rotation != null)?.rotation || 0);
  let w = Number(v?.width || 0), h = Number(v?.height || 0);
  if (Math.abs(rot) === 90 || Math.abs(rot) === 270) [w, h] = [h, w];
  const [n, d] = String(v?.avg_frame_rate || '0/1').split('/').map(Number);
  return {
    duration: Math.round(Number(json?.format?.duration || v?.duration || a?.duration || 0) * 1000) / 1000,
    width: w, height: h, fps: d ? Math.round((n / d) * 100) / 100 : 0, has_audio: Boolean(a), has_video: Boolean(v), rotation: rot,
  };
}

export function renderArgs(input: string, graphFile: string, out: string, quality: 'fast' | 'good' = 'good'): string[] {
  const [preset, crf] = quality === 'fast' ? ['ultrafast', '25'] : ['veryfast', '21'];
  return [
    ...SAFE_INPUT, '-i', input, '-filter_complex_script', graphFile, '-map', '[vout]', '-map', '[ac]',
    '-c:v', 'libx264', '-preset', preset, '-crf', crf, '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', out,
  ];
}

/** "-progress pipe:1" output → fraction done (0..1), or null. */
export function parseFfmpegProgress(chunk: string, totalSec: number): number | null {
  const all = [...String(chunk).matchAll(/out_time_us=(\d+)/g)];
  if (!all.length || !(totalSec > 0)) return null;
  return Math.min(1, Number(all[all.length - 1][1]) / 1e6 / totalSec);
}

/** Minimal SRT writer (times in seconds). */
export function toSrt(cues: Array<{ start: number; end: number; text: string }>): string {
  const ts = (t: number) => {
    const ms = Math.max(0, Math.round(t * 1000));
    const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
  };
  // Text comes from a transcription (untrusted): strip ASS override blocks so it cannot restyle or hide subtitles.
  const clean = (x: string) => String(x).replace(/\{[^}]*\}/g, '').replace(/\r/g, '').trim();
  return cues.map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${clean(c.text)}\n`).join('\n');
}
