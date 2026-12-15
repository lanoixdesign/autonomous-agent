import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { browserState, type BrowserActionResult } from './browser.js';
import { createSvgGraphic, generateOrEditImage, synthesizeSpeechWav, transcribeAudioFile } from './creative.js';
import { BrickLibrary, TodoStore, CommunityHub, createWorkspaceSkill } from './extensions.js';
import {
  createDocxDocument,
  createPdfDocument,
  createPptxPresentation,
  createXlsxWorkbook,
  readOfficeDocument,
} from './office.js';
import { safeFetch } from './netguard.js';
import { matchPath } from './permissions.js';
import { redactText, scrubbedEnv } from './redact.js';
import { shellPathForWhatsapp } from './whatsapp-cli.js';
import { allowListPreflight, allowListRefusal, missingAccountRefusal, isSandboxWhatsappRead, whatsappViolation } from './whatsapp-guard.js';
import { videoAddonTool } from './video/tools.js';
import type {
  MemoryConversationIndex,
  MemoryEntry,
  MemoryStore,
  MemoryWriteMeta,
  SkillInfo,
  SkillLibrary,
  ToolContext,
  ToolDef,
} from './types.js';

export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

const FILLER_PREFIX_RE = /^(?:bonjour|salut|hello|hi|hey|coucou|bonsoir|svp|s'il vous plaît|s'il te plaît|please|peux-tu|est-ce que|pourrais-tu|can you|could you|dis-moi|dites-moi|j'aimerais|i want to|i need to)\b[\s,:;!?-]*/i;
const STOPWORDS = new Set([
  'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'd', 'et', 'ou', 'est', 'sont', 'a', 'au', 'aux',
  'en', 'dans', 'sur', 'pour', 'par', 'avec', 'sans', 'ce', 'cette', 'ces', 'qui', 'que', 'quoi', 'dont',
  'il', 'elle', 'on', 'nous', 'vous', 'ils', 'elles', 'je', 'tu', 'mon', 'ton', 'son', 'ma', 'ta', 'sa',
  'the', 'an', 'and', 'or', 'is', 'are', 'was', 'were', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by',
  'this', 'that', 'it', 'we', 'you', 'they', 'be', 'do', 'does', 'did', 'have', 'has', 'had', 'can', 'could',
  'fait', 'faire', 'faut', 'bien', 'plus', 'tout', 'tous', 'très', 'pas', 'ne', 'si', 'oui', 'non',
]);

export function deriveConversationTitle(text: string): string {
  let clean = redactText(String(text || ''))
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[AIS_METADATA_SECTION_START\][\s\S]*?\[AIS_METADATA_SECTION_END\]/g, ' ')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[`*_#>\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (let i = 0; i < 3; i++) {
    const next = clean.replace(FILLER_PREFIX_RE, '').trim();
    if (next === clean) break;
    clean = next;
  }
  if (!clean) return 'Nouvelle conversation';
  const firstClause = clean.split(/[?!.\n]+/).map((s) => s.trim()).find(Boolean) || clean;
  if (firstClause.length <= 54) return firstClause;
  const cut = firstClause.slice(0, 54);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 24 ? cut.slice(0, lastSpace) : cut).trim() + '…';
}

function telegraphicClip(raw: string, maxChars: number): string {
  let s = redactText(String(raw || ''))
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (let i = 0; i < 2; i++) {
    const next = s.replace(FILLER_PREFIX_RE, '').trim();
    if (next === s) break;
    s = next;
  }
  if (s.length <= maxChars) return s;
  const cut = s.slice(0, maxChars - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > Math.floor(maxChars * 0.5) ? cut.slice(0, sp) : cut).trim() + '…';
}

function extractCompactRefs(text: string): string[] {
  const refs = new Set<string>();
  const fileMatches = text.match(/(?:src|docs|skills|projects|conversations|\.agent)\/[\w.\-/]+|[\w.-]+\.(?:ts|tsx|js|jsx|json|md|yaml|yml|css|html|py)/g) || [];
  for (const m of fileMatches) {
    if (refs.size >= 4) break;
    refs.add(m.replace(/[),.;:]+$/, ''));
  }
  return [...refs];
}

function extractKeywords(text: string, limit = 5): string[] {
  const counts = new Map<string, number>();
  const words = text.toLowerCase().match(/[a-z0-9\u00c0-\u00ff_-]{3,}/g) || [];
  for (const w of words) {
    if (STOPWORDS.has(w) || /^\d+$/.test(w)) continue;
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit)
    .map(([w]) => w);
}

export function compressExchangeDeterministic(userText: string, aiText: string): { summary: string; tags: string[] } {
  const u = telegraphicClip(userText, 95);
  const a = telegraphicClip(aiText, 125);
  const refs = extractCompactRefs(`${userText}\n${aiText}`);
  const refPart = refs.length ? ` [${refs.join(',')}]` : '';
  const summary = `U:${u} → A:${a}${refPart}`.slice(0, 260);
  const tags = extractKeywords(`${userText} ${aiText}`, 5);
  return { summary, tags };
}

function formatCompactTs(iso?: string): string {
  const s = String(iso || '');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    return s.slice(0, 10) + ' ' + s.slice(11, 16);
  }
  return s.slice(0, 16);
}

export class FileMemory implements MemoryStore {
  root: string;
  profilePath: string;
  journalPath: string;
  convIndexPath: string;

  constructor(root: string) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true });
    this.profilePath = path.join(root, 'profile.md');
    this.journalPath = path.join(root, 'journal.jsonl');
    this.convIndexPath = path.join(root, 'conversations.json');
    if (!fs.existsSync(this.profilePath)) {
      fs.writeFileSync(this.profilePath, '# Profile\n\n', 'utf-8');
    }
    if (!fs.existsSync(this.journalPath)) {
      fs.writeFileSync(this.journalPath, '', 'utf-8');
    }
    if (!fs.existsSync(this.convIndexPath)) {
      fs.writeFileSync(this.convIndexPath, '{}', 'utf-8');
    }
  }

  private readConvMap(): Record<string, MemoryConversationIndex> {
    if (!fs.existsSync(this.convIndexPath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.convIndexPath, 'utf-8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeConvMap(map: Record<string, MemoryConversationIndex>): void {
    try {
      fs.writeFileSync(this.convIndexPath, JSON.stringify(map, null, 1), 'utf-8');
    } catch {
      // ignore
    }
  }

  upsertConversation(conv: { id: string; title: string; created?: string; turns?: number }): void {
    if (!conv?.id) return;
    const map = this.readConvMap();
    const prev = map[conv.id];
    const now = new Date().toISOString();
    const cleanTitle = redactText(String(conv.title || prev?.title || 'Sans titre')).trim() || 'Sans titre';
    map[conv.id] = {
      id: conv.id,
      title: cleanTitle,
      created: prev?.created || conv.created || now,
      updated: now,
      turns: typeof conv.turns === 'number' ? conv.turns : (prev?.turns ?? 0),
      entries: prev?.entries ?? 0,
    };
    this.writeConvMap(map);
  }

  conversations(): MemoryConversationIndex[] {
    return Object.values(this.readConvMap()).sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  }

  status() {
    const entries = this.entries();
    const convs = this.conversations();
    return {
      semantic: false,
      vectors: 0,
      model: null,
      error: null,
      entries: entries.length,
      conversations: convs.length,
      path: this.root,
    };
  }

  write(text: string, kind = 'note', tags: string[] = [], meta: MemoryWriteMeta = {}): MemoryEntry {
    const clean = redactText(text.trim());
    if (!clean) throw new Error('empty memory');
    if (kind === 'profile') {
      fs.appendFileSync(this.profilePath, `- ${clean}\n`, 'utf-8');
      return { kind: 'profile', text: clean };
    }
    const ts = new Date().toISOString();
    const convTitle = meta.convTitle ? redactText(String(meta.convTitle).trim()) : undefined;
    const entry: MemoryEntry = {
      id: crypto.randomUUID().replace(/-/g, '').slice(0, 8),
      ts,
      kind,
      ...(meta.convId ? { convId: meta.convId } : {}),
      ...(convTitle ? { convTitle } : {}),
      ...(typeof meta.turn === 'number' ? { turn: meta.turn } : {}),
      tags,
      text: clean,
    };
    fs.appendFileSync(this.journalPath, JSON.stringify(entry) + '\n', 'utf-8');
    if (meta.convId) {
      const map = this.readConvMap();
      const prev = map[meta.convId];
      map[meta.convId] = {
        id: meta.convId,
        title: convTitle || prev?.title || 'Sans titre',
        created: prev?.created || ts,
        updated: ts,
        turns: typeof meta.turn === 'number' ? Math.max(prev?.turns ?? 0, meta.turn) : (prev?.turns ?? 0),
        entries: (prev?.entries ?? 0) + 1,
      };
      this.writeConvMap(map);
    }
    return entry;
  }

  updateEntry(id: string, patch: { text?: string; tags?: string[]; convTitle?: string }): MemoryEntry | null {
    if (!id) return null;
    const all = this.entries();
    let updated: MemoryEntry | null = null;
    const next = all.map((e) => {
      if (e.id !== id) return e;
      const cleanText = patch.text ? redactText(patch.text.trim()) : e.text;
      const cleanTitle = patch.convTitle ? redactText(patch.convTitle.trim()) : e.convTitle;
      updated = {
        ...e,
        text: cleanText || e.text,
        ...(cleanTitle ? { convTitle: cleanTitle } : {}),
        ...(Array.isArray(patch.tags) ? { tags: patch.tags } : {}),
      };
      return updated;
    });
    if (!updated) return null;
    fs.writeFileSync(
      this.journalPath,
      next.map((e) => JSON.stringify(e)).join('\n') + (next.length ? '\n' : ''),
      'utf-8'
    );
    const upd = updated as MemoryEntry;
    if (upd.convId && patch.convTitle) {
      this.upsertConversation({ id: upd.convId, title: patch.convTitle });
    }
    return upd;
  }

  private entries(): MemoryEntry[] {
    const out: MemoryEntry[] = [];
    if (!fs.existsSync(this.journalPath)) return out;
    for (const line of fs.readFileSync(this.journalPath, 'utf-8').split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // skip
      }
    }
    return out;
  }

  profile(): string[] {
    return this.profileItems().map((p) => p.text);
  }

  list(limit = 50, convId?: string): MemoryEntry[] {
    let all = this.entries();
    if (convId) all = all.filter((e) => e.convId === convId);
    return all.slice(-Math.max(1, limit)).reverse();
  }

  private profileItems(): MemoryEntry[] {
    if (!fs.existsSync(this.profilePath)) return [];
    return fs
      .readFileSync(this.profilePath, 'utf-8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('- '))
      .map((l) => ({ id: 'profile', kind: 'profile', text: l.slice(2).trim() }));
  }

  recall(query: string, limit = 8): MemoryEntry[] {
    const all = [...this.profileItems(), ...this.entries()];
    const words = String(query || '').toLowerCase().match(/[\w\u00c0-\u00ff]{2,}/g) || [];
    if (!words.length) return all.slice(-limit).reverse().map((e) => ({ ...e, score: 1 }));
    const scored = all
      .map((e, idx) => {
        const hay = [e.text, e.convTitle || '', e.convId || '', ...(e.tags || [])].join(' ').toLowerCase();
        const hits = words.filter((w) => hay.includes(w)).length;
        const recency = (idx / Math.max(1, all.length)) * 0.05;
        return { ...e, score: hits ? Math.round((hits / words.length + recency) * 100) / 100 : 0 };
      })
      .filter((e) => (e.score ?? 0) > 0)
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    return scored.slice(0, limit);
  }

  forget(query: string): number {
    const q = query.trim().toLowerCase();
    if (!q) return 0;
    let removed = 0;
    const profLines = fs.readFileSync(this.profilePath, 'utf-8').split('\n');
    const keptProf = profLines.filter((l) => {
      if (l.trim().startsWith('- ') && l.toLowerCase().includes(q)) {
        removed += 1;
        return false;
      }
      return true;
    });
    fs.writeFileSync(this.profilePath, keptProf.join('\n'), 'utf-8');
    const keptJournal = this.entries().filter((e) => {
      if (e.id === query || e.convId === query || e.text.toLowerCase().includes(q)) {
        removed += 1;
        return false;
      }
      return true;
    });
    fs.writeFileSync(this.journalPath, keptJournal.map((e) => JSON.stringify(e)).join('\n') + (keptJournal.length ? '\n' : ''), 'utf-8');
    return removed;
  }

  context(): string {
    const prof = this.profileItems().map((p) => `- [profil] ${p.text}`);
    const recent = this.entries()
      .slice(-12)
      .map((e) => {
        const ts = e.ts ? `[${formatCompactTs(e.ts)}] ` : '';
        const conv = e.convId ? `(#${e.convId}${e.convTitle ? ` "${e.convTitle}"` : ''}) ` : '';
        return `- ${ts}${conv}[${e.kind}] ${e.text}`;
      });
    return [...prof, ...recent].join('\n');
  }
}

export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function parseSkillFile(text: string): { meta: Record<string, string>; body: string } {
  const meta: Record<string, string> = {};
  let body = text;
  if (text.startsWith('---')) {
    const end = text.indexOf('\n---', 3);
    if (end !== -1) {
      const head = text.slice(3, end);
      body = text.slice(end + 4).replace(/^\n+/, '');
      for (const line of head.split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx !== -1) {
          const k = line.slice(0, idx).trim();
          const v = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
          meta[k] = v;
        }
      }
    }
  }
  return { meta, body };
}

export class FileSkillLibrary implements SkillLibrary {
  dirs: Array<{ dir: string; source: string }>;
  /** Skills shipped inside the program (src/builtin-skills.ts): the installed desktop app has no skills/ folder. */
  builtins: Record<string, string>;
  skills = new Map<string, SkillInfo & { readBody: () => string; readRaw: () => string }>();

  constructor(dirs: Array<{ dir: string; source: string }>, builtins: Record<string, string> = {}) {
    this.dirs = dirs;
    this.builtins = builtins;
    this.reload();
  }

  reload(): void {
    this.skills.clear();
    for (const { dir, source } of this.dirs) {
      if (!fs.existsSync(dir)) continue;
      let entries: string[] = [];
      try {
        entries = fs.readdirSync(dir).sort();
      } catch {
        continue;
      }
      for (const sub of entries) {
        const skillFile = path.join(dir, sub, 'SKILL.md');
        if (!fs.existsSync(skillFile)) continue;
        const raw = fs.readFileSync(skillFile, 'utf-8');
        const { meta } = parseSkillFile(raw);
        const name = meta.name || sub;
        if (!SKILL_NAME_RE.test(name) || !meta.description || this.skills.has(name)) continue;
        this.skills.set(name, {
          name,
          description: meta.description,
          source,
          path: skillFile,
          readBody: () => parseSkillFile(fs.readFileSync(skillFile, 'utf-8')).body,
          readRaw: () => fs.readFileSync(skillFile, 'utf-8'),
        });
      }
    }
    // Built-in skills come last: a skill of the same name in the workspace, the data folder or skills/ wins.
    for (const [sub, raw] of Object.entries(this.builtins).sort(([a], [b]) => a.localeCompare(b))) {
      const { meta } = parseSkillFile(raw);
      const name = meta.name || sub;
      if (!SKILL_NAME_RE.test(name) || !meta.description || this.skills.has(name)) continue;
      this.skills.set(name, {
        name,
        description: meta.description,
        source: 'builtin',
        path: `builtin:${name}/SKILL.md`,
        readBody: () => parseSkillFile(raw).body,
        readRaw: () => raw,
      });
    }
  }

  /** The whole SKILL.md (frontmatter included), from disk or from the built-in copy. */
  raw(name: string): string {
    const sk = this.skills.get(name);
    if (!sk) throw new Error(`unknown skill '${name}'`);
    return sk.readRaw();
  }

  listDetailed(): SkillInfo[] {
    return [...this.skills.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ name, description, source, path: p }) => ({ name, description, source, path: p }));
  }

  names(): string[] {
    return [...this.skills.keys()].sort();
  }

  index(): string {
    return this.listDetailed().map((s) => `- ${s.name}: ${s.description}`).join('\n');
  }

  load(name: string): string {
    const sk = this.skills.get(name);
    if (!sk) throw new Error(`unknown skill '${name}'; available: ${this.names().join(', ') || 'none'}`);
    return sk.readBody();
  }
}

function inside(root: string, target: string): boolean {
  const r = path.resolve(root);
  const t = path.resolve(target);
  return t === r || t.startsWith(r + path.sep);
}

function isProtected(ctx: ToolContext, absPath: string, root: string): boolean {
  for (const d of ctx.denyPaths) {
    if (inside(d, absPath)) return true;
  }
  if (!inside(root, absPath)) return true;
  const rel = path.relative(root, absPath).split(path.sep).join('/');
  return Boolean(rel && matchPath(rel, ctx.pathDeny));
}

function resolveWorkspacePath(ctx: ToolContext, rel: string): string {
  const root = fs.realpathSync(ctx.workspace);
  const candidate = path.resolve(root, rel || '.');
  let probe = candidate;
  const tail: string[] = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    tail.unshift(path.basename(probe));
    probe = parent;
  }
  const realBase = fs.existsSync(probe) ? fs.realpathSync(probe) : path.resolve(probe);
  const realTarget = tail.length ? path.resolve(realBase, ...tail) : realBase;
  if (!inside(root, realTarget)) {
    throw new ToolError(`path escapes the workspace: ${rel}`);
  }
  if (realTarget !== root && isProtected(ctx, realTarget, root)) {
    throw new ToolError(`protected file (permissions paths.deny or app data): ${rel}`);
  }
  return realTarget;
}

function resolveWritablePath(ctx: ToolContext, rel: string): string {
  const p = resolveWorkspacePath(ctx, rel);
  if (ctx.writePrefix) {
    const allowedRoot = path.resolve(ctx.workspace, ctx.writePrefix);
    if (!inside(allowedRoot, p)) {
      throw new ToolError(
        `path not allowed: '${rel}': in developer mode, create and change files only in ${ctx.writePrefix}`
      );
    }
  }
  return p;
}

const SANDBOX_ALLOWED_CMDS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'find', 'pwd', 'echo', 'date', 'node', 'npm', 'npx', 'tsx', 'python', 'python3', 'pytest',
]);

function runShell(ctx: ToolContext, cmd: string, timeoutSec: number): Promise<string> {
  // WhatsApp CLI: only its read-only subcommands, in every mode (see whatsapp-guard.ts).
  const waDenied = whatsappViolation(cmd);
  if (waDenied) throw new ToolError(waDenied);
  if (ctx.sandboxOn()) {
    const trimmed = cmd.trim();
    if (!trimmed || /[;|&<>`$()\n\r]/.test(trimmed)) {
      throw new ToolError('sandbox: shell chaining, pipes, and redirections are blocked');
    }
    const exe = trimmed.split(/\s+/)[0];
    if (!SANDBOX_ALLOWED_CMDS.has(exe) && !isSandboxWhatsappRead(trimmed)) {
      throw new ToolError(`sandbox: command '${exe}' is not in the allowlist`);
    }
  }
  const timeout = Math.min(Math.max(1, timeoutSec), 600) * 1000;
  return new Promise((resolve, reject) => {
    const env = scrubbedEnv();
    // The desktop app starts with a short PATH: find agent-whatsapp in nvm/Homebrew folders too (see whatsapp-cli.ts).
    if (/\bagent-whatsapp\b/.test(cmd)) {
      const p = shellPathForWhatsapp(env.PATH || '');
      if (p) env.PATH = p;
    }
    exec(cmd, { cwd: ctx.workspace, timeout, env, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && (err as any).killed) {
        reject(new ToolError(`timeout after ${timeout / 1000}s`));
        return;
      }
      const code = err && typeof (err as any).code === 'number' ? (err as any).code : 0;
      let out = (stdout || '') + (stderr ? `\n[stderr]\n${stderr}` : '');
      if (out.length > ctx.maxOutput) {
        out = out.slice(0, ctx.maxOutput) + `\n... (${out.length - ctx.maxOutput} chars truncated)`;
      }
      resolve(`exit=${code}\n${out}`.trimEnd());
    });
  });
}

function htmlToText(raw: string): string {
  return raw
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n\s*\n+/g, '\n\n')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .trim();
}

export function untrusted(source: string, body: string): string {
  return `<external_content source="${source}">\n${body}\n</external_content>`;
}

function formatBrowserOutput(
  ctx: ToolContext,
  res: BrowserActionResult,
  extraHeading?: string
): string {
  const controlsLines = res.controls
    .slice(0, 20)
    .map((c) => {
      const valPart = c.value !== undefined && c.value !== '' ? ` val="${c.value}"` : '';
      const optPart = c.options?.length ? ` options=[${c.options.join(', ')}]` : '';
      return `- [${c.role}] "${c.text || '(sans libellé)'}" -> selector: ${c.selector}${valPart}${optPart}`;
    })
    .join('\n');

  const scrollPct =
    res.scrollHeight > res.viewportHeight
      ? Math.round((res.scrollY / Math.max(1, res.scrollHeight - res.viewportHeight)) * 100)
      : 0;

  const bodyLines = [
    ...(extraHeading ? [extraHeading, ''] : []),
    `Title: ${res.title}`,
    `Final URL: ${res.finalUrl}`,
    `HTTP Status: ${res.status ?? 'unknown'}`,
    `Scroll: y=${res.scrollY}px / ${res.scrollHeight}px (${scrollPct}%)`,
    '',
    'Text:',
    res.paragraphs.length ? res.paragraphs.join('\n\n') : '(no readable text extracted)',
    ...(controlsLines ? ['', 'Interactive controls:', controlsLines] : []),
  ].join('\n');

  const maxBody = Math.max(500, ctx.maxOutput - 80);
  const clippedBody = bodyLines.length > maxBody ? bodyLines.slice(0, maxBody) + '\n... (truncated)' : bodyLines;
  return untrusted(res.finalUrl, clippedBody);
}

function assertAgentBrowserControl(): void {
  if (browserState.userControl) {
    throw new ToolError("L'utilisateur a actuellement pris la main sur le navigateur. Demandez-lui ou attendez qu'il rende la main.");
  }
}

export function defaultTools(): ToolDef[] {
  return [
    {
      name: 'read_file',
      description: 'Read a text file in the workspace (with line numbers).',
      category: 'read',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'path relative to the workspace' },
          offset: { type: 'integer', description: 'first line (1-based)' },
          limit: { type: 'integer', description: 'max lines' },
        },
        required: ['path'],
      },
      execute: (ctx, a) => {
        const p = resolveWorkspacePath(ctx, String(a.path || ''));
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new ToolError(`not a file: ${a.path}`);
        const lines = fs.readFileSync(p, 'utf-8').split(/\r?\n/);
        const start = Math.max(1, Number(a.offset || 1));
        const limit = Math.max(1, Number(a.limit || 400));
        const chunk = lines.slice(start - 1, start - 1 + limit);
        let out = chunk.map((ln, i) => `${String(start + i).padStart(5, ' ')}| ${ln}`).join('\n');
        if (start - 1 + limit < lines.length) {
          out += `\n... (${lines.length} lines total, use offset to continue)`;
        }
        return out.slice(0, ctx.maxOutput) || '(empty file)';
      },
    },
    {
      name: 'list_files',
      description: 'List files under a workspace directory.',
      category: 'read',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: "directory, default '.'" },
          depth: { type: 'integer' },
        },
        required: [],
      },
      execute: (ctx, a) => {
        const p = resolveWorkspacePath(ctx, String(a.path || '.'));
        if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new ToolError(`not a directory: ${a.path}`);
        const root = fs.realpathSync(ctx.workspace);
        const maxDepth = Math.max(1, Number(a.depth || 2));
        const out: string[] = [];
        const walk = (dir: string, curDepth: number) => {
          if (out.length > 500) return;
          for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
            if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__pycache__' || entry.name === '.venv') continue;
            const full = path.join(dir, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
              if (curDepth < maxDepth) walk(full, curDepth + 1);
            } else if (entry.isFile()) {
              out.push(path.relative(root, full).split(path.sep).join('/'));
              if (out.length > 500) { out.push('... (truncated)'); return; }
            }
          }
        };
        walk(p, 0);
        return out.join('\n') || '(empty)';
      },
    },
    {
      name: 'search_files',
      description: 'Case-insensitive text search in workspace files.',
      category: 'read',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'text to find' },
          glob: { type: 'string', description: 'file name suffix, e.g. .ts' },
        },
        required: ['query'],
      },
      execute: (ctx, a) => {
        const needle = String(a.query || '').toLowerCase();
        const root = fs.realpathSync(ctx.workspace);
        const hits: string[] = [];
        const walk = (dir: string) => {
          if (hits.length >= 100) return;
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile() && !isProtected(ctx, full, root)) {
              if (a.glob && a.glob !== '*' && !entry.name.endsWith(String(a.glob).replace('*', ''))) continue;
              try {
                const lines = fs.readFileSync(full, 'utf-8').split(/\r?\n/);
                for (let i = 0; i < lines.length; i++) {
                  if (lines[i].toLowerCase().includes(needle)) {
                    hits.push(`${path.relative(root, full)}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
                    if (hits.length >= 100) { hits.push('... (truncated)'); return; }
                  }
                }
              } catch { /* ignore */ }
            }
          }
        };
        walk(root);
        return hits.join('\n') || 'no match';
      },
    },
    {
      name: 'write_file',
      description: 'Create or overwrite a file in the workspace.',
      category: 'write',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'path' },
          content: { type: 'string', description: 'full file content' },
        },
        required: ['path', 'content'],
      },
      execute: (ctx, a) => {
        const p = resolveWritablePath(ctx, String(a.path || ''));
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const content = String(a.content ?? '');
        fs.writeFileSync(p, content, 'utf-8');
        return `wrote ${content.length} chars to ${a.path}`;
      },
    },
    {
      name: 'edit_file',
      description: 'Replace an exact text fragment in a workspace file.',
      category: 'write',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old: { type: 'string' },
          new: { type: 'string' },
          replace_all: { type: 'boolean' },
        },
        required: ['path', 'old', 'new'],
      },
      execute: (ctx, a) => {
        const p = resolveWritablePath(ctx, String(a.path || ''));
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new ToolError(`not a file: ${a.path}`);
        const text = fs.readFileSync(p, 'utf-8');
        const oldStr = String(a.old ?? '');
        const newStr = String(a.new ?? '');
        const count = text.split(oldStr).length - 1;
        if (count === 0) throw new ToolError('`old` text not found; read the file first and copy it exactly');
        if (count > 1 && !a.replace_all) {
          throw new ToolError(`\`old\` text found ${count} times; add more context or set replace_all=true`);
        }
        const updated = a.replace_all ? text.split(oldStr).join(newStr) : text.replace(oldStr, newStr);
        fs.writeFileSync(p, updated, 'utf-8');
        return `edited ${a.path} (${a.replace_all ? count : 1} replacement(s))`;
      },
    },
    {
      name: 'shell',
      description: 'Run a shell command in the workspace (bash/sh). Secret env vars are removed.',
      category: 'execute',
      subjectKind: 'command',
      subjectFn: (a) => a.command,
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'command line' },
          timeout: { type: ['integer', 'null'], description: 'optional, seconds' },
        },
        required: ['command'],
      },
      execute: async (ctx, a) => {
        const command = String(a.command || '');
        const timeout = Number(a.timeout || ctx.shellTimeout);
        // Reading WhatsApp chats needs an allow list: otherwise every chat would be visible.
        const pre = allowListPreflight(command);
        if (pre && pre.missingAccount) throw new ToolError(missingAccountRefusal(pre.account));
        if (pre && !whatsappViolation(command)) {
          const status = await runShell(ctx, pre.statusCommand, Math.min(timeout, 60));
          const body = status.replace(/^exit=\d+\n?/, '');
          const refused = allowListRefusal(body.split('\n[stderr]')[0], pre.account);
          if (refused) throw new ToolError(refused);
        }
        return runShell(ctx, command, timeout);
      },
    },
    {
      name: 'web_fetch',
      description: 'Fetch a web page or API URL and return its text.',
      category: 'network',
      subjectKind: 'url',
      subjectFn: (a) => a.url,
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'http(s) URL' },
          max_chars: { type: 'integer' },
        },
        required: ['url'],
      },
      execute: async (ctx, a) => {
        const url = String(a.url || '');
        if (!/^https?:\/\//i.test(url)) throw new ToolError('only http(s) URLs are allowed');
        const r = await safeFetch(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'autonomous-agent/0.13.0' } });
        const ctype = r.headers.get('content-type') || '';
        const raw = await r.text();
        const text = ctype.includes('html') ? htmlToText(raw) : raw;
        const n = Number(a.max_chars || ctx.maxOutput);
        return untrusted(url, text.slice(0, n) + (text.length > n ? '\n... (truncated)' : ''));
      },
    },
    {
      name: 'web_search',
      description: 'Best-effort web search (DuckDuckGo HTML by default).',
      category: 'network',
      subjectKind: 'url',
      subjectFn: () => process.env.AGENT_SEARCH_URL || 'https://html.duckduckgo.com/html/',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'search query' },
          limit: { type: 'integer' },
        },
        required: ['query'],
      },
      execute: async (_ctx, a) => {
        const base = process.env.AGENT_SEARCH_URL || 'https://html.duckduckgo.com/html/';
        const url = `${base}${base.includes('?') ? '&' : '?'}q=${encodeURIComponent(String(a.query || ''))}`;
        const r = await safeFetch(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'autonomous-agent/0.13.0' } });
        const body = await r.text();
        const results: string[] = [];
        const lim = Number(a.limit || 8);
        for (const m of body.matchAll(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
          const href = m[1];
          let resolved = href;
          try {
            const uddg = new URL(href, 'https://duckduckgo.com').searchParams.get('uddg');
            if (uddg) resolved = uddg;
          } catch { /* ignore */ }
          results.push(`- ${htmlToText(m[2])} — ${resolved}`);
          if (results.length >= lim) break;
        }
        if (results.length) return untrusted(`web search: ${String(a.query || '').slice(0, 80)}`, results.join('\n'));
        return 'no results (search endpoint may block automated requests; use web_fetch on a known URL)';
      },
    },
    {
      name: 'browser_navigate',
      description:
        'Open a URL in the shared persistent headless Chromium browser (Playwright) visible in the live navigation sidebar, and return page metadata, text paragraphs, and interactive element selectors.',
      category: 'network',
      subjectKind: 'url',
      subjectFn: (a) => a.url,
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'http(s) URL to navigate to' },
          wait_ms: { type: 'integer', description: 'optional extra wait after load in ms (0-5000)' },
        },
        required: ['url'],
      },
      execute: async (ctx, a) => {
        assertAgentBrowserControl();
        const url = String(a.url || '').trim();
        if (!/^https?:\/\//i.test(url)) throw new ToolError('only http(s) URLs are allowed');
        try {
          const res = await browserState.navigate({
            url,
            source: 'agent',
            waitMs: a.wait_ms !== undefined ? Number(a.wait_ms) : undefined,
          });
          return formatBrowserOutput(ctx, res);
        } catch (e: any) {
          if (e instanceof ToolError) throw e;
          throw new ToolError(`browser_navigate failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'browser_read',
      description:
        'Read the currently open page in the shared browser: returns title, URL, scroll position, visible text (or a specific CSS selector text), and interactive controls with CSS selectors.',
      category: 'read',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'optional CSS selector to extract specific text from' },
        },
        required: [],
      },
      execute: async (ctx, a) => {
        try {
          const res = await browserState.readCurrent({
            source: 'agent',
            selector: a.selector ? String(a.selector) : undefined,
          });
          const extra = res.selectedText ? `Selected (${a.selector}):\n${res.selectedText}` : undefined;
          return formatBrowserOutput(ctx, res, extra);
        } catch (e: any) {
          if (e instanceof ToolError) throw e;
          throw new ToolError(`browser_read failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'browser_click',
      description:
        'Click an element in the shared browser by CSS selector, visible text, or (x, y) viewport coordinates, then return updated page state.',
      category: 'network',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the element to click' },
          text: { type: 'string', description: 'visible text of the button/link to click if no selector' },
          x: { type: 'number', description: 'optional viewport X coordinate (0-1279)' },
          y: { type: 'number', description: 'optional viewport Y coordinate (0-799)' },
        },
        required: [],
      },
      execute: async (ctx, a) => {
        assertAgentBrowserControl();
        try {
          const res = await browserState.click({
            source: 'agent',
            selector: a.selector ? String(a.selector) : undefined,
            text: a.text ? String(a.text) : undefined,
            x: typeof a.x === 'number' ? a.x : undefined,
            y: typeof a.y === 'number' ? a.y : undefined,
          });
          return formatBrowserOutput(ctx, res);
        } catch (e: any) {
          if (e instanceof ToolError) throw e;
          throw new ToolError(`browser_click failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'browser_type',
      description:
        'Type or fill text into an input/textarea in the shared browser (optionally focusing a CSS selector first and optionally pressing Enter).',
      category: 'network',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'text to type or fill' },
          selector: { type: 'string', description: 'optional CSS selector of input/textarea' },
          clear: { type: 'boolean', description: 'replace existing content (default true)' },
          press_enter: { type: 'boolean', description: 'press Enter after typing (default false)' },
        },
        required: ['text'],
      },
      execute: async (ctx, a) => {
        assertAgentBrowserControl();
        try {
          const res = await browserState.typeText({
            source: 'agent',
            text: String(a.text ?? ''),
            selector: a.selector ? String(a.selector) : undefined,
            clear: a.clear !== false,
            pressEnter: Boolean(a.press_enter),
          });
          return formatBrowserOutput(ctx, res);
        } catch (e: any) {
          if (e instanceof ToolError) throw e;
          throw new ToolError(`browser_type failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'browser_select',
      description:
        'Select an option in a <select> dropdown in the shared browser by option value or visible label.',
      category: 'network',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the <select> element' },
          value: { type: 'string', description: 'option value attribute' },
          label: { type: 'string', description: 'visible option text label' },
        },
        required: ['selector'],
      },
      execute: async (ctx, a) => {
        assertAgentBrowserControl();
        try {
          const res = await browserState.selectOption({
            source: 'agent',
            selector: String(a.selector || ''),
            value: a.value !== undefined ? String(a.value) : undefined,
            label: a.label !== undefined ? String(a.label) : undefined,
          });
          return formatBrowserOutput(ctx, res);
        } catch (e: any) {
          if (e instanceof ToolError) throw e;
          throw new ToolError(`browser_select failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'browser_scroll',
      description:
        'Scroll the shared browser page (down, up, top, bottom) or scroll a specific element into view, and return the updated viewport state.',
      category: 'network',
      parameters: {
        type: 'object',
        properties: {
          direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'], description: 'scroll direction' },
          amount: { type: 'integer', description: 'pixels to scroll for up/down (default 500)' },
          selector: { type: 'string', description: 'optional CSS selector to scroll into view' },
        },
        required: [],
      },
      execute: async (ctx, a) => {
        assertAgentBrowserControl();
        try {
          const res = await browserState.scroll({
            source: 'agent',
            direction: (a.direction as any) || 'down',
            amount: a.amount !== undefined ? Number(a.amount) : undefined,
            selector: a.selector ? String(a.selector) : undefined,
          });
          return formatBrowserOutput(ctx, res);
        } catch (e: any) {
          if (e instanceof ToolError) throw e;
          throw new ToolError(`browser_scroll failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'browser_key',
      description:
        'Press a keyboard key in the shared browser (e.g. Enter, Tab, Escape, Backspace, PageDown, ArrowDown).',
      category: 'network',
      parameters: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'key name (Enter, Tab, Escape, Backspace, PageDown, ArrowDown, etc.)' },
        },
        required: ['key'],
      },
      execute: async (ctx, a) => {
        assertAgentBrowserControl();
        try {
          const res = await browserState.pressKey({
            source: 'agent',
            key: String(a.key || 'Enter'),
          });
          return formatBrowserOutput(ctx, res);
        } catch (e: any) {
          if (e instanceof ToolError) throw e;
          throw new ToolError(`browser_key failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'memory_write',
      description: 'Save a durable note (kind: note|profile|decision|todo).',
      category: 'write',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'what to remember' },
          kind: { type: 'string', description: 'note|profile|decision|todo' },
          tags: { type: 'array', items: { type: 'string' } },
        },
        required: ['text'],
      },
      execute: (ctx, a) => {
        const kind = String(a.kind || 'note');
        if (!['note', 'profile', 'decision', 'todo'].includes(kind)) {
          throw new ToolError('kind must be note, profile, decision or todo');
        }
        const tags = Array.isArray(a.tags) ? a.tags.map(String) : [];
        return (
          'saved: ' +
          JSON.stringify(
            ctx.memory.write(String(a.text || ''), kind, tags, {
              convId: ctx.taskId || undefined,
              convTitle: ctx.convTitle || undefined,
            })
          )
        );
      },
    },
    {
      name: 'memory_recall',
      description: 'Search shared cross-conversation durable memory (includes timestamps, conversation ID and title).',
      category: 'read',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'what you are looking for (keywords, filename, convId, or title)' },
          limit: { type: ['integer', 'null'] },
        },
        required: [],
      },
      execute: (ctx, a) => {
        const hits = ctx.memory.recall(String(a.query || ''), Number(a.limit || 8));
        const lines = hits.map((h) => {
          const ts = h.ts ? `[${formatCompactTs(h.ts)}] ` : '';
          const conv = h.convId ? `(#${h.convId}${h.convTitle ? ` "${h.convTitle}"` : ''}) ` : '';
          return `[${h.id}] ${ts}${conv}(${h.kind}, score ${h.score}) ${h.text}`;
        });
        return lines.length ? `(shared-brain)\n${lines.join('\n')}` : 'nothing found';
      },
    },
    {
      name: 'memory_forget',
      description: 'Delete memory items whose id or text matches.',
      category: 'write',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'entry id or text fragment' } },
        required: ['query'],
      },
      execute: (ctx, a) => `forgot ${ctx.memory.forget(String(a.query || ''))} item(s)`,
    },
    {
      name: 'list_skills',
      description: 'List available skills (name: description).',
      category: 'read',
      parameters: { type: 'object', properties: {}, required: [] },
      execute: (ctx) => ctx.skills.index() || 'no skills installed',
    },
    {
      name: 'load_skill',
      description: 'Load the full instructions of a skill by name before following it.',
      category: 'read',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'skill name' } },
        required: ['name'],
      },
      execute: (ctx, a) => {
        try {
          return ctx.skills.load(String(a.name || ''));
        } catch (e: any) {
          throw new ToolError(e.message);
        }
      },
    },
    {
      name: 'skill_create',
      description:
        'Create or update a reusable skill in workspace skills/<name>/SKILL.md and reload the skill library immediately.',
      category: 'write',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'lowercase skill slug (letters, digits, hyphens, underscores)' },
          description: { type: 'string', description: 'short 1-line description of when to use this skill' },
          instructions: { type: 'string', description: 'Markdown instructions for the skill' },
        },
        required: ['name', 'description', 'instructions'],
      },
      execute: (ctx, a) => {
        try {
          const res = createWorkspaceSkill(ctx.workspace, ctx.skills, {
            name: String(a.name || ''),
            description: String(a.description || ''),
            instructions: String(a.instructions || ''),
          });
          return `Skill installed and loaded: ${res.name} (${res.relPath})`;
        } catch (e: any) {
          throw new ToolError(e?.message || String(e));
        }
      },
    },
    {
      name: 'todo_read',
      description:
        'Read todo.md containing user requests and missing capabilities the assistant does not yet know how to handle.',
      category: 'read',
      parameters: { type: 'object', properties: {}, required: [] },
      execute: (ctx) => {
        const store = ctx.todos || new TodoStore(ctx.workspace);
        const items = store.list();
        const pending = items.filter((i) => !i.done);
        const done = items.filter((i) => i.done);
        return `todo.md (${pending.length} pending, ${done.length} done)\n\n${store.readRaw()}`.slice(0, ctx.maxOutput);
      },
    },
    {
      name: 'todo_add',
      description:
        'Record a user request or missing capability in todo.md whenever the user asks for something you do not know how to do yet or a new interface component/skill to build.',
      category: 'write',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'concise title of the missing capability or requested feature' },
          details: { type: 'string', description: 'details of what the user requested and what is missing' },
          kind: { type: 'string', enum: ['brick', 'skill', 'both'], description: 'recommended implementation form (default: brick)' },
        },
        required: ['title'],
      },
      execute: (ctx, a) => {
        const store = ctx.todos || new TodoStore(ctx.workspace);
        try {
          const res = store.add({
            title: String(a.title || ''),
            details: a.details ? String(a.details) : '',
            kind: (a.kind as any) || 'brick',
          });
          return `${res.created ? 'Added to' : 'Already pending in'} todo.md: [${res.item.id}] ${res.item.title} (${res.item.kind})`;
        } catch (e: any) {
          throw new ToolError(e?.message || String(e));
        }
      },
    },
    {
      name: 'todo_update',
      description:
        'Update an item in todo.md (mark done after coding a brick/skill, reopen as pending, or delete).',
      category: 'write',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'todo item ID (e.g. todo-a1b2c3)' },
          status: { type: 'string', enum: ['done', 'pending', 'delete'], description: 'new status' },
          brick_id: { type: 'string', description: 'optional brick id created for this todo' },
          skill_name: { type: 'string', description: 'optional skill name created for this todo' },
          note: { type: 'string', description: 'optional short completion note' },
        },
        required: ['id', 'status'],
      },
      execute: (ctx, a) => {
        const store = ctx.todos || new TodoStore(ctx.workspace);
        try {
          const res = store.update(String(a.id || ''), {
            status: a.status as any,
            brickId: a.brick_id ? String(a.brick_id) : undefined,
            skillName: a.skill_name ? String(a.skill_name) : undefined,
            note: a.note ? String(a.note) : undefined,
          });
          if (res.removed) return `Removed ${a.id} from todo.md`;
          return `Updated todo.md [${res.item?.id}]: done=${res.item?.done}`;
        } catch (e: any) {
          throw new ToolError(e?.message || String(e));
        }
      },
    },
    {
      name: 'brick_list',
      description: 'List all UI component bricks currently installed in the interface.',
      category: 'read',
      parameters: { type: 'object', properties: {}, required: [] },
      execute: (ctx) => {
        const lib = ctx.bricks || new BrickLibrary(ctx.workspace);
        const list = lib.list();
        if (!list.length) return 'No UI bricks installed yet.';
        return JSON.stringify(list, null, 2).slice(0, ctx.maxOutput);
      },
    },
    {
      name: 'brick_create',
      description:
        'Create or update an interactive UI component ("brique") in bricks/<id>/ and mount it live in the user interface. Provide clean self-contained HTML/CSS/JS (dark/light friendly via CSS variables/prefers-color-scheme; optional window.parent.postMessage({type:"brick:ask",prompt:"...",send:false},"*") to send a prompt to the chat, and listen to window.addEventListener("message",e=>{if(e.data?.type==="brick:init"){...}}) for theme/lang).',
      category: 'write',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'lowercase slug id (e.g. pomodoro, json-formatter)' },
          name: { type: 'string', description: 'display title of the UI brick' },
          description: { type: 'string', description: 'short description of what this component does' },
          icon: { type: 'string', description: 'single emoji icon (default 🧩)' },
          html: { type: 'string', description: 'complete self-contained HTML document (<!doctype html>...) with inline CSS/JS' },
          placement: { type: 'string', enum: ['dock', 'panel'], description: 'dock (visible in main chat dock, default) or panel (drawer only)' },
          height: { type: 'integer', description: 'initial iframe height in px (140-640, default 280)' },
          todo_id: { type: 'string', description: 'optional todo.md item ID resolved by this brick' },
          skill_name: { type: 'string', description: 'optional linked skill name' },
        },
        required: ['id', 'name', 'html'],
      },
      execute: (ctx, a) => {
        const lib = ctx.bricks || new BrickLibrary(ctx.workspace);
        try {
          const brick = lib.create({
            id: String(a.id || ''),
            name: String(a.name || ''),
            description: a.description ? String(a.description) : '',
            icon: a.icon ? String(a.icon) : '🧩',
            html: String(a.html || ''),
            placement: a.placement === 'panel' ? 'panel' : 'dock',
            height: a.height !== undefined ? Number(a.height) : undefined,
            todoId: a.todo_id ? String(a.todo_id) : undefined,
            skill: a.skill_name ? String(a.skill_name) : undefined,
          });
          return `UI Brick installed in interface: ${brick.icon} ${brick.name} (id=${brick.id}, placement=${brick.placement}, url=${brick.url})`;
        } catch (e: any) {
          throw new ToolError(e?.message || String(e));
        }
      },
    },
    {
      name: 'brick_delete',
      description: 'Remove an installed UI brick component from the interface by id.',
      category: 'write',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'brick id to delete' } },
        required: ['id'],
      },
      execute: (ctx, a) => {
        const lib = ctx.bricks || new BrickLibrary(ctx.workspace);
        const ok = lib.delete(String(a.id || ''));
        if (!ok) throw new ToolError(`Brick not found: ${a.id}`);
        return `Brick removed: ${a.id}`;
      },
    },
    {
      name: 'github_publish',
      description: 'Publish a created UI brick or skill to GitHub (community registry) so other agents and users can benefit from it.',
      category: 'send',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['brick', 'skill'], description: 'item kind: brick or skill' },
          id: { type: 'string', description: 'brick id or skill name to publish' },
          repository: { type: 'string', description: 'target GitHub repository (default: lanoixdesign/autonomous-agent-hub)' },
        },
        required: ['kind', 'id'],
      },
      execute: async (ctx, a) => {
        const kind = a.kind === 'skill' ? 'skill' : 'brick';
        const id = String(a.id || '');
        const repo = a.repository ? String(a.repository) : 'lanoixdesign/autonomous-agent-hub';
        const bricksLib = ctx.bricks || new BrickLibrary(ctx.workspace);
        const community = ctx.community || new CommunityHub(ctx.workspace, path.join(ctx.workspace, '.agent'));
        try {
          const res = await community.publishToGitHub(kind, id, bricksLib, ctx.skills, undefined, repo);
          return `${res.message} (URL: ${res.url})`;
        } catch (e: any) {
          throw new ToolError(e?.message || String(e));
        }
      },
    },
    // ---- Bureautique (PDF, Word, Excel, PowerPoint) ----
    {
      name: 'office_read',
      description: 'Read and extract text/tables from Office documents (.pdf, .docx, .xlsx, .xlsm, .csv, .pptx) in the workspace.',
      category: 'read',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'relative path to .pdf, .docx, .xlsx, .csv, or .pptx file' },
          max_pages: { type: ['integer', 'null'], description: 'max PDF pages to read (default 25)' },
          sheet: { type: ['string', 'null'], description: 'optional Excel sheet name' },
        },
        required: ['path'],
      },
      execute: async (ctx, a) => {
        const p = resolveWorkspacePath(ctx, String(a.path || ''));
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new ToolError(`not a file: ${a.path}`);
        try {
          return await readOfficeDocument(p, {
            maxPages: a.max_pages ? Number(a.max_pages) : 25,
            sheet: a.sheet ? String(a.sheet) : undefined,
            maxChars: ctx.maxOutput,
          });
        } catch (e: any) {
          throw new ToolError(`office_read failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'pdf_create',
      description: 'Create a formatted A4 PDF document (.pdf) with title, headings, paragraphs, bullet lists, and tables.',
      category: 'write',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'output .pdf path (e.g. conversations/<id>/rapport.pdf)' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          footer: { type: 'string' },
          sections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                heading: { type: 'string' },
                body: { type: 'string' },
                bullets: { type: 'array', items: { type: 'string' } },
                table: {
                  type: 'object',
                  properties: {
                    headers: { type: 'array', items: { type: 'string' } },
                    rows: { type: 'array', items: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } } },
                  },
                },
              },
            },
          },
        },
        required: ['path', 'sections'],
      },
      execute: async (ctx, a) => {
        const rawPath = String(a.path || '').endsWith('.pdf') ? String(a.path) : `${String(a.path || 'document')}.pdf`;
        const p = resolveWritablePath(ctx, rawPath);
        try {
          const res = await createPdfDocument(p, {
            title: a.title ? String(a.title) : undefined,
            subtitle: a.subtitle ? String(a.subtitle) : undefined,
            footer: a.footer ? String(a.footer) : undefined,
            sections: Array.isArray(a.sections) ? a.sections : [],
          });
          return `Created PDF ${rawPath} (${res.pages} page(s), ${res.bytes} bytes)`;
        } catch (e: any) {
          throw new ToolError(`pdf_create failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'docx_create',
      description: 'Create a Word document (.docx) with title, headings, paragraphs, bullets, and tables.',
      category: 'write',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'output .docx path' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          sections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                heading: { type: 'string' },
                body: { type: 'string' },
                bullets: { type: 'array', items: { type: 'string' } },
                table: {
                  type: 'object',
                  properties: {
                    headers: { type: 'array', items: { type: 'string' } },
                    rows: { type: 'array', items: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } } },
                  },
                },
              },
            },
          },
        },
        required: ['path', 'sections'],
      },
      execute: async (ctx, a) => {
        const rawPath = String(a.path || '').endsWith('.docx') ? String(a.path) : `${String(a.path || 'document')}.docx`;
        const p = resolveWritablePath(ctx, rawPath);
        try {
          const res = await createDocxDocument(p, {
            title: a.title ? String(a.title) : undefined,
            subtitle: a.subtitle ? String(a.subtitle) : undefined,
            sections: Array.isArray(a.sections) ? a.sections : [],
          });
          return `Created DOCX ${rawPath} (${res.bytes} bytes)`;
        } catch (e: any) {
          throw new ToolError(`docx_create failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'xlsx_create',
      description: 'Create an Excel workbook (.xlsx) with multiple sheets, styled headers, rows, and Excel formulas (prefix strings with =).',
      category: 'write',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'output .xlsx path' },
          sheets: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                headers: { type: 'array', items: { type: 'string' } },
                rows: { type: 'array', items: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } } },
              },
              required: ['name', 'rows'],
            },
          },
        },
        required: ['path', 'sheets'],
      },
      execute: async (ctx, a) => {
        const rawPath = String(a.path || '').endsWith('.xlsx') ? String(a.path) : `${String(a.path || 'classeur')}.xlsx`;
        const p = resolveWritablePath(ctx, rawPath);
        try {
          const res = await createXlsxWorkbook(p, { sheets: Array.isArray(a.sheets) ? a.sheets : [] });
          return `Created XLSX ${rawPath} (${res.sheets} sheet(s), ${res.bytes} bytes)`;
        } catch (e: any) {
          throw new ToolError(`xlsx_create failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'pptx_create',
      description: 'Create a 16:9 PowerPoint presentation (.pptx) with a cover slide, bullets, text, tables, and speaker notes.',
      category: 'write',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'output .pptx path' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          accent_color: { type: 'string', description: '6-char hex color without #, e.g. 3B5BDB' },
          slides: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                body: { type: 'string' },
                bullets: { type: 'array', items: { type: 'string' } },
                notes: { type: 'string' },
                table: {
                  type: 'object',
                  properties: {
                    headers: { type: 'array', items: { type: 'string' } },
                    rows: { type: 'array', items: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } } },
                  },
                },
              },
              required: ['title'],
            },
          },
        },
        required: ['path', 'title', 'slides'],
      },
      execute: async (ctx, a) => {
        const rawPath = String(a.path || '').endsWith('.pptx') ? String(a.path) : `${String(a.path || 'presentation')}.pptx`;
        const p = resolveWritablePath(ctx, rawPath);
        try {
          const res = await createPptxPresentation(p, {
            title: String(a.title || 'Présentation'),
            subtitle: a.subtitle ? String(a.subtitle) : undefined,
            accentColor: a.accent_color ? String(a.accent_color) : undefined,
            slides: Array.isArray(a.slides) ? a.slides : [],
          });
          return `Created PPTX ${rawPath} (${res.slides} slides, ${res.bytes} bytes)`;
        } catch (e: any) {
          throw new ToolError(`pptx_create failed: ${e?.message || e}`);
        }
      },
    },
    // ---- Créatif (Image, Audio TTS, Transcription, SVG) ----
    {
      name: 'image_generate',
      description: 'Generate a new image or edit an existing workspace image (.png/.jpg) using the configured Gemini or OpenAI image model.',
      category: 'write',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'output image path (e.g. conversations/<id>/visuel.png)' },
          prompt: { type: 'string', description: 'detailed visual description or edit instruction' },
          aspect_ratio: { type: 'string', enum: ['1:1', '3:4', '4:3', '9:16', '16:9'], description: 'default 1:1' },
          quality: { type: 'string', enum: ['standard', 'high'], description: 'standard or high' },
          input_image: { type: ['string', 'null'], description: 'optional workspace image path to edit' },
        },
        required: ['path', 'prompt'],
      },
      execute: async (ctx, a) => {
        const rawPath = /\.(png|jpe?g|webp)$/i.test(String(a.path || '')) ? String(a.path) : `${String(a.path || 'image')}.png`;
        const outPath = resolveWritablePath(ctx, rawPath);
        const inPath = a.input_image ? resolveWorkspacePath(ctx, String(a.input_image)) : undefined;
        try {
          const res = await generateOrEditImage({
            prompt: String(a.prompt || ''),
            outputPath: outPath,
            aspectRatio: a.aspect_ratio ? String(a.aspect_ratio) : '1:1',
            quality: a.quality === 'high' ? 'high' : 'standard',
            inputImagePath: inPath,
            control: ctx.control,
          });
          return `Generated image ${rawPath} (${res.bytes} bytes, ${res.model})${res.caption ? `: ${res.caption}` : ''}`;
        } catch (e: any) {
          throw new ToolError(`image_generate failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'audio_tts',
      description: 'Synthesize spoken audio (.wav) from text or a 2-speaker dialogue using Gemini 3.8 TTS.',
      category: 'write',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'output .wav path' },
          text: { type: 'string', description: 'text to speak (or summary when multi_speaker is used)' },
          voice: { type: 'string', enum: ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'], description: 'default Kore' },
          style: { type: ['string', 'null'], description: 'optional vocal style prompt (e.g. calm narrator)' },
          multi_speaker: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                speaker: { type: 'string' },
                voice: { type: 'string', enum: ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'] },
                text: { type: 'string' },
                style: { type: 'string' },
              },
              required: ['speaker', 'text'],
            },
          },
        },
        required: ['path', 'text'],
      },
      execute: async (ctx, a) => {
        const rawPath = String(a.path || '').endsWith('.wav') ? String(a.path) : `${String(a.path || 'audio')}.wav`;
        const outPath = resolveWritablePath(ctx, rawPath);
        try {
          const res = await synthesizeSpeechWav({
            text: String(a.text || ''),
            outputPath: outPath,
            voice: a.voice ? String(a.voice) : 'Kore',
            style: a.style ? String(a.style) : undefined,
            multiSpeaker: Array.isArray(a.multi_speaker) ? a.multi_speaker : undefined,
            control: ctx.control,
          });
          return `Generated WAV audio ${rawPath} (${res.bytes} bytes, ${res.model})`;
        } catch (e: any) {
          throw new ToolError(`audio_tts failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'audio_transcribe',
      description: 'Transcribe a workspace audio file (.mp3, .wav, .m4a, .ogg, .webm) to text using Gemini 3.5 Transcribe.',
      category: 'read',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'workspace audio file path' },
          prompt: { type: ['string', 'null'], description: 'optional transcription instruction' },
        },
        required: ['path'],
      },
      execute: async (ctx, a) => {
        const p = resolveWorkspacePath(ctx, String(a.path || ''));
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new ToolError(`not a file: ${a.path}`);
        try {
          const res = await transcribeAudioFile({
            audioPath: p,
            prompt: a.prompt ? String(a.prompt) : undefined,
            control: ctx.control,
          });
          return res.text || '(empty transcription)';
        } catch (e: any) {
          throw new ToolError(`audio_transcribe failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'svg_create',
      description: 'Create a standalone vector graphic, diagram, logo, or visual card (.svg) in the workspace.',
      category: 'write',
      subjectKind: 'path',
      subjectFn: (a) => a.path,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'output .svg path' },
          svg: { type: 'string', description: 'complete <svg ...>...</svg> markup' },
        },
        required: ['path', 'svg'],
      },
      execute: (ctx, a) => {
        const rawPath = String(a.path || '').endsWith('.svg') ? String(a.path) : `${String(a.path || 'graphic')}.svg`;
        const p = resolveWritablePath(ctx, rawPath);
        try {
          const res = createSvgGraphic(p, String(a.svg || ''));
          return `Created SVG ${rawPath} (${res.bytes} bytes)`;
        } catch (e: any) {
          throw new ToolError(e?.message || String(e));
        }
      },
    },
    // ---- Productivité (MCP, APIs connectées, Telegram) ----
    {
      name: 'mcp_list',
      description: 'List connected MCP servers and their discovered tools.',
      category: 'read',
      parameters: { type: 'object', properties: {}, required: [] },
      execute: (ctx) => {
        const list = ctx.connectors?.listMcp ? ctx.connectors.listMcp() : [];
        if (!list.length) return 'No MCP servers configured yet (add them in Connect page).';
        return JSON.stringify(
          list.map((m: any) => ({
            id: m.id,
            name: m.name,
            enabled: m.enabled,
            status: m.status,
            tools: (m.tools || []).map((t: any) => ({ name: t.name, read_only: t.read_only, description: t.description })),
          })),
          null,
          2
        ).slice(0, ctx.maxOutput);
      },
    },
    {
      name: 'mcp_call',
      description: 'Execute a tool on an enabled connected MCP server.',
      category: 'network',
      subjectKind: 'mcp',
      subjectFn: (a) => `${a.server}:${a.tool}`,
      parameters: {
        type: 'object',
        properties: {
          server: { type: 'string', description: 'MCP server id or name' },
          tool: { type: 'string', description: 'MCP tool name' },
          arguments: { type: 'object', description: 'tool arguments' },
        },
        required: ['server', 'tool'],
      },
      execute: async (ctx, a) => {
        if (!ctx.connectors?.callMcpTool) throw new ToolError('MCP connectors unavailable');
        try {
          return await ctx.connectors.callMcpTool(String(a.server || ''), String(a.tool || ''), a.arguments || {});
        } catch (e: any) {
          throw new ToolError(`mcp_call failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'api_call',
      description: 'Call a connected custom REST API configured in the Connect page (auth headers are injected server-side). Pass empty api name to list configured APIs.',
      category: 'network',
      subjectKind: 'api',
      subjectFn: (a) => `${a.method || 'GET'} ${a.api}/${a.path || ''}`,
      parameters: {
        type: 'object',
        properties: {
          api: { type: 'string', description: 'API id or name (or empty to list)' },
          method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
          path: { type: 'string', description: 'relative endpoint path' },
          query: { type: 'object', description: 'optional query params' },
          body: { type: ['object', 'string', 'null'], description: 'optional request body' },
        },
        required: ['api'],
      },
      execute: async (ctx, a) => {
        if (!ctx.connectors?.listApis || !ctx.connectors?.callApi) throw new ToolError('API connectors unavailable');
        const target = String(a.api || '').trim();
        if (!target) {
          const list = ctx.connectors.listApis();
          return list.length ? JSON.stringify(list, null, 2) : 'No custom APIs configured.';
        }
        try {
          const res = await ctx.connectors.callApi(target, {
            method: a.method ? String(a.method) : 'GET',
            path: a.path ? String(a.path) : '',
            query: a.query || undefined,
            body: a.body !== undefined ? a.body : undefined,
          });
          return `HTTP ${res.status} (${res.ok ? 'ok' : 'error'}):\n${res.body}`.slice(0, ctx.maxOutput);
        } catch (e: any) {
          throw new ToolError(`api_call failed: ${e?.message || e}`);
        }
      },
    },
    {
      name: 'telegram_send',
      description: 'Send a message to a Telegram chat using the configured bot token.',
      category: 'send',
      subjectKind: 'telegram',
      subjectFn: (a) => String(a.chat_id || ''),
      parameters: {
        type: 'object',
        properties: {
          chat_id: { type: 'string', description: 'target Telegram chat ID' },
          text: { type: 'string', description: 'message text' },
        },
        required: ['chat_id', 'text'],
      },
      execute: async (ctx, a) => {
        if (!ctx.connectors?.sendTelegramMessage) throw new ToolError('Telegram connector unavailable');
        try {
          const res = await ctx.connectors.sendTelegramMessage(String(a.chat_id || ''), String(a.text || ''));
          return `Telegram message sent (message_id=${res.message_id})`;
        } catch (e: any) {
          throw new ToolError(`telegram_send failed: ${e?.message || e}`);
        }
      },
    },
    // Optional video module: always listed, never downloads (shows the install card); see src/video/tools.ts.
    videoAddonTool,
  ];
}


export function knownToolNames(): string[] {
  return defaultTools().map((t) => t.name);
}

export function catalogTools(): Array<{ name: string; category: string; description: string }> {
  return defaultTools().map((t) => ({
    name: t.name,
    category: t.category || 'other',
    description: String(t.description || ''),
  }));
}

/** null/undefined = every default tool; otherwise only the named ones (unknown names ignored). */
export function toolsForAllowlist(allowed: string[] | null | undefined): ToolDef[] {
  const all = defaultTools();
  if (allowed == null) return all;
  const want = new Set(allowed);
  return all.filter((t) => want.has(t.name));
}
