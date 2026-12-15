/**
 * Styled subtitles for the video module (phase 1): style presets → an ASS file burned in by libass,
 * plus the plain .srt export. Pure functions (no process, no file system).
 *
 * Presets (owner decision, plan §17.1): "classique" (default), "tiktok" (word-by-word highlight), "bandeau", "minimal".
 * Every value is validated (closed lists, bounds) because the agent writes them from what the user says.
 */
import type { Word } from './whisper.js';

export type Seg = { start: number; end: number };
export const STYLE_PRESETS = ['classique', 'tiktok', 'bandeau', 'minimal'] as const;
export type StylePreset = (typeof STYLE_PRESETS)[number];
export const STYLE_FONTS = ['Noto Sans', 'Anton'] as const;
export const STYLE_POSITIONS = ['bottom', 'middle', 'top'] as const;

export type SubStyle = {
  preset: StylePreset;
  font: (typeof STYLE_FONTS)[number];
  bold: boolean;
  /** Font size in pixels for a 1080-pixel short side (scaled to the output). */
  size: number;
  color: string; // #RRGGBB
  highlight: string; // #RRGGBB, word being spoken (tiktok)
  outline: number; // 0..8 px
  outline_color: string;
  shadow: number; // 0..6 px
  box: boolean;
  box_color: string;
  box_opacity: number; // 0..100 (%)
  position: (typeof STYLE_POSITIONS)[number];
  max_words: number; // 1..12 words per line
  uppercase: boolean;
};

const BASE: SubStyle = {
  preset: 'classique', font: 'Noto Sans', bold: true, size: 64, color: '#FFFFFF', highlight: '#FFD400', outline: 3,
  outline_color: '#000000', shadow: 1, box: false, box_color: '#000000', box_opacity: 60, position: 'bottom', max_words: 7, uppercase: false,
};

export const PRESET_STYLES: Record<StylePreset, SubStyle> = {
  classique: { ...BASE },
  tiktok: { ...BASE, preset: 'tiktok', font: 'Anton', bold: false, size: 96, outline: 5, shadow: 0, position: 'middle', max_words: 3, uppercase: true },
  bandeau: { ...BASE, preset: 'bandeau', size: 58, outline: 0, shadow: 0, box: true, box_opacity: 65, max_words: 8 },
  minimal: { ...BASE, preset: 'minimal', bold: false, size: 56, outline: 0, shadow: 2, max_words: 6 },
};

export const DEFAULT_STYLE: SubStyle = PRESET_STYLES.classique;

/** Colour names the agent may pass (French and English) → hex. */
const COLOR_NAMES: Record<string, string> = {
  blanc: '#FFFFFF', white: '#FFFFFF', noir: '#000000', black: '#000000', jaune: '#FFD400', yellow: '#FFD400',
  rouge: '#E53935', red: '#E53935', vert: '#43A047', green: '#43A047', bleu: '#1E88E5', blue: '#1E88E5',
  orange: '#FB8C00', rose: '#EC407A', pink: '#EC407A', violet: '#8E24AA', purple: '#8E24AA', gris: '#9E9E9E', grey: '#9E9E9E', gray: '#9E9E9E',
  cyan: '#00BCD4', turquoise: '#1DE9B6',
};

export function parseColor(v: unknown): string | null {
  const s = String(v ?? '').trim().toLowerCase();
  if (COLOR_NAMES[s]) return COLOR_NAMES[s];
  const m = /^#?([0-9a-f]{6})$/.exec(s);
  return m ? '#' + m[1].toUpperCase() : null;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Apply a change to a style. "preset" first resets to that preset; other fields then override.
 * size_change: "bigger"/"smaller" (±15 %). Unknown or invalid values are reported in "errors" and ignored.
 */
export function applyStyle(base: SubStyle, patch: Record<string, any>): { style: SubStyle; errors: string[] } {
  const errors: string[] = [];
  let s: SubStyle = { ...DEFAULT_STYLE, ...(base || {}) };
  if (patch.preset != null) {
    const p = String(patch.preset).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
    const alias: Record<string, StylePreset> = { classic: 'classique', tiktoksurligne: 'tiktok', tiktokhighlighted: 'tiktok', banner: 'bandeau', band: 'bandeau' };
    const preset = (STYLE_PRESETS as readonly string[]).includes(p) ? (p as StylePreset) : alias[p];
    if (preset) s = { ...PRESET_STYLES[preset] };
    else errors.push('preset');
  }
  if (patch.font != null) {
    const f = STYLE_FONTS.find((x) => x.toLowerCase() === String(patch.font).toLowerCase());
    if (f) s.font = f;
    else errors.push('font');
  }
  for (const k of ['bold', 'box', 'uppercase'] as const) if (patch[k] != null) s[k] = Boolean(patch[k]);
  const num = (k: 'size' | 'outline' | 'shadow' | 'box_opacity' | 'max_words', lo: number, hi: number) => {
    if (patch[k] == null) return;
    const n = Number(patch[k]);
    if (Number.isFinite(n)) s[k] = Math.round(clamp(n, lo, hi));
    else errors.push(k);
  };
  num('size', 24, 140);
  num('outline', 0, 8);
  num('shadow', 0, 6);
  num('box_opacity', 0, 100);
  num('max_words', 1, 12);
  if (patch.size_change != null) {
    const c = String(patch.size_change);
    if (c === 'bigger') s.size = Math.round(clamp(s.size * 1.15, 24, 140));
    else if (c === 'smaller') s.size = Math.round(clamp(s.size / 1.15, 24, 140));
    else errors.push('size_change');
  }
  for (const k of ['color', 'highlight', 'outline_color', 'box_color'] as const) {
    if (patch[k] == null) continue;
    const c = parseColor(patch[k]);
    if (c) s[k] = c;
    else errors.push(k);
  }
  if (patch.position != null) {
    const p = String(patch.position).toLowerCase();
    const alias: Record<string, SubStyle['position']> = { bas: 'bottom', milieu: 'middle', centre: 'middle', center: 'middle', haut: 'top' };
    const pos = (STYLE_POSITIONS as readonly string[]).includes(p) ? (p as SubStyle['position']) : alias[p];
    if (pos) s.position = pos;
    else errors.push('position');
  }
  return { style: s, errors };
}

/** Sanitise a style read from disk (unknown fields dropped, invalid values reset). */
export function normalizeStyle(v: any): SubStyle {
  if (!v || typeof v !== 'object') return { ...DEFAULT_STYLE };
  const { preset, ...rest } = v;
  const start = (STYLE_PRESETS as readonly string[]).includes(preset) ? PRESET_STYLES[preset as StylePreset] : DEFAULT_STYLE;
  return applyStyle(start, rest).style;
}

// ---------------------------------------------------------------- timeline

/** Map word times onto the edited timeline (keep-segments in order). Words outside every segment are dropped. */
export function retimeWords(words: Word[], segs: Seg[]): Word[] {
  const out: Word[] = [];
  let offset = 0;
  for (const seg of segs) {
    for (const w of words) {
      const mid = (w.s + w.e) / 2;
      if (mid < seg.start || mid >= seg.end) continue;
      const s = Math.max(seg.start, w.s), e = Math.min(seg.end, w.e);
      out.push({ ...w, i: out.length, s: round3(offset + s - seg.start), e: round3(offset + Math.max(s + 0.05, e) - seg.start) });
    }
    offset += seg.end - seg.start;
  }
  return out;
}

export type Caption = { start: number; end: number; words: Word[] };

/** Group words into one-line captions: at most max_words, cut after . ? ! or at a pause longer than 0.8 s. */
export function captionsFrom(words: Word[], maxWords: number): Caption[] {
  const caps: Caption[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (cur.length) caps.push({ start: cur[0].s, end: cur[cur.length - 1].e, words: cur });
    cur = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (cur.length && (cur.length >= maxWords || w.s - cur[cur.length - 1].e > 0.8)) flush();
    cur.push(w);
    if (/[.?!…]$/.test(w.w)) flush();
  }
  flush();
  // Keep each caption on screen a little (min 0.6 s) without overlapping the next one.
  for (let i = 0; i < caps.length; i++) {
    const next = caps[i + 1]?.start ?? Infinity;
    caps[i].end = round3(Math.min(Math.max(caps[i].end, caps[i].start + 0.6), next));
  }
  return caps;
}

/** Text from a transcription is untrusted: drop ASS control characters ({, }, \) so it cannot inject tags. */
export function cleanWord(w: string): string {
  return String(w).replace(/[{}\\]/g, '').replace(/[\r\n]+/g, ' ').trim();
}

function assTime(t: number): string {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100);
  return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + '.' + String(cs % 100).padStart(2, '0');
}

/** #RRGGBB + opacity (0..100 %) → ASS &HAABBGGRR (AA = transparency). */
export function assColor(hex: string, opacity = 100): string {
  const h = (parseColor(hex) || '#FFFFFF').slice(1);
  const a = Math.round(((100 - clamp(opacity, 0, 100)) / 100) * 255);
  const hx = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
  return '&H' + hx(a) + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2);
}

/** The ASS file for a style, captions already on the output timeline, and an output frame size. */
export function buildAss(style: SubStyle, caps: Caption[], width: number, height: number): string {
  const k = Math.min(width, height) / 1080;
  const size = Math.round(style.size * k);
  const align = style.position === 'top' ? 8 : style.position === 'middle' ? 5 : 2;
  const vertical = height > width;
  const marginV = style.position === 'middle' ? 0 : Math.round(height * (vertical ? 0.14 : 0.07));
  const marginH = Math.round(width * 0.06);
  const box = style.box;
  // BorderStyle 3 = opaque box (libass paints it with OutlineColour); Outline then acts as the box padding.
  const outlineColour = box ? assColor(style.box_color, style.box_opacity) : assColor(style.outline_color);
  const outline = box ? Math.max(6, Math.round(size * 0.22)) : Math.round(style.outline * k);
  const fontName = style.font;
  const header = [
    '[Script Info]',
    '; Generated by Autonomous Agent (video module)',
    'ScriptType: v4.00+',
    'PlayResX: ' + width,
    'PlayResY: ' + height,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,' + [fontName, size, assColor(style.color), assColor(style.highlight), outlineColour, assColor('#000000', 55), style.bold ? -1 : 0, 0, 0, 0, 100, 100, 0, 0, box ? 3 : 1, outline, Math.round(style.shadow * k), align, marginH, marginH, marginV, 1].join(','),
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const lines: string[] = [];
  const word = (w: Word) => {
    const c = cleanWord(w.w);
    return style.uppercase ? c.toLocaleUpperCase('fr-FR') : c;
  };
  for (const cap of caps) {
    const ws = cap.words.map(word).filter(Boolean);
    if (!ws.length) continue;
    if (style.preset === 'tiktok') {
      // One event per spoken word: the whole line stays, the current word takes the highlight colour.
      const hi = '{\\c' + assColor(style.highlight).replace('&H00', '&H') + '&}';
      const back = '{\\c' + assColor(style.color).replace('&H00', '&H') + '&}';
      cap.words.forEach((w, i) => {
        const start = i === 0 ? cap.start : w.s;
        const end = i === cap.words.length - 1 ? cap.end : cap.words[i + 1].s;
        if (end - start < 0.01) return;
        const text = cap.words.map((x, j) => (j === i ? hi + word(x) + back : word(x))).filter(Boolean).join(' ');
        lines.push('Dialogue: 0,' + assTime(start) + ',' + assTime(end) + ',Default,,0,0,0,,' + text);
      });
    } else {
      lines.push('Dialogue: 0,' + assTime(cap.start) + ',' + assTime(cap.end) + ',Default,,0,0,0,,' + ws.join(' '));
    }
  }
  return header.concat(lines).join('\n') + '\n';
}

/** Plain captions for .srt (no style). */
export function srtCues(caps: Caption[]): Array<{ start: number; end: number; text: string }> {
  return caps.map((c) => ({ start: c.start, end: c.end, text: c.words.map((w) => cleanWord(w.w)).join(' ') }));
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
