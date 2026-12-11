/**
 * Settings → WhatsApp routes. UI-only: each one needs the page's CSRF token AND a request from this computer
 * (loopback, no proxy/tunnel headers). They run agent-whatsapp with execFile and fixed arguments, as an action of the
 * person clicking in the page. The agent has no tool for them, its browser and web_fetch refuse localhost, and
 * whatsapp-guard.ts refuses shell commands that name these routes. The agent's own hard denies are unchanged.
 *
 * The full chat list (before anything is allowed) is only returned to this page; it is never given to the agent.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import {
  ACCOUNT_RE,
  CHAT_ID_RE,
  REPLIES_FILE,
  execRunner,
  findAgentWhatsapp,
  getWhatsappCliOverride,
  isLocalRequest,
  isOpenableWhatsappLink,
  isSameOriginRequest,
  whatsappLinks,
  loadWhatsappSettings,
  notFoundMessage,
  openerFor,
  parseSuggestions,
  runWhatsapp,
  saveWhatsappSettings,
  screenChats,
  setWhatsappCliOverride,
  statusAccounts,
  validCliPath,
  type FoundCli,
  type Runner,
} from './whatsapp-cli.js';

export interface WhatsappRouteDeps {
  workspace: string;
  stateDir: string;
  checkCsrf: (req: Request) => boolean;
  renderPage: (req: Request) => string;
  runner?: Runner;
  find?: () => FoundCli;
  /** Opens a link with the default handler. Returns false when it failed. */
  open?: (url: string) => Promise<boolean>;
  isLocal?: (req: Request) => boolean;
}

const MSG = {
  origin: { fr: "Requête refusée : elle ne vient pas de la page WhatsApp de l'application.", en: 'Request refused: it does not come from the app\'s WhatsApp page.' },
  csrf: { fr: 'Jeton de sécurité manquant ou invalide : recharge la page.', en: 'Missing or invalid security token: reload the page.' },
  local: {
    fr: "Ces réglages WhatsApp ne marchent que sur l'ordinateur où tourne l'application.",
    en: 'These WhatsApp settings only work on the computer running the app.',
  },
  account: { fr: 'Compte invalide (attendu : personal/whatsapp).', en: 'Invalid account (expected: personal/whatsapp).' },
  chat: { fr: 'Identifiant de discussion invalide.', en: 'Invalid chat id.' },
  text: { fr: 'Texte vide ou trop long (2000 caractères au plus).', en: 'Empty or too long text (2000 characters at most).' },
  notAllowed: { fr: "Cette discussion n'est pas autorisée : coche-la et clique sur « Autoriser » d'abord.", en: 'This chat is not allowed: tick it and click "Allow" first.' },
  link: { fr: 'Lien WhatsApp refusé.', en: 'WhatsApp link refused.' },
  open: {
    fr: "Je n'ai pas pu ouvrir WhatsApp. Utilise « Copier » puis colle le texte dans WhatsApp.",
    en: 'Could not open WhatsApp. Use "Copy" and paste the text in WhatsApp.',
  },
  path: { fr: 'Le chemin doit être absolu et finir par /agent-whatsapp.', en: 'The path must be absolute and end with /agent-whatsapp.' },
};

function fail(res: Response, status: number, m: { fr: string; en: string }, code: string): void {
  res.status(status).json({ error: m.en, fr: m.fr, en: m.en, code });
}

function cliFail(res: Response, e: any): void {
  if (e?.code === 'not_found') {
    res.status(424).json({ error: e.en, fr: e.fr, en: e.en, code: 'not_found' });
    return;
  }
  if (e?.code === 'person_only') {
    const m = {
      fr:
        "agent-whatsapp refuse : « seul un humain change les discussions qu'un agent peut voir ». " +
        "Le serveur a été lancé depuis le terminal d'un assistant IA (il voit des variables comme CURSOR_AGENT). " +
        "Quitte-le, puis lance l'application toi-même, depuis le Finder ou ton propre Terminal, et réessaie.",
      en:
        'agent-whatsapp refused: "only a person changes which chats an agent may see". ' +
        "The server was started from an AI assistant's shell (it sees variables such as CURSOR_AGENT). " +
        'Quit it, then start the app yourself, from the Finder or your own Terminal, and try again.',
    };
    res.status(409).json({ error: m.en, fr: m.fr, en: m.en, code: 'person_only' });
    return;
  }
  const msg = String(e?.message || 'agent-whatsapp failed');
  res.status(502).json({ error: msg, fr: `agent-whatsapp a répondu : ${msg}`, en: `agent-whatsapp said: ${msg}`, code: 'cli_error' });
}

export function defaultOpen(url: string): Promise<boolean> {
  const opener = openerFor();
  if (!opener) return Promise.resolve(false);
  return execRunner(opener, [url], { PATH: process.env.PATH || '/usr/bin:/bin' }, 15_000).then((r) => r.ok);
}

export function registerWhatsappRoutes(app: Express, deps: WhatsappRouteDeps): void {
  const runner = deps.runner ?? execRunner;
  const find = deps.find ?? (() => findAgentWhatsapp());
  const open = deps.open ?? defaultOpen;
  const isLocal = deps.isLocal ?? ((req: Request) => isLocalRequest(req.socket?.remoteAddress, req.headers as any));
  setWhatsappCliOverride(loadWhatsappSettings(deps.stateDir).cli_path);

  const run = (c: Parameters<typeof runWhatsapp>[0]) => runWhatsapp(c, runner, find);

  // Page: same rule as the other pages (it holds no data; data comes from the guarded routes below).
  app.get('/whatsapp', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(deps.renderPage(req));
  });

  const guard = (req: Request, res: Response, next: () => void) => {
    if (!isLocal(req)) return fail(res, 403, MSG.local, 'local_only');
    if (!isSameOriginRequest(req.headers as any)) return fail(res, 403, MSG.origin, 'bad_origin');
    if (!deps.checkCsrf(req)) return fail(res, 403, MSG.csrf, 'csrf');
    next();
  };

  const account = (req: Request, res: Response): string | null => {
    const a = String((req.method === 'GET' ? req.query.account : req.body?.account) ?? '');
    if (!ACCOUNT_RE.test(a)) {
      fail(res, 400, MSG.account, 'bad_account');
      return null;
    }
    return a;
  };

  const visibleChats = async (acct: string) => {
    const st = statusAccounts(await run({ sub: 'status' })).find((a) => a.account === acct);
    const allowed = !!st && st.allow > 0;
    const chats = screenChats(await run({ sub: 'chats', account: acct }));
    return { allowed, chats };
  };

  app.get('/whatsapp/status', guard, async (_req, res) => {
    const found = find();
    const base = { cli: { path: found.path, via: found.via }, cli_setting: getWhatsappCliOverride() };
    if (!found.path) {
      const m = notFoundMessage(found);
      res.json({ ...base, accounts: [], message: m.en, fr: m.fr, en: m.en });
      return;
    }
    try {
      res.json({ ...base, accounts: statusAccounts(await run({ sub: 'status' })) });
    } catch (e) {
      cliFail(res, e);
    }
  });

  app.post('/whatsapp/cli-path', guard, (req, res) => {
    const p = String(req.body?.path ?? '').trim();
    if (p && !validCliPath(p)) return fail(res, 400, MSG.path, 'bad_path');
    saveWhatsappSettings(deps.stateDir, { cli_path: p });
    setWhatsappCliOverride(p);
    res.json({ ok: true, cli_setting: p });
  });

  // Chat list for the checkboxes. Before anything is allowed this is every chat: it stays in this page.
  app.get('/whatsapp/chats', guard, async (req, res) => {
    const acct = account(req, res);
    if (!acct) return;
    try {
      const v = await visibleChats(acct);
      res.json({ account: acct, allowed: v.allowed, chats: v.chats });
    } catch (e) {
      cliFail(res, e);
    }
  });

  app.post('/whatsapp/allow', guard, async (req, res) => {
    const acct = account(req, res);
    if (!acct) return;
    const ids: string[] = Array.isArray(req.body?.chats) ? req.body.chats.map(String) : [String(req.body?.chat ?? '')];
    if (!ids.length || ids.length > 200 || ids.some((id) => !CHAT_ID_RE.test(id))) return fail(res, 400, MSG.chat, 'bad_chat');
    try {
      for (const chat of ids) await run({ sub: 'allow', account: acct, chat });
      await run({ sub: 'sync', account: acct });
      res.json({ ok: true, allowed: ids.length });
    } catch (e) {
      cliFail(res, e);
    }
  });

  app.post('/whatsapp/deny', guard, async (req, res) => {
    const acct = account(req, res);
    if (!acct) return;
    const chat = String(req.body?.chat ?? '');
    if (!CHAT_ID_RE.test(chat)) return fail(res, 400, MSG.chat, 'bad_chat');
    try {
      await run({ sub: 'deny', account: acct, chat });
      await run({ sub: 'sync', account: acct });
      res.json({ ok: true });
    } catch (e) {
      cliFail(res, e);
    }
  });

  // "Choose other chats": empty both lists, re-read WhatsApp, return every chat with the previous choice ticked.
  // Until the person clicks Allow again the agent's allow-list check refuses every read (0 allowed).
  app.post('/whatsapp/reset', guard, async (req, res) => {
    const acct = account(req, res);
    if (!acct) return;
    try {
      const before = await visibleChats(acct);
      const previously = before.allowed ? before.chats.map((c) => c.id) : [];
      await run({ sub: 'clear', account: acct });
      await run({ sub: 'sync', account: acct });
      const chats = screenChats(await run({ sub: 'chats', account: acct }));
      res.json({ account: acct, allowed: false, chats, previously });
    } catch (e) {
      cliFail(res, e);
    }
  });

  // Suggestions written by the agent (write_file → whatsapp/replies.json), joined with the chats visible now.
  app.get('/whatsapp/replies', guard, async (req, res) => {
    const acct = account(req, res);
    if (!acct) return;
    const file = path.join(deps.workspace, REPLIES_FILE);
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      res.json({ items: [], created_at: null });
      return;
    }
    try {
      const v = await visibleChats(acct);
      if (!v.allowed) {
        res.json({ items: [], created_at: null, note: 'no allowed chat' });
        return;
      }
      res.json(parseSuggestions(raw, v.chats));
    } catch (e: any) {
      if (e?.code) return cliFail(res, e);
      res.status(400).json({ error: String(e?.message || e), code: 'bad_file' });
    }
  });

  // Opens WhatsApp with a reply in the compose box. The page sends {account, chat, text}: the server checks that the
  // chat is allowed and visible right now, takes its kind and phone number from agent-whatsapp, and builds the link.
  app.post('/whatsapp/open', guard, async (req, res) => {
    const acct = account(req, res);
    if (!acct) return;
    const chat = String(req.body?.chat ?? '');
    const text = typeof req.body?.text === 'string' ? req.body.text : '';
    if (!CHAT_ID_RE.test(chat)) return fail(res, 400, MSG.chat, 'bad_chat');
    if (!text.trim() || text.length > 2000) return fail(res, 400, MSG.text, 'bad_text');
    let target;
    try {
      const v = await visibleChats(acct);
      target = v.allowed ? v.chats.find((c) => c.id === chat) : undefined;
    } catch (e) {
      return cliFail(res, e);
    }
    if (!target) return fail(res, 403, MSG.notAllowed, 'not_allowed');
    const l = whatsappLinks(target.kind, target.kind === 'direct' ? target.phone : null, text);
    if (!isOpenableWhatsappLink(l.primary) || !isOpenableWhatsappLink(l.fallback)) return fail(res, 400, MSG.link, 'bad_link');
    if (await open(l.primary)) return void res.json({ ok: true, opened: 'primary', mode: l.mode });
    if (l.fallback !== l.primary && (await open(l.fallback))) return void res.json({ ok: true, opened: 'fallback', mode: l.mode });
    fail(res, 502, MSG.open, 'open_failed');
  });
}
