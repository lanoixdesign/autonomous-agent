/**
 * WhatsApp screen helpers (Settings → WhatsApp). Used ONLY by the UI routes in server.ts, which the person clicks.
 * The agent never reaches these functions: it has no tool for them, and whatsapp-guard.ts refuses shell commands
 * that would call the routes or open WhatsApp links.
 *
 * - findAgentWhatsapp(): finds the `agent-whatsapp` program even when the desktop app starts with a short PATH
 *   (nvm, Homebrew, /usr/local/bin), or uses the path saved in the screen.
 * - runWhatsapp(): runs the CLI with execFile and fixed arguments (no shell), with a validated account and chat id.
 * - whatsappLinks(): builds the links a person opens to put a reply in WhatsApp. WhatsApp sends nothing by itself.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scrubbedEnv } from './redact.js';

export const ACCOUNT_RE = /^[A-Za-z0-9._-]{1,64}\/whatsapp$/;
/** Chat ids as printed by `agent-whatsapp chats`: <digits>@g.us, <digits>@s.whatsapp.net, <digits>@lid, … */
export const CHAT_ID_RE = /^[0-9][0-9-]{2,40}@(g\.us|s\.whatsapp\.net|lid|broadcast|newsletter)$/;
export const PHONE_RE = /^[1-9][0-9]{6,17}$/;

// ---------------------------------------------------------------------------------------------- finding the program

let cliOverride = '';

/** Path saved in Settings → WhatsApp (empty = look it up). */
export function setWhatsappCliOverride(p: string): void {
  cliOverride = String(p || '').trim();
}
export function getWhatsappCliOverride(): string {
  return cliOverride;
}

export function loadWhatsappSettings(stateDir: string): { cli_path: string } {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(stateDir, 'whatsapp.json'), 'utf8'));
    return { cli_path: typeof raw?.cli_path === 'string' ? raw.cli_path : '' };
  } catch {
    return { cli_path: '' };
  }
}

export function saveWhatsappSettings(stateDir: string, s: { cli_path: string }): void {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'whatsapp.json'), JSON.stringify({ cli_path: s.cli_path }, null, 2) + '\n');
}

/** A saved path must name the agent-whatsapp program itself (not a shell, not a script of another name). */
export function validCliPath(p: string): boolean {
  const s = String(p || '').trim();
  return path.isAbsolute(s) && /^agent-whatsapp(\.cmd|\.exe)?$/.test(path.basename(s)) && !/[\n\r\0]/.test(s);
}

function versionKey(dir: string): number[] {
  const m = /v?(\d+)\.(\d+)\.(\d+)/.exec(dir);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

export interface FindOptions {
  override?: string;
  envPath?: string;
  home?: string;
  isExecutable?: (p: string) => boolean;
  listDir?: (p: string) => string[];
}

function defaultIsExecutable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function defaultListDir(p: string): string[] {
  try {
    return fs.readdirSync(p);
  } catch {
    return [];
  }
}

/** Places checked after PATH, in order. nvm versions: newest first. */
export function candidateDirs(opts: FindOptions = {}): string[] {
  const home = opts.home ?? os.homedir();
  const listDir = opts.listDir ?? defaultListDir;
  const nvmRoot = path.join(home, '.nvm', 'versions', 'node');
  const nvm = listDir(nvmRoot)
    .filter((d) => /^v?\d+\.\d+\.\d+/.test(d))
    .sort((a, b) => {
      const x = versionKey(a);
      const y = versionKey(b);
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
    })
    .map((d) => path.join(nvmRoot, d, 'bin'));
  return [
    ...nvm,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.volta', 'bin'),
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
  ];
}

export interface FoundCli {
  path: string | null;
  via: 'setting' | 'path' | 'common' | 'none';
  /** Places looked at, for the message shown when nothing was found. */
  looked: string[];
  error?: string;
}

export function findAgentWhatsapp(opts: FindOptions = {}): FoundCli {
  const isExec = opts.isExecutable ?? defaultIsExecutable;
  const override = (opts.override ?? cliOverride).trim();
  if (override) {
    if (!validCliPath(override)) {
      return { path: null, via: 'setting', looked: [override], error: 'saved path must end with /agent-whatsapp' };
    }
    if (isExec(override)) return { path: override, via: 'setting', looked: [override] };
    return { path: null, via: 'setting', looked: [override], error: 'saved path not found or not executable' };
  }
  const looked: string[] = [];
  const envPath = opts.envPath ?? process.env.PATH ?? '';
  for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
    const p = path.join(dir, 'agent-whatsapp');
    if (isExec(p)) return { path: p, via: 'path', looked };
  }
  looked.push('PATH');
  for (const dir of candidateDirs(opts)) {
    const p = path.join(dir, 'agent-whatsapp');
    looked.push(dir);
    if (isExec(p)) return { path: p, via: 'common', looked };
  }
  return { path: null, via: 'none', looked };
}

/**
 * PATH for running the CLI: its own folder first, so `#!/usr/bin/env node` finds the Node it was installed with
 * (nvm puts both in the same bin folder).
 */
export function pathWithCli(cliPath: string, envPath = process.env.PATH || ''): string {
  const dir = path.dirname(cliPath);
  const parts = envPath.split(path.delimiter).filter((d) => d && d !== dir);
  return [dir, ...parts].join(path.delimiter);
}

/** For the agent's shell tool: PATH that also finds agent-whatsapp when the app started with a short PATH. */
export function shellPathForWhatsapp(envPath = process.env.PATH || ''): string | null {
  const found = findAgentWhatsapp({ envPath });
  if (!found.path || found.via === 'path') return null;
  return pathWithCli(found.path, envPath);
}

export function notFoundMessage(found: FoundCli): { fr: string; en: string } {
  if (found.via === 'setting') {
    return {
      fr: `Je ne trouve pas agent-whatsapp au chemin enregistré (${found.looked[0]}). Vérifie le chemin : dans un terminal, tape « which agent-whatsapp ».`,
      en: `agent-whatsapp was not found at the saved path (${found.looked[0]}). Check it: in a terminal, run "which agent-whatsapp".`,
    };
  }
  return {
    fr:
      "Je ne trouve pas agent-whatsapp. Installe-le dans un terminal avec « npm install -g @agentcomms/whatsapp », " +
      "puis tape « which agent-whatsapp » et colle le chemin affiché dans le champ ci-dessous.",
    en:
      'agent-whatsapp was not found. Install it in a terminal with "npm install -g @agentcomms/whatsapp", ' +
      'then run "which agent-whatsapp" and paste the path it prints in the field below.',
  };
}

// ------------------------------------------------------------------------------------------------- running it

export interface RunResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
}

export type Runner = (file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<RunResult>;

export const execRunner: Runner = (file, args, env, timeoutMs) =>
  new Promise((resolve) => {
    execFile(file, args, { env, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
      resolve({ ok: !err, code, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });

/** The only subcommands the screen runs, each with a fixed argument shape. */
export type ScreenCommand =
  | { sub: 'status' }
  | { sub: 'chats'; account: string }
  | { sub: 'sync'; account: string }
  | { sub: 'allow' | 'deny'; account: string; chat: string }
  | { sub: 'clear'; account: string };

export function buildArgs(c: ScreenCommand): string[] {
  if (c.sub === 'status') return ['status', '--json', '--no-check'];
  if (!ACCOUNT_RE.test(c.account)) throw new Error('invalid account');
  if (c.sub === 'chats') return ['chats', '--account', c.account, '--json', '--limit', '500'];
  if (c.sub === 'sync') return ['sync', '--account', c.account, '--json'];
  if (c.sub === 'clear') return ['clear', '--account', c.account, '--json'];
  if (!CHAT_ID_RE.test(c.chat)) throw new Error('invalid chat id');
  return [c.sub, '--account', c.account, '--json', c.chat];
}

export async function runWhatsapp(c: ScreenCommand, runner: Runner = execRunner, find: () => FoundCli = () => findAgentWhatsapp()): Promise<any> {
  const found = find();
  if (!found.path) {
    const m = notFoundMessage(found);
    const e: any = new Error(m.en);
    e.code = 'not_found';
    e.fr = m.fr;
    e.en = m.en;
    throw e;
  }
  const args = buildArgs(c);
  const env = { ...scrubbedEnv(), PATH: pathWithCli(found.path) };
  const r = await runner(found.path, args, env, c.sub === 'sync' ? 180_000 : 60_000);
  let parsed: any = null;
  try {
    parsed = JSON.parse(r.stdout.trim().split('\n').pop() || '');
  } catch {
    parsed = null;
  }
  if (!r.ok || !parsed || parsed.ok === false) {
    const msg = String(parsed?.error?.message || r.stderr || r.stdout || 'agent-whatsapp failed').trim().slice(0, 600);
    const e: any = new Error(msg);
    // Started from an AI agent's shell: the package sees its env markers (CURSOR_AGENT, CLAUDECODE, …) and refuses
    // allow / deny / clear. The server must not hide those markers; the person starts the app themselves.
    e.code = isPersonOnlyRefusal(parsed, r) ? 'person_only' : 'cli_error';
    throw e;
  }
  return parsed.data ?? parsed;
}

export function isPersonOnlyRefusal(parsed: any, r?: { stdout?: string; stderr?: string }): boolean {
  if (parsed?.error?.code === 'LOOSENING_REFUSED') return true;
  const text = [parsed?.error?.message, r?.stderr, r?.stdout].filter(Boolean).join('\n');
  return /only a person changes which chats an agent may see/i.test(text);
}

/** Name text without the <untrusted-content> envelope. The page always shows it as text, never as HTML. */
export function unenvelope(name: any): string {
  const s = typeof name === 'string' ? name : String(name?.enveloped ?? name?.text ?? '');
  const m = /<untrusted-content[^>]*>\n?([\s\S]*?)\n?<\/untrusted-content[^>]*>/.exec(s);
  return (m ? m[1] : s).trim().slice(0, 200);
}

export interface ScreenChat {
  id: string;
  kind: string;
  name: string;
  phone: string | null;
  lastMessageAt: string | null;
}

export function screenChats(data: any): ScreenChat[] {
  const list = Array.isArray(data?.chats) ? data.chats : [];
  const out: ScreenChat[] = [];
  for (const c of list) {
    const id = String(c?.id || '');
    if (!CHAT_ID_RE.test(id)) continue;
    const kind = String(c?.kind || '');
    if (kind === 'status' || kind === 'broadcast') continue;
    const phone = typeof c?.phone === 'string' && PHONE_RE.test(c.phone.replace(/^\+/, '')) ? c.phone.replace(/^\+/, '') : null;
    out.push({ id, kind, name: unenvelope(c?.name) || id, phone, lastMessageAt: c?.lastMessageAt || null });
  }
  return out;
}

export function statusAccounts(data: any): Array<{ account: string; allow: number; deny: number; indexedAt: string | null }> {
  const list = Array.isArray(data?.accounts) ? data.accounts : [];
  return list
    .filter((a: any) => ACCOUNT_RE.test(String(a?.account || '')))
    .map((a: any) => ({
      account: String(a.account),
      allow: Number(a?.chatLists?.allow ?? 0) || 0,
      deny: Number(a?.chatLists?.deny ?? 0) || 0,
      indexedAt: a?.index?.indexedAt || null,
    }));
}

// ------------------------------------------------------------------------------------------------- links

/**
 * Links for one reply. The person clicks; WhatsApp opens with the text in the compose box and nothing is sent.
 * - private chat with a number: whatsapp://send?phone=…&text=… (fallback https://wa.me/<digits>?text=…)
 * - group or hidden number: https://wa.me/?text=… — WhatsApp shows its chat picker (links cannot target a group).
 * Kept free of imports: the page embeds this exact function with Function.prototype.toString().
 */
export function whatsappLinks(kind: string, phone: string | null, text: string): { mode: 'draft' | 'pick'; primary: string; fallback: string } {
  const t = encodeURIComponent(String(text || ''));
  const digits = String(phone || '').replace(/[^0-9]/g, '');
  if (kind === 'direct' && /^[1-9][0-9]{6,17}$/.test(digits)) {
    return {
      mode: 'draft',
      primary: 'whatsapp://send?phone=' + digits + '&text=' + t,
      fallback: 'https://wa.me/' + digits + '?text=' + t,
    };
  }
  const pick = 'https://wa.me/?text=' + t;
  return { mode: 'pick', primary: pick, fallback: pick };
}

/** Only links of the three shapes above may be opened by POST /whatsapp/open. */
export function isOpenableWhatsappLink(url: string): boolean {
  const s = String(url || '');
  if (s.length > 12_000 || /[\s"'`<>\\]/.test(s)) return false;
  return (
    /^whatsapp:\/\/send\?phone=[1-9][0-9]{6,17}&text=[A-Za-z0-9%._~!*()'-]*$/.test(s) ||
    /^https:\/\/wa\.me\/([1-9][0-9]{6,17})?\?text=[A-Za-z0-9%._~!*()'-]*$/.test(s)
  );
}

/** Opens a link with the computer's default handler (macOS `open`, Linux `xdg-open`). Fixed program, one argument. */
export function openerFor(platform = process.platform): string | null {
  if (platform === 'darwin') return '/usr/bin/open';
  if (platform === 'linux') return 'xdg-open';
  return null;
}

// ------------------------------------------------------------------------------------------------- suggested replies

export const REPLIES_FILE = path.join('whatsapp', 'replies.json');

export interface SuggestionItem {
  chat: string;
  kind: string;
  name: string;
  phone: string | null;
  summary: string;
  replies: string[];
}

/**
 * Reads the suggestions the agent wrote with write_file (workspace/whatsapp/replies.json) and keeps only chats that
 * are visible right now (allowed list). Name, kind and phone come from agent-whatsapp, never from the file, so a
 * suggestion cannot point a draft at another number.
 */
export function parseSuggestions(raw: string, visible: ScreenChat[]): { items: SuggestionItem[]; created_at: string | null; dropped: number } {
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('replies.json is not valid JSON');
  }
  const byId = new Map(visible.map((c) => [c.id, c]));
  const list = Array.isArray(data?.items) ? data.items.slice(0, 50) : [];
  const items: SuggestionItem[] = [];
  let dropped = 0;
  for (const it of list) {
    const chat = byId.get(String(it?.chat || ''));
    const replies = (Array.isArray(it?.replies) ? it.replies : [])
      .filter((r: any) => typeof r === 'string' && r.trim())
      .slice(0, 3)
      .map((r: string) => r.trim().slice(0, 2000));
    if (!chat || !replies.length) {
      dropped++;
      continue;
    }
    items.push({
      chat: chat.id,
      kind: chat.kind,
      name: chat.name,
      phone: chat.kind === 'direct' ? chat.phone : null,
      summary: typeof it?.summary === 'string' ? it.summary.trim().slice(0, 1000) : '',
      replies,
    });
  }
  return { items, created_at: typeof data?.created_at === 'string' ? data.created_at.slice(0, 40) : null, dropped };
}

// ------------------------------------------------------------------------------------------------- local requests

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'cf-connecting-ip', 'forwarded', 'tailscale-user-login'];

/** True only for a browser on this computer (not through the phone tunnel or a proxy). */
export function isLocalRequest(remoteAddress: string | undefined, headers: Record<string, any>): boolean {
  if (!remoteAddress || !LOOPBACK.has(remoteAddress)) return false;
  return !PROXY_HEADERS.some((h) => headers[h] !== undefined);
}

/**
 * Browser-origin checks for the screen's routes: the Host must be this computer (no DNS rebinding), and when the
 * browser sends Origin / Sec-Fetch-Site they must say "same origin". This stops other web pages from calling the
 * routes. It does NOT stop a program on this computer that sets its own headers (curl): for that the real barrier
 * is the assistant's `execute` permission plus the guard in whatsapp-guard.ts (see docs/whatsapp.md).
 */
export function isSameOriginRequest(headers: Record<string, any>): boolean {
  const host = String(headers['host'] || '');
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(host)) return false;
  const origin = headers['origin'];
  if (origin !== undefined && String(origin) !== 'http://' + host) return false;
  const site = headers['sec-fetch-site'];
  if (site !== undefined && !['same-origin', 'none'].includes(String(site))) return false;
  return true;
}
