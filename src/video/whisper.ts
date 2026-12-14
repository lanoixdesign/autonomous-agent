/**
 * whisper.cpp (whisper-cli) helpers — PHASE 0 spike, not wired into the app.
 *
 * Verified with whisper.cpp 1.9.6 (release b5907), see docs/video-module.md:
 *   - input: WAV/FLAC/MP3/OGG only → we always give it 16 kHz mono PCM WAV made by ffmpeg;
 *   - the default language is "en": always pass -l (fr, en or auto);
 *   - -ojf (--output-json-full) writes per-token offsets (ms) and probabilities; tokens starting with a space open a
 *     new word, "[_...]" tokens are special and dropped;
 *   - -pp prints "whisper_print_progress_callback: progress = NN%" on stderr.
 */

export type Word = { i: number; w: string; s: number; e: number; p: number };

/** Arguments for one transcription. Paths should be relative to the cwd (the project folder). */
export function whisperArgs(o: { model: string; wav: string; outBase: string; lang: 'fr' | 'en' | 'auto'; threads: number; prompt?: string }): string[] {
  const a = ['-m', o.model, '-f', o.wav, '-l', o.lang, '-t', String(Math.max(1, Math.floor(o.threads))), '-ojf', '-of', o.outBase, '-pp', '-np'];
  if (o.prompt) a.push('--prompt', o.prompt.slice(0, 200));
  return a;
}

/** Prompt that makes Whisper keep hesitations it would otherwise drop (to be confirmed on real French speech). */
export const FILLER_PROMPT: Record<'fr' | 'en', string> = {
  fr: 'Euh, alors, hum, ben, du coup, voilà.',
  en: 'Um, uh, so, like, you know.',
};

export function parseProgress(line: string): number | null {
  const m = /progress\s*=\s*(\d{1,3})%/.exec(line);
  return m ? Math.min(100, Number(m[1])) : null;
}

/** Turn whisper-cli -ojf JSON into words with times in seconds. Throws on an unexpected shape. */
export function wordsFromFullJson(json: any, offsetSec = 0): { language: string; words: Word[] } {
  if (!json || !Array.isArray(json.transcription)) throw new Error('not a whisper-cli JSON output');
  const words: Word[] = [];
  let cur: { w: string; s: number; e: number; ps: number[] } | null = null;
  const flush = () => {
    if (cur && cur.w.trim()) {
      const p = cur.ps.reduce((x, y) => x + y, 0) / Math.max(1, cur.ps.length);
      words.push({ i: words.length, w: cur.w.trim(), s: round3(cur.s + offsetSec), e: round3(cur.e + offsetSec), p: round3(p) });
    }
    cur = null;
  };
  for (const seg of json.transcription) {
    for (const t of seg?.tokens || []) {
      const text = String(t?.text ?? '');
      if (!text || /^\[_[A-Z]+_?.*\]$/.test(text) || /^\[_/.test(text)) continue;
      const s = Number(t?.offsets?.from) / 1000;
      const e = Number(t?.offsets?.to) / 1000;
      if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
      const p = Number(t?.p);
      const startsWord = /^\s/.test(text);
      if (!cur || startsWord) {
        flush();
        cur = { w: text, s, e, ps: [] };
      } else {
        cur.w += text;
        cur.e = Math.max(cur.e, e);
      }
      if (Number.isFinite(p)) cur!.ps.push(p);
    }
    flush();
  }
  return { language: String(json?.result?.language || ''), words };
}

/**
 * Threads: half the logical CPUs, 2..8 (same rule as the llama.cpp engine). Measured in the spike: on a busy 8-CPU
 * machine, -t 7 took 36 s for 11 s of audio and -t 4 took 1.7 s (oversubscription is catastrophic).
 */
export function defaultWhisperThreads(cpus: number): number {
  return Math.max(2, Math.min(8, Math.floor((cpus || 4) / 2)));
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
