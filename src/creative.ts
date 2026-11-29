import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import type { AppControl } from './userconfig.js';

const USER_AGENT_HEADER = 'aistudio-build';

function resolveGeminiKey(control?: AppControl | null): string | null {
  const envKey = (process.env.GEMINI_API_KEY || '').trim();
  if (envKey) return envKey;
  if (!control) return null;
  for (const p of control.cfg.providers) {
    if (p.provider === 'gemini' && p.enabled !== false) {
      const sec = control.secrets.get(p.id);
      if (sec) return sec;
    }
  }
  return null;
}

function resolveOpenAIKey(control?: AppControl | null): { key: string; baseUrl: string } | null {
  const envKey = (process.env.OPENAI_API_KEY || '').trim();
  if (envKey) return { key: envKey, baseUrl: 'https://api.openai.com/v1' };
  if (!control) return null;
  for (const p of control.cfg.providers) {
    if (p.provider === 'openai' && p.enabled !== false) {
      const sec = control.secrets.get(p.id);
      if (sec) return { key: sec, baseUrl: (p.base_url || 'https://api.openai.com/v1').replace(/\/+$/, '') };
    }
  }
  return null;
}

function makeGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': USER_AGENT_HEADER,
      },
    },
  });
}

function guessImageMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

function guessAudioMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.webm') return 'audio/webm';
  if (ext === '.ogg') return 'audio/ogg';
  if (ext === '.m4a' || ext === '.mp4') return 'audio/mp4';
  if (ext === '.flac') return 'audio/flac';
  return 'audio/mp3';
}

export async function generateOrEditImage(opts: {
  prompt: string;
  outputPath: string;
  aspectRatio?: string;
  quality?: 'standard' | 'high';
  inputImagePath?: string;
  control?: AppControl | null;
}): Promise<{ bytes: number; mimeType: string; model: string; caption?: string }> {
  const geminiKey = resolveGeminiKey(opts.control);
  const openAi = resolveOpenAIKey(opts.control);
  if (!geminiKey && !openAi) {
    throw new Error('Aucune clé Gemini ou OpenAI configurée pour la génération d’image.');
  }

  fs.mkdirSync(path.dirname(opts.outputPath), { recursive: true });
  const allowedRatios = new Set(['1:1', '3:4', '4:3', '9:16', '16:9', '1:4', '1:8', '4:1', '8:1']);
  const aspectRatio = opts.aspectRatio && allowedRatios.has(opts.aspectRatio) ? opts.aspectRatio : '1:1';

  if (geminiKey) {
    const ai = makeGeminiClient(geminiKey);
    const model = opts.quality === 'high' ? 'gemini-nano-banana-2.1' : 'gemini-3.1-flash-lite-image';
    const parts: any[] = [];
    if (opts.inputImagePath) {
      const imgData = fs.readFileSync(opts.inputImagePath).toString('base64');
      parts.push({
        inlineData: {
          data: imgData,
          mimeType: guessImageMime(opts.inputImagePath),
        },
      });
    }
    parts.push({ text: opts.prompt });

    try {
      const response = await ai.models.generateContent({
        model,
        contents: { parts },
        config: {
          imageConfig: {
            aspectRatio,
            ...(model === 'gemini-nano-banana-2.1' ? { imageSize: '1K' } : {}),
          },
        },
      });

      let imgBuf: Buffer | null = null;
      let mimeType = 'image/png';
      let caption = '';
      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data && !imgBuf) {
          mimeType = part.inlineData.mimeType || 'image/png';
          imgBuf = Buffer.from(part.inlineData.data, 'base64');
        } else if (part.text) {
          caption += (caption ? '\n' : '') + part.text;
        }
      }
      if (!imgBuf) throw new Error('Le modèle n’a renvoyé aucune donnée image.');
      fs.writeFileSync(opts.outputPath, imgBuf);
      return { bytes: imgBuf.length, mimeType, model, caption: caption || undefined };
    } catch (e: any) {
      if (!openAi || opts.inputImagePath) {
        const msg = String(e?.message || e);
        if (/403|PERMISSION_DENIED|billing|paid|429|RESOURCE_EXHAUSTED/i.test(msg)) {
          throw new Error(
            `Échec génération d'image (${model}) : vérifie dans Paramètres qu'une clé Gemini avec facturation activée est sélectionnée. Détail : ${msg}`
          );
        }
        throw e;
      }
    }
  }

  if (openAi) {
    const size = aspectRatio === '16:9' ? '1792x1024' : aspectRatio === '9:16' ? '1024x1792' : '1024x1024';
    const r = await fetch(`${openAi.baseUrl}/images/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${openAi.key}`,
      },
      body: JSON.stringify({
        model: 'dall-e-3',
        prompt: opts.prompt,
        n: 1,
        size,
        response_format: 'b64_json',
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!r.ok) throw new Error(`OpenAI images HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const body = (await r.json()) as any;
    const b64 = body?.data?.[0]?.b64_json;
    if (!b64) throw new Error('Réponse image vide');
    const buf = Buffer.from(b64, 'base64');
    fs.writeFileSync(opts.outputPath, buf);
    return { bytes: buf.length, mimeType: 'image/png', model: 'dall-e-3' };
  }

  throw new Error('Aucun fournisseur image disponible.');
}

export async function synthesizeSpeechWav(opts: {
  text: string;
  outputPath: string;
  voice?: string;
  style?: string;
  multiSpeaker?: Array<{ speaker: string; voice?: string; text: string; style?: string }>;
  control?: AppControl | null;
}): Promise<{ bytes: number; model: string }> {
  const geminiKey = resolveGeminiKey(opts.control);
  if (!geminiKey) {
    throw new Error('Clé Gemini requise pour la synthèse vocale (Paramètres > Fournisseurs).');
  }
  const ai = makeGeminiClient(geminiKey);
  fs.mkdirSync(path.dirname(opts.outputPath), { recursive: true });
  const validVoices = new Set(['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr']);
  const mainVoice = opts.voice && validVoices.has(opts.voice) ? opts.voice : 'Kore';

  let model = 'gemini-3.8-flash-lite-tts';
  let contents: any;
  let speechConfig: any;

  if (Array.isArray(opts.multiSpeaker) && opts.multiSpeaker.length === 2) {
    model = 'gemini-3.8-flash-tts';
    contents = [
      {
        role: 'user',
        parts: opts.multiSpeaker.map((s) => ({
          text: `${s.speaker}: ${s.text}`,
          speechMetadata: {
            speaker: s.speaker,
            ...(s.style ? { style: s.style } : {}),
          },
        })),
      },
    ];
    speechConfig = {
      multiSpeakerVoiceConfig: {
        speakerVoiceConfigs: opts.multiSpeaker.map((s, idx) => ({
          speaker: s.speaker,
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: s.voice && validVoices.has(s.voice) ? s.voice : idx === 0 ? 'Puck' : 'Kore',
            },
          },
        })),
      },
    };
  } else {
    contents = [
      {
        role: 'user',
        parts: [
          {
            text: opts.text,
            ...(opts.style ? { speechMetadata: { style: opts.style } } : {}),
          },
        ],
      },
    ];
    speechConfig = {
      voiceConfig: {
        prebuiltVoiceConfig: { voiceName: mainVoice },
      },
    };
  }

  const response = await ai.models.generateContent({
    model,
    contents,
    config: {
      responseModalities: ['AUDIO'],
      speechConfig,
    } as any,
  });

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) throw new Error('Le modèle TTS n’a renvoyé aucun flux audio.');
  const wavBuf = Buffer.from(base64Audio, 'base64');
  fs.writeFileSync(opts.outputPath, wavBuf);
  return { bytes: wavBuf.length, model };
}

export async function transcribeAudioFile(opts: {
  audioPath: string;
  prompt?: string;
  control?: AppControl | null;
}): Promise<{ text: string; model: string }> {
  const geminiKey = resolveGeminiKey(opts.control);
  if (!geminiKey) {
    throw new Error('Clé Gemini requise pour la transcription audio (Paramètres > Fournisseurs).');
  }
  const ai = makeGeminiClient(geminiKey);
  const data = fs.readFileSync(opts.audioPath).toString('base64');
  const mimeType = guessAudioMime(opts.audioPath);
  const response = await ai.models.generateContent({
    model: 'gemini-3.5-transcribe',
    contents: {
      parts: [
        { inlineData: { mimeType, data } },
        { text: opts.prompt || 'Transcribe this audio accurately in its original language.' },
      ],
    },
  });
  return { text: (response.text || '').trim(), model: 'gemini-3.5-transcribe' };
}

export function sanitizeSvgContent(svg: string): string {
  return String(svg || '')
    .trim()
    .replace(/<(script|foreignObject|iframe|object|embed|meta|handler)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|foreignObject|iframe|object|embed|meta|handler)\b[^>]*\/?>/gi, '')
    .replace(/<(animate|animateMotion|animateTransform|set)\b[^>]*\battributeName\s*=\s*(?:"[^"]*(?:href|on[a-z]+)[^"]*"|'[^']*(?:href|on[a-z]+)[^']*')[^>]*\/?>(?:<\/\1>)?/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi, '')
    .replace(/\s(?:src|action|formaction)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi, '')
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css) =>
      `<style>${String(css).replace(/@import\b/gi, '/* blocked */').replace(/expression\s*\(/gi, 'blocked(').replace(/javascript\s*:/gi, 'blocked:')}</style>`
    );
}

export function createSvgGraphic(outputPath: string, svg: string): { bytes: number } {
  const clean = sanitizeSvgContent(svg);
  if (!/<svg[\s>]/i.test(clean) || !/<\/svg>/i.test(clean)) {
    throw new Error('Contenu SVG invalide : doit contenir une balise <svg>...</svg>.');
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, clean, 'utf-8');
  return { bytes: Buffer.byteLength(clean, 'utf-8') };
}
