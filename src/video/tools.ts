/**
 * Agent tools of the video module (phase 1).
 *
 * - video_addon is ALWAYS listed (src/tools.ts defaultTools). It never downloads: when the module is missing it makes
 *   the chat show the install card, and the user clicks.
 * - The other tools are added to an agent only while the module is installed (harness: syncVideoTools), and only for
 *   agents allowed to use video_addon.
 * - No publishing tool. No tool can validate a plan: rendering needs the user's click on "Valider" (CSRF route).
 */
import type { ToolContext, ToolDef } from '../types.js';
import { STYLE_FONTS, STYLE_POSITIONS, STYLE_PRESETS, captionsFrom } from './ass.js';
import { videoRuntime } from './runtime.js';
import { VideoService, type VideoProject } from './service.js';

export const VIDEO_TOOL_NAMES = ['video_projects', 'video_transcribe', 'video_transcript', 'video_plan', 'video_subtitle_style', 'video_render', 'video_status'];

function svc(): VideoService {
  const s = videoRuntime();
  if (!s) throw new Error('the video module is not available in this app');
  return s;
}

const mmss = (t: number) => {
  const s = Math.max(0, Math.round(t));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

function summary(s: VideoService, p: VideoProject): string {
  const parts = [p.id + ' ("' + p.name + '")'];
  if (p.probe) parts.push(mmss(p.probe.duration) + ', ' + p.probe.width + 'x' + p.probe.height + (p.probe.has_audio ? '' : ', NO SOUND'));
  parts.push(p.transcript ? 'transcribed (' + p.transcript.words + ' words, ' + p.transcript.language + ')' : 'not transcribed');
  if (p.plan) parts.push('plan v' + p.plan.version + ' ' + mmss(p.plan.segments.reduce((n, x) => n + x.end - x.start, 0)) + (s.isValidated(p) ? ' VALIDATED by the user' : ' waiting for the user to click Valider'));
  parts.push('subtitles: ' + p.style.preset);
  if (p.job && p.job.state === 'running') parts.push('job ' + p.job.kind + ' ' + p.job.percent + '%');
  if (p.outputs.length) parts.push('last export: Montage/' + p.id + '/' + p.outputs[p.outputs.length - 1].file);
  return '- ' + parts.join(' · ');
}

function project(ctx: ToolContext, id: unknown): VideoProject {
  const s = svc();
  let p: VideoProject | null = id ? s.get(String(id)) : null;
  if (!p && !id) p = s.list(ctx.taskId || null)[0] || null;
  if (!p) throw new Error('unknown video project "' + String(id || '') + '": call video_projects');
  if (p.task_id && ctx.taskId && p.task_id !== ctx.taskId) throw new Error('this video project belongs to another conversation');
  return s.claim(p, ctx.taskId);
}

const projectParam = { type: 'string', description: 'video project id (from video_projects); default: the latest of this conversation' };

export const videoAddonTool: ToolDef = {
  name: 'video_addon',
  description:
    'Optional video editing module (cut a video from its transcript, subtitles, 16:9 export). Call it when the user wants to edit a video or has dropped one. It NEVER downloads anything: if the module is missing, the chat shows an install card and the user decides. Returns the module state and the video projects of this conversation.',
  category: 'read',
  parameters: { type: 'object', properties: {}, required: [] },
  execute: (ctx) => {
    const s = videoRuntime();
    if (!s) return 'The video module is not available in this app.';
    const st = s.module.status();
    if (st.state !== 'ready') {
      if (st.state === 'unsupported') {
        return st.reason === 'pending_release'
          ? 'The video module is not available yet for this computer (its macOS build is not published). Tell the user simply, without technical details.'
          : 'The video module cannot run on this computer (' + st.reason + '; macOS 13.3+ or Windows 10+ 64-bit needed). Tell the user simply.';
      }
      s.module.offer(ctx.taskId);
      const mb = Math.round(st.download_bytes / 1048576);
      return st.state === 'installing'
        ? 'The video module is being installed (' + Math.round((st.received / Math.max(1, st.total)) * 100) + '%). Tell the user to wait a moment; the card shows the progress.'
        : 'The video module is not installed. An install card (about ' + mb + ' MB, stays on this computer) is now shown in the chat. Tell the user in one or two short sentences that they can click "Installer" on that card if they want video editing; nothing is downloaded before they click. Do not try to install it yourself.';
    }
    const list = s.list(ctx.taskId || null);
    return (
      'Video module ready (model ' + st.model + '). Tools: video_transcribe, video_transcript, video_plan, video_subtitle_style, video_render, video_status.\n' +
      'Workflow: transcribe → read the transcript → propose a plan with video_plan (the user then clicks Valider on the card) → the render starts after their click. Never claim a render happened before video_status shows it.\n' +
      (list.length ? 'Projects of this conversation:\n' + list.map((p) => summary(s, p)).join('\n') : 'No video in this conversation yet: ask the user to drop a video file in the chat.')
    );
  },
};

export function videoTools(): ToolDef[] {
  return [
    {
      name: 'video_projects',
      description: 'List the video projects (dropped videos) of this conversation with their state.',
      category: 'read',
      parameters: { type: 'object', properties: {}, required: [] },
      execute: (ctx) => {
        const s = svc();
        const list = s.list(ctx.taskId || null);
        const loose = s.list(null).slice(0, 3);
        return (list.length ? list : loose).map((p) => summary(s, p)).join('\n') || 'No video yet: ask the user to drop a video file in the chat.';
      },
    },
    {
      name: 'video_transcribe',
      description: 'Transcribe the speech of a video locally (whisper.cpp, nothing leaves the computer). Runs in the background; waits up to about a minute, then call video_status.',
      category: 'read',
      parameters: {
        type: 'object',
        properties: { project: projectParam, language: { type: 'string', enum: ['fr', 'en', 'auto'], description: 'spoken language (use the conversation language when unsure)' } },
        required: ['language'],
      },
      execute: async (ctx, a) => {
        const s = svc();
        const p = project(ctx, a.project);
        if (s.busy(p)) return 'A job is already running on this project (' + (p.job?.kind || '') + ' ' + (p.job?.percent || 0) + '%). Call video_status later.';
        const lang = ['fr', 'en', 'auto'].includes(a.language) ? a.language : 'auto';
        const job = await VideoService.within(s.transcribe(p.id, lang), 75000);
        if (!job) return 'Transcription is running in the background (the card shows the progress). Tell the user, then call video_status in a moment.';
        if (job.state !== 'done') return 'Transcription failed: ' + job.message;
        return 'Transcribed: ' + job.message + '. Next: read it with video_transcript, then call video_plan with the parts to keep: remove the long pauses, hesitations (euh, hum, um…) and false starts, keep whole sentences, cut inside the pauses.';
      },
    },
    {
      name: 'video_transcript',
      description: 'Read the transcript as timed sentences "[start–end] text" plus detected silences "[pause start–end]" (seconds on the original video; Whisper word ends may run into pauses, so cut on the pauses). Use from_s/to_s for long videos.',
      category: 'read',
      parameters: { type: 'object', properties: { project: projectParam, from_s: { type: 'number' }, to_s: { type: 'number' } }, required: [] },
      execute: (ctx, a) => {
        const s = svc();
        const p = project(ctx, a.project);
        const words = s.words(p);
        if (!words.length) return p.transcript ? 'The transcript is empty (no speech found).' : 'Not transcribed yet: call video_transcribe.';
        const from = Number(a.from_s) || 0, to = Number(a.to_s) || Infinity;
        const items = captionsFrom(words.filter((w) => w.s >= from && w.e <= to), 16).map((c) => ({ t: c.start, text: '[' + c.start.toFixed(2) + '–' + c.end.toFixed(2) + '] ' + c.words.map((w) => w.w).join(' ') }));
        for (const x of s.silences(p)) if (x.start >= from && x.end <= to) items.push({ t: x.start, text: '[pause ' + x.start.toFixed(2) + '–' + x.end.toFixed(2) + ']' });
        const lines = items.sort((x, y) => x.t - y.t).map((x) => x.text);
        let out = 'Video ' + p.id + ': ' + (p.probe ? p.probe.duration.toFixed(2) + ' s' : '') + ', language ' + (p.transcript?.language || '?') + '\n' + lines.join('\n');
        if (out.length > ctx.maxOutput) out = out.slice(0, ctx.maxOutput - 80) + '\n… (cut: call again with from_s=' + lines.length + ')';
        return out;
      },
    },
    {
      name: 'video_plan',
      description:
        'Propose the edit as the list of parts to KEEP (seconds on the original video, in order, no overlap). Usually drop the pauses longer than ~0.8 s, hesitations and repeated takes, cutting inside the pauses. The plan card with a "Valider" button is shown to the user; any change needs a new validation. Then explain the plan in 2-4 short sentences (what is removed, new length) and remind them to click Valider.',
      category: 'read',
      parameters: {
        type: 'object',
        properties: {
          project: projectParam,
          title: { type: 'string', description: 'short title of the edit' },
          drop_pauses: { type: 'boolean', description: 'also remove the detected pauses longer than 0.8 s inside the kept parts (default true)' },
          keep: {
            type: 'array',
            items: { type: 'object', properties: { start: { type: 'number' }, end: { type: 'number' }, label: { type: 'string', description: 'what this part is, in a few words' } }, required: ['start', 'end'] },
          },
        },
        required: ['keep'],
      },
      execute: (ctx, a) => {
        const s = svc();
        const p = project(ctx, a.project);
        if (!Array.isArray(a.keep)) throw new Error('keep must be a list of {start, end}');
        const { project: q, error, dropped } = s.setPlan(p, String(a.title || ''), a.keep, { dropPauses: a.drop_pauses !== false });
        if (error) throw new Error('invalid plan: ' + error + ' (duration ' + (p.probe?.duration || 0) + ' s)');
        const kept = q.plan!.segments.reduce((n, x) => n + x.end - x.start, 0);
        return (
          'Plan v' + q.plan!.version + ' saved: ' + q.plan!.segments.length + ' part(s), ' + mmss(q.probe?.duration || 0) + ' → ' + mmss(kept) + (dropped ? ' (' + dropped + ' s of pauses removed)' : '') +
          '. The card now shows the plan and the "Valider" button: the render starts only after the user clicks it. Subtitle style: ' + q.style.preset + ' (they can change it). ' +
          'What this module can do now: cut, burned subtitles (4 styles), 16:9 MP4 + .srt. Not yet: music, titles, other formats — do not offer them.'
        );
      },
    },
    {
      name: 'video_subtitle_style',
      description:
        'Change the burned-in subtitle style from what the user says ("plus gros", "en jaune", "plus haut", "style TikTok"…) and show a still preview in the chat. Presets: classique (default), tiktok (word-by-word highlight), bandeau (text on a band), minimal. The style is remembered.',
      category: 'read',
      parameters: {
        type: 'object',
        properties: {
          project: projectParam,
          preset: { type: 'string', enum: [...STYLE_PRESETS] },
          font: { type: 'string', enum: [...STYLE_FONTS] },
          size: { type: 'number', description: 'pixels for a 1080p frame (24–140)' },
          size_change: { type: 'string', enum: ['bigger', 'smaller'] },
          color: { type: 'string', description: 'text colour: name (jaune, blanc…) or #RRGGBB' },
          highlight: { type: 'string', description: 'colour of the spoken word (tiktok)' },
          outline: { type: 'number', description: '0–8 (0 = no outline)' },
          outline_color: { type: 'string' },
          shadow: { type: 'number', description: '0–6' },
          box: { type: 'boolean', description: 'background band behind the text' },
          box_color: { type: 'string' },
          box_opacity: { type: 'number', description: '0–100' },
          position: { type: 'string', enum: [...STYLE_POSITIONS] },
          max_words: { type: 'number', description: 'words per line (1–12)' },
          uppercase: { type: 'boolean' },
          bold: { type: 'boolean' },
        },
        required: [],
      },
      execute: async (ctx, a) => {
        const s = svc();
        const p = project(ctx, a.project);
        const { project: _ignored, ...patch } = a;
        const { project: q, errors } = s.setStyle(p, patch);
        let prev = '';
        if (!s.busy(q)) {
          const job = await VideoService.within(s.preview(q.id), 30000);
          prev = job?.state === 'done' ? ' A still preview is shown on the card.' : job ? ' (preview failed: ' + job.message + ')' : '';
        }
        return 'Subtitle style now: ' + JSON.stringify(q.style) + (errors.length ? ' — ignored invalid: ' + errors.join(', ') : '') + '.' + prev + (q.plan ? ' The user must click Valider again before the render.' : '');
      },
    },
    {
      name: 'video_render',
      description: 'Render the validated plan again (16:9 MP4 with burned subtitles + .srt). Refused unless the user clicked "Valider" for this exact plan and style. Never publishes anything.',
      category: 'write',
      parameters: { type: 'object', properties: { project: projectParam }, required: [] },
      execute: async (ctx, a) => {
        const s = svc();
        const p = project(ctx, a.project);
        if (s.busy(p)) return 'A job is already running on this project; call video_status later.';
        const job = await VideoService.within(s.render(p.id), 60000);
        if (!job) return 'Render running in the background (the card shows the progress). Call video_status later.';
        return job.state === 'done' ? 'Exported: Montage/' + p.id + '/' + job.message : 'Render failed: ' + job.message;
      },
    },
    {
      name: 'video_status',
      description: 'State of a video project: running job and progress, transcript, plan, validation, exports.',
      category: 'read',
      parameters: { type: 'object', properties: { project: projectParam }, required: [] },
      execute: (ctx, a) => {
        const s = svc();
        const p = project(ctx, a.project);
        const j = p.job;
        return summary(s, p) + (j ? '\nlast job: ' + j.kind + ' ' + j.state + ' ' + j.percent + '% ' + (j.message || '') : '');
      },
    },
  ];
}

/** Add or remove the video tools on an agent's tool map (called before each run). */
export function syncVideoTools(tools: Map<string, ToolDef>, allowed: string[] | null | undefined): void {
  const s = videoRuntime();
  const on = Boolean(s && s.module.ready() && (allowed == null || allowed.includes('video_addon')));
  if (on) {
    for (const t of videoTools()) if (!tools.has(t.name)) tools.set(t.name, t);
  } else {
    for (const n of VIDEO_TOOL_NAMES) tools.delete(n);
  }
}
