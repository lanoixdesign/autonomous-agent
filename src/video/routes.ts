/**
 * HTTP routes of the video module (phase 1). Every write is CSRF-protected (the agent never has the token):
 *   GET  /app/video?task=            module state (+ whether the install card is offered in this conversation)
 *   POST /app/video/install          start the install (only from the card's button)
 *   POST /app/video/cancel|uninstall|dismiss
 *   POST /video/upload?name=&task=&agent=   raw-bytes streaming upload (4 GB max) → new project
 *   GET  /video/projects?task=       projects of a conversation (for the chat card)
 *   GET  /video/projects/:id
 *   POST /video/projects/:id/style   style buttons on the card (+ preview)
 *   POST /video/projects/:id/validate {sha}   the user's "Valider": writes the validation, starts the render
 *   POST /video/projects/:id/claim {task}   bind a video dropped before the conversation existed
 *   POST /video/projects/:id/cancel
 *   GET  /video/projects/:id/file?path=   preview, exports (Range supported by sendFile)
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { VIDEO_MAX_BYTES, videoUploadHandler } from './upload.js';
import type { VideoProject, VideoService } from './service.js';

export type VideoRouteDeps = { service: VideoService; checkCsrf: (req: Request) => boolean; maxBytes?: number };

export function projectView(s: VideoService, p: VideoProject) {
  const words = s.words(p);
  const plan = p.plan
    ? { ...p.plan, kept_seconds: Math.round(p.plan.segments.reduce((n, x) => n + x.end - x.start, 0) * 100) / 100, sha: s.planSha(p), validated: s.isValidated(p) }
    : null;
  // Short transcript excerpt for the card (the full text stays on disk).
  const excerpt = words.slice(0, 60).map((w) => w.w).join(' ');
  return {
    id: p.id, name: p.name, task_id: p.task_id, created_at: p.created_at, bytes: p.bytes, probe: p.probe || null,
    transcript: p.transcript ? { ...p.transcript, excerpt, more: words.length > 60 } : null,
    plan, style: p.style, preview: p.preview || null, outputs: p.outputs, job: p.job || null, busy: s.busy(p),
  };
}

export function registerVideoRoutes(app: Express, deps: VideoRouteDeps): void {
  const s = deps.service;
  const guard = (req: Request, res: Response): boolean => {
    if (deps.checkCsrf(req)) return true;
    res.status(403).json({ error: 'missing or invalid CSRF token (reload the page)', csrf: true, code: 'csrf' });
    return false;
  };
  const task = (req: Request) => (typeof req.query.task === 'string' && req.query.task ? req.query.task : typeof req.body?.task === 'string' ? req.body.task : null);

  app.get('/app/video', (req, res) => {
    res.json({ ...s.module.status(), offered: s.module.offered(task(req)) });
  });
  app.post('/app/video/install', (req, res) => {
    if (!guard(req, res)) return;
    res.json(s.module.install());
  });
  app.post('/app/video/cancel', (req, res) => {
    if (!guard(req, res)) return;
    res.json(s.module.cancel());
  });
  app.post('/app/video/uninstall', (req, res) => {
    if (!guard(req, res)) return;
    res.json(s.module.uninstall());
  });
  app.post('/app/video/dismiss', (req, res) => {
    if (!guard(req, res)) return;
    s.module.dismiss(task(req));
    res.json({ ok: true });
  });

  // Streaming upload: the handler checks CSRF before reading the body; the module must be installed.
  const upload = videoUploadHandler({ root: () => s.projectsRoot(), checkCsrf: deps.checkCsrf, maxBytes: deps.maxBytes ?? VIDEO_MAX_BYTES });
  app.post('/video/upload', (req, res) => {
    if (!s.module.ready()) {
      if (deps.checkCsrf(req)) res.status(409).json({ error: 'the video module is not installed', code: 'module_missing' });
      else res.status(403).json({ error: 'csrf', code: 'csrf' });
      req.resume();
      return;
    }
    const json = res.json.bind(res);
    // Intercept the handler's success answer to create the project (probe) before replying.
    (res as any).json = (body: any) => {
      if (res.statusCode !== 201 || !body?.project) return json(body);
      const name = String(req.query.name || 'video').slice(0, 120);
      const source = path.basename(String(body.path || ''));
      s.createProject({ id: body.project, name, source, bytes: body.bytes, sha256: body.sha256, task_id: task(req), agent_id: typeof req.query.agent === 'string' ? req.query.agent : null })
        .then((p) => json({ ...body, view: projectView(s, p) }))
        .catch((e) => json({ ...body, error: String(e?.message || e) }));
      return res;
    };
    upload(req, res);
  });

  app.get('/video/projects', (req, res) => {
    const t = task(req);
    res.json({ projects: (t ? s.list(t) : []).map((p) => projectView(s, p)) });
  });
  const load = (req: Request, res: Response): VideoProject | null => {
    let p: VideoProject | null = null;
    try {
      p = s.get(String(req.params.id));
    } catch {
      p = null;
    }
    if (!p) res.status(404).json({ error: 'unknown project' });
    return p;
  };
  app.get('/video/projects/:id', (req, res) => {
    const p = load(req, res);
    if (p) res.json(projectView(s, p));
  });
  app.post('/video/projects/:id/style', async (req, res) => {
    if (!guard(req, res)) return;
    const p = load(req, res);
    if (!p) return;
    const { project: q, errors } = s.setStyle(p, req.body || {});
    if (!s.busy(q)) await s.preview(q.id).catch(() => null);
    res.json({ errors, view: projectView(s, s.require(q.id)) });
  });
  app.post('/video/projects/:id/validate', (req, res) => {
    if (!guard(req, res)) return;
    const p = load(req, res);
    if (!p) return;
    if (!s.validate(p, String(req.body?.sha || ''))) {
      res.status(409).json({ error: 'the plan changed since you saw it: look at it again', code: 'plan_changed', view: projectView(s, p) });
      return;
    }
    if (s.busy(p)) {
      res.status(409).json({ error: 'busy', code: 'busy', view: projectView(s, p) });
      return;
    }
    s.render(p.id).catch(() => null);
    res.status(202).json({ view: projectView(s, s.require(p.id)) });
  });
  // A video dropped before the conversation existed: the chat binds it to the new conversation.
  app.post('/video/projects/:id/claim', (req, res) => {
    if (!guard(req, res)) return;
    const p = load(req, res);
    if (!p) return;
    const t = typeof req.body?.task === 'string' ? req.body.task : '';
    if (p.task_id && p.task_id !== t) {
      res.status(409).json({ error: 'already in another conversation' });
      return;
    }
    res.json({ view: projectView(s, s.claim(p, t || null, typeof req.body?.agent === 'string' ? req.body.agent : null)) });
  });
  app.post('/video/projects/:id/cancel', (req, res) => {
    if (!guard(req, res)) return;
    const p = load(req, res);
    if (p) res.json({ cancelled: s.cancel(p) });
  });
  app.get('/video/projects/:id/file', (req, res) => {
    const p = load(req, res);
    if (!p) return;
    const rel = String(req.query.path || '');
    // Only generated files: the preview and the exports listed in the project.
    const allowed = new Set([p.preview?.file, ...p.outputs.flatMap((o) => [o.file, o.srt])].filter(Boolean) as string[]);
    if (!allowed.has(rel)) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    const f = path.join(s.dir(p.id), rel);
    if (!fs.existsSync(f)) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    if (req.query.download) res.setHeader('Content-Disposition', 'attachment; filename="' + path.basename(f).replace(/"/g, '') + '"');
    res.sendFile(f);
  });
}
