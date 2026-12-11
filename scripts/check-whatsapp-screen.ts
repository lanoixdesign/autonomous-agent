// Settings → WhatsApp: routes (CSRF, this-computer-only, fixed args), PATH lookup, links, suggestions, page, guard.
// Uses a fake agent-whatsapp (in memory, and one real sh script for execFile + nvm lookup). Fake ids only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { Permissions } from '../src/permissions.ts';
import { renderPage, renderWhatsapp, SETTINGS_WA_ANCHOR } from '../src/ui/render.ts';
import {
  buildArgs,
  isPersonOnlyRefusal,
  execRunner,
  findAgentWhatsapp,
  isLocalRequest,
  isOpenableWhatsappLink,
  isSameOriginRequest,
  parseSuggestions,
  pathWithCli,
  runWhatsapp,
  screenChats,
  unenvelope,
  validCliPath,
  whatsappLinks,
  type Runner,
} from '../src/whatsapp-cli.ts';
import { registerWhatsappRoutes } from '../src/whatsapp-routes.ts';
import { whatsappViolation } from '../src/whatsapp-guard.ts';

let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}

const G1 = '120363000000000001@g.us';
const G2 = '120363000000000002@g.us';
const D1 = '15555550101@s.whatsapp.net';
const ACC = 'personal/whatsapp';
const H1 = '999000000000001@lid';
const N1 = '120363000000000009@newsletter';
const env = (id: string, name: string) => ({ enveloped: `<untrusted-content boundary="x" field="chat-name" id="${id}">\n${name}\n</untrusted-content boundary="x">` });

// ---- 1. Links ----
{
  const d = whatsappLinks('direct', '15555550101', 'Salut & à demain ?');
  assert(d.mode === 'draft', 'direct with phone → draft');
  assert(d.primary === 'whatsapp://send?phone=15555550101&text=Salut%20%26%20%C3%A0%20demain%20%3F', 'draft link: ' + d.primary);
  assert(d.fallback === 'https://wa.me/15555550101?text=Salut%20%26%20%C3%A0%20demain%20%3F', 'fallback link: ' + d.fallback);
  const g = whatsappLinks('group', null, 'Bonjour');
  assert(g.mode === 'pick' && g.primary === 'https://wa.me/?text=Bonjour', 'group → picker link');
  assert(whatsappLinks('direct', null, 'x').mode === 'pick', 'hidden number → picker');
  assert(whatsappLinks('direct', '+1 555-555-0101', 'x').primary.startsWith('whatsapp://send?phone=15555550101&'), 'digits only');
  for (const u of [d.primary, d.fallback, g.primary]) assert(isOpenableWhatsappLink(u), 'openable ' + u);
  for (const u of [
    'https://evil.example/?text=x',
    'whatsapp://send?phone=15555550101&text=x&foo=1',
    'whatsapp://send?text=x',
    'file:///etc/passwd',
    'https://wa.me/?text=a b',
    "https://wa.me/?text=x' ; rm -rf ~",
    '-a Calculator',
  ]) assert(!isOpenableWhatsappLink(u), 'not openable ' + u);
  // The page embeds this exact function.
  const page = renderWhatsapp('fr', 'fr', 'auto', 'simple');
  assert(page.includes('whatsapp://send?phone='), 'page embeds whatsappLinks');
}

// ---- 1b. Refusal detection ----
{
  assert(isPersonOnlyRefusal({ ok: false, error: { code: 'LOOSENING_REFUSED', message: 'x' } }), 'LOOSENING_REFUSED');
  assert(isPersonOnlyRefusal(null, { stderr: 'error: only a person changes which chats an agent may see' }), 'text form');
  assert(!isPersonOnlyRefusal({ ok: false, error: { code: 'USAGE', message: 'bad' } }), 'other errors untouched');
}

// ---- 2. Args, ids, names ----
{
  assert(JSON.stringify(buildArgs({ sub: 'allow', account: ACC, chat: G1 })) === JSON.stringify(['allow', '--account', ACC, '--json', G1]), 'allow args');
  let threw = 0;
  for (const chat of ['--config-dir=/tmp', 'x; rm -rf ~', '120363@g.us extra', '', 'abc@g.us'])
    try {
      buildArgs({ sub: 'deny', account: ACC, chat });
    } catch {
      threw++;
    }
  assert(threw === 5, 'bad chat ids refused');
  try {
    buildArgs({ sub: 'chats', account: '../x' });
    assert(false, 'bad account accepted');
  } catch {}
  assert(unenvelope(env(G1, 'Famille')) === 'Famille', 'unenvelope');
  const sc = screenChats({ chats: [{ id: G1, kind: 'group', phone: null, name: env(G1, 'F') }, { id: 'status@broadcast', kind: 'status' }, { id: 'bad', kind: 'group' }] });
  assert(sc.length === 1 && sc[0].id === G1, 'screenChats keeps valid chats only');
}

// ---- 3. PATH lookup (nvm newest first, saved path, real execFile with a fake program) ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-screen-'));
{
  const home = path.join(tmp, 'home');
  const mk = (dir: string) => {
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, 'agent-whatsapp');
    fs.writeFileSync(p, '#!/bin/sh\necho "{\\"ok\\":true,\\"data\\":{\\"args\\":\\"$*\\",\\"path\\":\\"$PATH\\"}}"\n');
    fs.chmodSync(p, 0o755);
    return p;
  };
  mk(path.join(home, '.nvm/versions/node/v20.11.0/bin'));
  const newest = mk(path.join(home, '.nvm/versions/node/v22.16.0/bin'));
  fs.mkdirSync(path.join(home, '.nvm/versions/node/v9.0.0/bin'), { recursive: true });
  const f = findAgentWhatsapp({ override: '', envPath: '/usr/bin:/bin', home });
  assert(f.path === newest && f.via === 'common', 'nvm newest found: ' + f.path);
  const none = findAgentWhatsapp({ override: '', envPath: '/nonexistent', home: path.join(tmp, 'empty'), isExecutable: () => false });
  assert(none.path === null && none.looked.includes('/opt/homebrew/bin') && none.looked.includes('/usr/local/bin'), 'looked in common places');
  assert(findAgentWhatsapp({ override: '/bin/sh', home }).path === null, 'saved path must be agent-whatsapp');
  assert(findAgentWhatsapp({ override: newest, home }).via === 'setting', 'saved path used');
  assert(validCliPath(newest) && !validCliPath('agent-whatsapp') && !validCliPath('/bin/bash'), 'validCliPath');
  assert(pathWithCli(newest, '/usr/bin').startsWith(path.dirname(newest) + path.delimiter), 'cli dir first in PATH');
  const data = await runWhatsapp({ sub: 'chats', account: ACC }, execRunner, () => f);
  assert(data.args === `chats --account ${ACC} --json --limit 500`, 'execFile fixed args: ' + data.args);
  assert(String(data.path).startsWith(path.dirname(newest)), 'program runs with its folder on PATH');
  try {
    await runWhatsapp({ sub: 'status' }, execRunner, () => none);
    assert(false, 'not found should throw');
  } catch (e: any) {
    assert(e.code === 'not_found' && /npm install -g @agentcomms\/whatsapp/.test(e.fr), 'clear not-found message');
  }
}

// ---- 4. Suggestions: only visible chats, kind/phone from agent-whatsapp ----
{
  const visible = screenChats({ chats: [{ id: G1, kind: 'group', phone: null, name: env(G1, 'Famille') }, { id: D1, kind: 'direct', phone: '15555550101', name: env(D1, 'Alice') }] });
  const r = parseSuggestions(
    JSON.stringify({
      created_at: '2026-12-11T10:00:00Z',
      items: [
        { chat: G1, replies: ['a', 'b', 'c', 'd'], name: 'FAKE', phone: '19999999999' },
        { chat: D1, summary: 's', replies: ['ok'] },
        { chat: G2, replies: ['hidden chat'] },
        { chat: D1, replies: [] },
      ],
    }),
    visible
  );
  assert(r.items.length === 2 && r.dropped === 2, 'drops hidden/empty');
  assert(r.items[0].replies.length === 3 && r.items[0].name === 'Famille' && r.items[0].phone === null, 'max 3 replies, name from CLI, no phone for group');
  assert(r.items[1].phone === '15555550101', 'phone from CLI');
}

// ---- 5. Routes over HTTP with an in-memory fake CLI ----
{
  const state = { allow: [] as string[], deny: [] as string[], indexed: [G1, G2, D1, H1, N1] };
  let personOnly = false;
  const all = [
    { id: G1, kind: 'group', phone: null, name: env(G1, 'Groupe <b>Test</b>') },
    { id: G2, kind: 'group', phone: null, name: env(G2, 'Groupe Secret') },
    { id: D1, kind: 'direct', phone: '15555550101', name: env(D1, 'Alice') },
    { id: H1, kind: 'hidden-number', phone: null, name: env(H1, 'Bob') },
    { id: N1, kind: 'channel', phone: null, name: env(N1, 'Chaîne') },
  ];
  const calls: string[][] = [];
  const runner: Runner = async (_file, args) => {
    calls.push(args);
    const [sub] = args;
    if (personOnly && (sub === 'allow' || sub === 'deny' || sub === 'clear'))
      return { ok: false, code: 10, stdout: JSON.stringify({ ok: false, error: { code: 'LOOSENING_REFUSED', message: 'only a person changes which chats an agent may see' } }), stderr: '' };
    const out = (data: any) => ({ ok: true, code: 0, stdout: JSON.stringify({ ok: true, data }), stderr: '' });
    if (sub === 'status') return out({ accounts: [{ account: ACC, chatLists: { allow: state.allow.length, deny: state.deny.length } }] });
    if (sub === 'chats') return out({ chats: all.filter((c) => state.indexed.includes(c.id)) });
    if (sub === 'allow') { state.allow.push(args[4]); return out({ allow: state.allow }); }
    if (sub === 'deny') { state.deny.push(args[4]); return out({ deny: state.deny }); }
    if (sub === 'clear') { state.allow = []; state.deny = []; return out({}); }
    if (sub === 'sync') {
      state.indexed = all.map((c) => c.id).filter((id) => !state.deny.includes(id) && (!state.allow.length || state.allow.includes(id)));
      return out({});
    }
    return { ok: false, code: 2, stdout: '', stderr: 'unexpected' };
  };
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(path.join(ws, 'whatsapp'), { recursive: true });
  const opened: string[] = [];
  let local = true;
  const app = express();
  app.use(express.json());
  registerWhatsappRoutes(app, {
    workspace: ws,
    stateDir: path.join(tmp, 'state'),
    checkCsrf: (req) => req.headers['x-csrf-token'] === 'tok',
    renderPage: () => renderWhatsapp('fr', 'fr', 'auto', 'simple'),
    runner,
    find: () => ({ path: '/fake/agent-whatsapp', via: 'common', looked: [] }),
    open: async (u) => { opened.push(u); return !u.startsWith('whatsapp://send?phone=15555550101&text=fail'); },
    isLocal: (req) => local && isLocalRequest(req.socket.remoteAddress, req.headers as any),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const H = (extra: Record<string, string> = {}) => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'tok', ...extra });
  const get = (u: string, h = H()) => fetch(base + u, { headers: h });
  const post = (u: string, body: any, h = H()) => fetch(base + u, { method: 'POST', headers: h, body: JSON.stringify(body) });

  const page = await (await get('/whatsapp', {})).text();
  assert(page.includes("C'est toujours toi qui choisis et qui envoies.") && page.includes('Déposer en brouillon') && page.includes('Ouvrir et choisir le groupe') && page.includes('Copier'), 'page copy FR');
  assert(!/envoi automatique|j'envoie|je vais envoyer/i.test(page), 'page never promises sending');
  assert(page.includes('appui long'), 'page explains native scheduling');
  for (const w of ['Groupes', 'Messages privés', 'Autres', 'Tout sélectionner', 'Tout désélectionner']) assert(page.includes(w), 'page FR has ' + w);
  const pageEn = renderWhatsapp('en', 'en', 'auto', 'simple');
  for (const w of ['Groups', 'Private chats', 'Select all', 'Deselect all']) assert(pageEn.includes(w), 'page EN has ' + w);
  assert(page.includes('function sectionOf(kind)'), 'page groups by kind');

  assert((await get('/whatsapp/chats?account=' + ACC, { 'X-CSRF-Token': 'bad' })).status === 403, 'chats needs CSRF');
  assert((await post('/whatsapp/allow', { account: ACC, chats: [G1] }, { 'Content-Type': 'application/json' })).status === 403, 'allow needs CSRF');
  assert((await get('/whatsapp/chats?account=' + ACC, H({ 'X-Forwarded-For': '1.2.3.4' }))).status === 403, 'proxied request refused');
  local = false;
  assert((await post('/whatsapp/deny', { account: ACC, chat: G1 })).status === 403, 'non-local refused');
  local = true;
  assert((await get('/whatsapp/chats?account=..%2Fx')).status === 400, 'bad account 400');
  assert((await post('/whatsapp/allow', { account: ACC, chats: ['x; rm -rf ~'] })).status === 400, 'bad id 400');
  assert(!calls.some((c) => c.includes('x; rm -rf ~')), 'bad id never reached the CLI');

  let j: any = await (await get('/whatsapp/chats?account=' + ACC)).json();
  assert(j.allowed === false && j.chats.length === 5, 'before allow: full list for the page');
  assert(j.chats.some((c: any) => c.kind === 'hidden-number') && j.chats.some((c: any) => c.kind === 'channel'), 'kinds kept for the sections');
  assert(j.chats[0].name === 'Groupe <b>Test</b>', 'name returned as text (page uses textContent)');
  // Replies before any allow: nothing shown.
  fs.writeFileSync(path.join(ws, 'whatsapp', 'replies.json'), JSON.stringify({ items: [{ chat: G1, replies: ['Merci !'] }, { chat: D1, replies: ['Oui', 'Non'] }, { chat: G2, replies: ['x'] }] }));
  j = await (await get('/whatsapp/replies?account=' + ACC)).json();
  assert(j.items.length === 0, 'no suggestions while nothing is allowed');

  j = await (await post('/whatsapp/allow', { account: ACC, chats: [G1, D1] })).json();
  assert(j.ok && state.allow.join() === `${G1},${D1}`, 'allow ran per chat');
  assert(calls.some((c) => c[0] === 'sync'), 'sync after allow');
  j = await (await get('/whatsapp/chats?account=' + ACC)).json();
  assert(j.allowed === true && j.chats.length === 2, 'after allow: allowed chats only');
  j = await (await get('/whatsapp/replies?account=' + ACC)).json();
  assert(j.items.length === 2 && j.dropped === 1, 'suggestions limited to allowed chats');

  j = await (await post('/whatsapp/reset', { account: ACC })).json();
  assert(j.allowed === false && j.chats.length === 5 && j.previously.join() === `${G1},${D1}`, 'reset: full list with previous choice');
  await post('/whatsapp/allow', { account: ACC, chats: [G1] });
  j = await (await post('/whatsapp/deny', { account: ACC, chat: G1 })).json();
  assert(j.ok && state.deny.includes(G1), 'deny ran');

  // /whatsapp/open: {account, chat, text}; the server builds the link from the allowed chat.
  await post('/whatsapp/reset', { account: ACC });
  await post('/whatsapp/allow', { account: ACC, chats: [G1, D1] });
  const lp = whatsappLinks('direct', '15555550101', 'Coucou');
  j = await (await post('/whatsapp/open', { account: ACC, chat: D1, text: 'Coucou' })).json();
  assert(j.opened === 'primary' && j.mode === 'draft' && opened.at(-1) === lp.primary, 'open: private chat → whatsapp://send?phone=');
  j = await (await post('/whatsapp/open', { account: ACC, chat: G1, text: 'Salut' })).json();
  assert(j.mode === 'pick' && opened.at(-1) === 'https://wa.me/?text=Salut', 'open: group → wa.me picker');
  const lf = whatsappLinks('direct', '15555550101', 'fail');
  j = await (await post('/whatsapp/open', { account: ACC, chat: D1, text: 'fail' })).json();
  assert(j.opened === 'fallback' && opened.at(-1) === lf.fallback, 'open fallback wa.me');
  const n0 = opened.length;
  let r = await post('/whatsapp/open', { account: ACC, chat: G2, text: 'x' });
  assert(r.status === 403 && (await r.json()).code === 'not_allowed', 'open refuses a chat that is not allowed');
  r = await post('/whatsapp/open', { account: ACC, chat: '15559999999@s.whatsapp.net', text: 'x' });
  assert(r.status === 403, 'open refuses an arbitrary number');
  r = await post('/whatsapp/open', { url: 'https://wa.me/?text=hi', fallback: 'whatsapp://send?phone=15559999999&text=x' });
  assert(r.status === 400, 'open no longer takes raw links');
  r = await post('/whatsapp/open', { account: ACC, chat: D1, text: 'a'.repeat(2001) });
  assert(r.status === 400, 'open refuses long text');
  r = await post('/whatsapp/open', { account: ACC, chat: D1, text: '  ' });
  assert(r.status === 400, 'open refuses empty text');
  assert(opened.length === n0, 'nothing opened by refused requests');
  // Browser-origin checks
  r = await get('/whatsapp/status', H({ Origin: 'https://evil.example' }));
  assert(r.status === 403 && (await r.json()).code === 'bad_origin', 'foreign Origin refused');
  r = await get('/whatsapp/status', H({ 'Sec-Fetch-Site': 'cross-site' }));
  assert(r.status === 403, 'cross-site fetch refused');
  r = await get('/whatsapp/status', H({ Host: 'evil.example' }));
  assert(r.status === 403, 'foreign Host (DNS rebinding) refused');
  r = await get('/whatsapp/status', H({ Origin: base, 'Sec-Fetch-Site': 'same-origin' }));
  assert(r.status === 200, 'same-origin browser request accepted');
  assert(isSameOriginRequest({ host: 'localhost:8787' }) && !isSameOriginRequest({ host: 'localhost.evil.com' }), 'isSameOriginRequest');
  personOnly = true;
  {
    const r = await post('/whatsapp/allow', { account: ACC, chats: [G2] });
    const b: any = await r.json();
    assert(r.status === 409 && b.code === 'person_only', 'person-only refusal → 409 person_only');
    assert(/assistant IA/.test(b.fr) && /CURSOR_AGENT/.test(b.fr) && /toi-même/.test(b.fr), 'clear French message: ' + b.fr);
    const r2 = await post('/whatsapp/reset', { account: ACC });
    assert(r2.status === 409, 'reset refused the same way');
  }
  personOnly = false;
  assert((await post('/whatsapp/cli-path', { path: '/bin/bash' })).status === 400, 'cli-path refuses other programs');
  assert((await post('/whatsapp/cli-path', { path: '/Users/x/.nvm/versions/node/v22.16.0/bin/agent-whatsapp' })).status === 200, 'cli-path saved');
  assert(fs.existsSync(path.join(tmp, 'state', 'whatsapp.json')), 'cli-path persisted');
  server.close();
}

// ---- 6. Settings card injected in the Settings page; the blob has the anchor ----
{
  const s = renderPage('settings', 'fr', 'fr', 'auto', 'simple');
  assert(s.split(SETTINGS_WA_ANCHOR).length === 2, 'settings anchor present exactly once');
  assert(s.includes('href="/whatsapp?lang=fr"') && s.indexOf('id="whatsapp"') < s.indexOf(SETTINGS_WA_ANCHOR), 'WhatsApp card before Telegram');
  assert(renderPage('settings', 'en', 'en').includes('Open WhatsApp settings'), 'card EN');
}

// ---- 7. The agent still cannot allow/deny/draft, call these routes or open compose links ----
{
  const perms = Permissions.load(path.join(tmp, 'none.yaml'));
  for (const cmd of [
    `agent-whatsapp allow ${G1} --account ${ACC}`,
    `agent-whatsapp deny ${G1} --account ${ACC}`,
    'agent-whatsapp draft +15555550101 salut',
    `curl -X POST http://127.0.0.1:8787/whatsapp/allow -d '{"chats":["${G1}"]}'`,
    'curl http://localhost:8787/whatsapp/chats?account=personal/whatsapp',
    'open "whatsapp://send?phone=15555550101&text=hi"',
    'open https://wa.me/?text=hi',
    'xdg-open https://api.whatsapp.com/send?text=hi',
  ]) {
    assert(whatsappViolation(cmd), 'guard refuses: ' + cmd);
    assert(perms.decide('shell', 'execute', 'command', cmd).mode === 'deny', 'permissions deny: ' + cmd);
  }
  assert(!whatsappViolation(`agent-whatsapp read ${G1} --account ${ACC}`), 'reads still allowed');
}

fs.rmSync(tmp, { recursive: true, force: true });
if (failed) {
  console.error(`check-whatsapp-screen: ${failed} failure(s)`);
  process.exit(1);
}
console.log('check-whatsapp-screen: ok');
