/** Palette, eye expressions, and contrast helpers for agent icons. */

export const AGENT_PALETTE = [
  '#4A6696', // slate blue — default for the main agent
  '#3D7A6A', // teal
  '#5A8F62', // sage
  '#B86A4A', // clay
  '#6B5B8A', // plum
  '#A45B6B', // rose
  '#A07838', // ochre
  '#5C6570', // steel
] as const;

export const AGENT_EYES = ['neutral', 'happy', 'focused', 'curious', 'sleepy'] as const;
export type AgentEyes = (typeof AGENT_EYES)[number];

export const DEFAULT_MAIN_COLOR = AGENT_PALETTE[0];
export const DEFAULT_EYES: AgentEyes = 'neutral';

/** Chat bubble backgrounds (`--panel`) in each theme, used to tint reply text. */
export const PANEL_BG = { light: '#FFFFFF', dark: '#25282D' } as const;
export const MIN_BODY_CONTRAST = 4.5;

const EYE_SET = new Set<string>(AGENT_EYES);

export function isAgentEyes(value: string): value is AgentEyes {
  return EYE_SET.has(value);
}

/** Normalize a CSS hex color to uppercase #RRGGBB, or undefined if invalid. */
export function normalizeColor(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  let s = String(raw).trim();
  if (!s) return undefined;
  if (s[0] !== '#') s = `#${s}`;
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const r = s[1], g = s[2], b = s[3];
    s = `#${r}${r}${g}${g}${b}${b}`;
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) return undefined;
  return s.toUpperCase();
}

export function normalizeEyes(raw: unknown): AgentEyes | undefined {
  if (raw == null) return undefined;
  const eyes = String(raw).trim().toLowerCase();
  return isAgentEyes(eyes) ? eyes : undefined;
}

export function defaultColorFor(id: string, main?: boolean): string {
  if (main || id === 'main') return DEFAULT_MAIN_COLOR;
  let h = 2166136261;
  const key = String(id || '');
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const others = AGENT_PALETTE.filter((c) => c !== DEFAULT_MAIN_COLOR);
  const pool = others.length ? others : [...AGENT_PALETTE];
  return pool[(h >>> 0) % pool.length];
}

export function defaultAppearance(rec: { id?: string; main?: boolean }): { color: string; eyes: AgentEyes } {
  return { color: defaultColorFor(rec.id || '', rec.main), eyes: DEFAULT_EYES };
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const c = normalizeColor(hex);
  if (!c) return null;
  return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
}

export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const lin = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

export function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return [h, s, l];
}

function hueToRgb(p: number, q: number, t: number): number {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToHex(h: number, s: number, l: number): string {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const r = Math.round(hueToRgb(p, q, h + 1 / 3) * 255);
  const g = Math.round(hueToRgb(p, q, h) * 255);
  const b = Math.round(hueToRgb(p, q, h - 1 / 3) * 255);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/**
 * Same hue as `color`, with lightness shifted so the text meets WCAG AA (4.5:1)
 * against `bg`. Returns null only if no lightness on that hue can meet the bar
 * (in practice always a color against the chat panel backgrounds).
 */
export function readableTextColor(color: string, bg: string, min = MIN_BODY_CONTRAST): string | null {
  const fg = normalizeColor(color);
  const background = normalizeColor(bg);
  if (!fg || !background) return null;
  if (contrastRatio(fg, background) >= min) return fg;
  const rgb = hexToRgb(fg);
  if (!rgb) return null;
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  let best: { hex: string; dist: number; contrast: number } | null = null;
  for (let i = 0; i <= 100; i++) {
    const cand = hslToHex(h, s, i / 100);
    const c = contrastRatio(cand, background);
    if (c < min) continue;
    const dist = Math.abs(i / 100 - l);
    if (!best || dist < best.dist || (dist === best.dist && c > best.contrast)) {
      best = { hex: cand, dist, contrast: c };
    }
  }
  return best?.hex ?? null;
}

/** Inner face and ink colors so eyes stay visible on light or dark icon fills. */
export function iconFaceColors(color: string): { face: string; ink: string } {
  const hex = normalizeColor(color) || DEFAULT_MAIN_COLOR;
  if (relativeLuminance(hex) > 0.62) return { face: '#2A3038', ink: '#F3F5FA' };
  return { face: '#F3F5FA', ink: '#2A3038' };
}

export function appearanceText(color: string): { light: string | null; dark: string | null } {
  return {
    light: readableTextColor(color, PANEL_BG.light),
    dark: readableTextColor(color, PANEL_BG.dark),
  };
}
