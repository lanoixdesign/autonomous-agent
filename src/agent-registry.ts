/** Persistent user-facing agents (personas), distinct from the runtime Agent class. */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  appearanceText,
  defaultAppearance,
  defaultColorFor,
  DEFAULT_EYES,
  normalizeColor,
  normalizeEyes,
} from './agent-appearance.js';
import { FileMemory, knownToolNames } from './tools.js';

export {
  AGENT_EYES,
  AGENT_PALETTE,
  DEFAULT_EYES,
  DEFAULT_MAIN_COLOR,
  defaultAppearance,
  defaultColorFor,
  normalizeColor,
  normalizeEyes,
} from './agent-appearance.js';

export const MAIN_AGENT_ID = 'main';
export const AGENTS_FILE = 'agents.json';
export const MAX_AGENT_NAME = 80;
export const MAX_AGENT_ROLE = 500;

export type AgentAppearance = {
  color?: string;
  eyes?: string;
  /** Derived at read time: body text tints that stay readable on the chat panel. */
  text?: { light: string | null; dark: string | null };
};

export type AgentRecord = {
  id: string;
  name: string;
  role: string;
  /** null = all default tools; otherwise an allowlist of tool names. */
  tools: string[] | null;
  main: boolean;
  created: string;
  updated: string;
  appearance?: AgentAppearance;
  /** Pinned agents are listed first in the sidebar. */
  pinned?: boolean;
};

export class AgentError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function defaultAgentName(lang: string | null | undefined): string {
  return String(lang || '').toLowerCase().startsWith('fr') ? 'Mon premier agent' : 'My first agent';
}

export function normalizeAppearance(raw: unknown): AgentAppearance | undefined {
  if (raw == null || raw === '') return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AgentError(400, 'bad_appearance', 'appearance must be an object');
  }
  const src = raw as Record<string, any>;
  const out: AgentAppearance = {};
  if (src.color != null && src.color !== '') {
    const color = normalizeColor(src.color);
    if (!color) throw new AgentError(400, 'bad_appearance', 'color must be a hex value like #4A6696');
    out.color = color;
  }
  if (src.eyes != null && src.eyes !== '') {
    const eyes = normalizeEyes(src.eyes);
    if (!eyes) throw new AgentError(400, 'bad_appearance', 'unknown eye expression');
    out.eyes = eyes;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Fill missing color / eyes, then attach readable text tints for both themes. */
export function resolveAppearance(
  rec: { id?: string; main?: boolean; appearance?: AgentAppearance },
  input?: unknown,
): AgentAppearance {
  const incoming = input !== undefined ? normalizeAppearance(input) : undefined;
  const color = normalizeColor(incoming?.color || rec.appearance?.color) || defaultColorFor(rec.id || '', rec.main);
  const eyes = normalizeEyes(incoming?.eyes || rec.appearance?.eyes) || DEFAULT_EYES;
  return { color, eyes, text: appearanceText(color) };
}

function storedAppearance(look: AgentAppearance): AgentAppearance {
  return { color: look.color, eyes: look.eyes };
}

export function normalizeTools(raw: unknown, known?: Iterable<string>): string[] | null {
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new AgentError(400, 'bad_tools', 'tools must be a list of names');
  const allowed = new Set(known ?? knownToolNames());
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const name = String(item || '').trim();
    if (!name) continue;
    if (!allowed.has(name)) throw new AgentError(400, 'unknown_tool', `unknown tool: ${name}`);
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

export function publicAgent(rec: AgentRecord): AgentRecord {
  return {
    id: rec.id,
    name: rec.name,
    role: rec.role,
    tools: rec.tools,
    main: rec.main,
    created: rec.created,
    updated: rec.updated,
    appearance: resolveAppearance(rec),
    pinned: rec.pinned === true,
  };
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600, encoding: 'utf-8' });
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore
  }
}

function asRecord(raw: any): AgentRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  const name = String(raw.name || '').trim();
  if (!id || !name) return null;
  let tools: string[] | null = null;
  if (Array.isArray(raw.tools)) {
    tools = raw.tools.map((t: any) => String(t || '').trim()).filter(Boolean);
  }
  let appearance: AgentAppearance | undefined;
  try {
    appearance = raw.appearance && typeof raw.appearance === 'object' ? normalizeAppearance(raw.appearance) : undefined;
  } catch {
    appearance = undefined;
  }
  return {
    id,
    name: name.slice(0, MAX_AGENT_NAME),
    role: String(raw.role || '').trim().slice(0, MAX_AGENT_ROLE),
    tools,
    main: raw.main === true,
    pinned: raw.pinned === true,
    created: String(raw.created || ''),
    updated: String(raw.updated || raw.created || ''),
    ...(appearance ? { appearance } : {}),
  };
}

function newId(): string {
  return 'a' + crypto.randomBytes(5).toString('hex');
}

export class AgentRegistry {
  stateDir: string;
  filePath: string;
  lang: string;
  private agents = new Map<string, AgentRecord>();
  private loaded = false;

  constructor(stateDir: string, lang: string | null | undefined = 'en') {
    this.stateDir = path.resolve(stateDir);
    this.filePath = path.join(this.stateDir, AGENTS_FILE);
    this.lang = lang || 'en';
  }

  memoryDir(id: string): string {
    return path.join(this.stateDir, 'agents', id, 'memory');
  }

  private ensureMemory(id: string): void {
    new FileMemory(this.memoryDir(id));
  }

  private persist(): void {
    const list = [...this.agents.values()].sort((a, b) => {
      if (a.main !== b.main) return a.main ? -1 : 1;
      return String(a.created).localeCompare(String(b.created));
    });
    writeJson(this.filePath, { version: 1, agents: list });
  }

  load(): void {
    if (this.loaded) return;
    this.agents.clear();
    if (fs.existsSync(this.filePath)) {
      try {
        const data = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
        const list = Array.isArray(data?.agents) ? data.agents : Array.isArray(data) ? data : [];
        for (const raw of list) {
          const rec = asRecord(raw);
          if (rec) this.agents.set(rec.id, rec);
        }
      } catch {
        // start fresh; ensureMain will recreate the default agent
      }
    }
    this.loaded = true;
  }

  /** Create the default main agent if none exists. Safe to call on every boot. */
  ensureMain(now = new Date()): AgentRecord {
    this.load();
    let main = [...this.agents.values()].find((a) => a.main);
    if (!main && this.agents.has(MAIN_AGENT_ID)) {
      const rec = this.agents.get(MAIN_AGENT_ID)!;
      rec.main = true;
      rec.updated = now.toISOString();
      this.agents.set(rec.id, rec);
      main = rec;
      this.persist();
    }
    if (!main) {
      const ts = now.toISOString();
      main = {
        id: MAIN_AGENT_ID,
        name: defaultAgentName(this.lang),
        role: '',
        tools: null,
        main: true,
        created: ts,
        updated: ts,
        appearance: storedAppearance(defaultAppearance({ id: MAIN_AGENT_ID, main: true })),
      };
      this.agents.set(main.id, main);
      this.persist();
    }
    this.ensureAppearances();
    this.ensureMemory(main.id);
    return publicAgent(main);
  }

  private ensureAppearances(): void {
    let changed = false;
    for (const rec of this.agents.values()) {
      const stored = storedAppearance(resolveAppearance(rec));
      if (!rec.appearance || rec.appearance.color !== stored.color || rec.appearance.eyes !== stored.eyes) {
        rec.appearance = stored;
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  main(): AgentRecord {
    return this.ensureMain();
  }

  list(): AgentRecord[] {
    this.ensureMain();
    return [...this.agents.values()]
      .sort((a, b) => {
        if ((a.pinned === true) !== (b.pinned === true)) return a.pinned === true ? -1 : 1;
        if (a.main !== b.main) return a.main ? -1 : 1;
        return String(a.created).localeCompare(String(b.created));
      })
      .map(publicAgent);
  }

  get(id: string): AgentRecord | null {
    this.ensureMain();
    const rec = this.agents.get(String(id || '').trim());
    return rec ? publicAgent(rec) : null;
  }

  resolve(id?: string | null): AgentRecord {
    const main = this.ensureMain();
    const tid = String(id || '').trim();
    if (!tid) return main;
    const rec = this.agents.get(tid);
    if (!rec) throw new AgentError(404, 'unknown_agent', 'unknown agent');
    return publicAgent(rec);
  }

  preview(input: { name: string; role?: string; tools?: unknown; appearance?: unknown }): { name: string; role: string; tools: string[] | null; appearance?: AgentAppearance } {
    const name = String(input.name || '').trim();
    if (!name) throw new AgentError(400, 'name_required', 'a name is required');
    if (name.length > MAX_AGENT_NAME) throw new AgentError(400, 'name_long', `name must be at most ${MAX_AGENT_NAME} characters`);
    const role = String(input.role || '').trim();
    if (role.length > MAX_AGENT_ROLE) throw new AgentError(400, 'role_long', `role must be at most ${MAX_AGENT_ROLE} characters`);
    const tools = normalizeTools(input.tools);
    const appearance = input.appearance !== undefined ? normalizeAppearance(input.appearance) : undefined;
    return { name, role, tools, ...(appearance ? { appearance } : {}) };
  }

  create(input: { name: string; role?: string; tools?: unknown; appearance?: unknown }, now = new Date()): AgentRecord {
    this.ensureMain();
    const { name, role, tools } = this.preview(input);
    const ts = now.toISOString();
    let id = newId();
    while (this.agents.has(id) || id === MAIN_AGENT_ID) id = newId();
    const rec: AgentRecord = {
      id,
      name,
      role,
      tools,
      main: false,
      created: ts,
      updated: ts,
      appearance: storedAppearance(resolveAppearance({ id, main: false }, input.appearance)),
    };
    this.agents.set(id, rec);
    this.ensureMemory(id);
    this.persist();
    return publicAgent(rec);
  }

  update(id: string, input: { name?: string; role?: string; tools?: unknown; appearance?: unknown; pinned?: unknown }, now = new Date()): AgentRecord {
    this.ensureMain();
    const rec = this.agents.get(String(id || '').trim());
    if (!rec) throw new AgentError(404, 'unknown_agent', 'unknown agent');
    if (input.name !== undefined) {
      const name = String(input.name || '').trim();
      if (!name) throw new AgentError(400, 'name_required', 'a name is required');
      if (name.length > MAX_AGENT_NAME) throw new AgentError(400, 'name_long', `name must be at most ${MAX_AGENT_NAME} characters`);
      rec.name = name;
    }
    if (input.role !== undefined) {
      const role = String(input.role || '').trim();
      if (role.length > MAX_AGENT_ROLE) throw new AgentError(400, 'role_long', `role must be at most ${MAX_AGENT_ROLE} characters`);
      rec.role = role;
    }
    if (input.tools !== undefined) rec.tools = normalizeTools(input.tools);
    if (input.appearance !== undefined) {
      rec.appearance = storedAppearance(resolveAppearance(rec, input.appearance));
    }
    if (input.pinned !== undefined) {
      if (typeof input.pinned !== 'boolean') throw new AgentError(400, 'bad_pinned', "'pinned' must be true or false");
      rec.pinned = input.pinned;
    }
    rec.updated = now.toISOString();
    this.agents.set(rec.id, rec);
    this.persist();
    return publicAgent(rec);
  }

  /**
   * Remove a non-main agent. Returns the main agent id so conversations can be reassigned.
   * The main agent cannot be deleted.
   */
  remove(id: string): { id: string; reassignTo: string } {
    this.ensureMain();
    const tid = String(id || '').trim();
    const rec = this.agents.get(tid);
    if (!rec) throw new AgentError(404, 'unknown_agent', 'unknown agent');
    if (rec.main) throw new AgentError(400, 'main_required', 'the main agent cannot be removed');
    this.agents.delete(tid);
    this.persist();
    return { id: tid, reassignTo: this.main().id };
  }

  /**
   * Attach conversations that have no owner (or an unknown owner) to the main agent.
   * Returns how many records were updated.
   */
  migrateOwnerIds(items: Array<{ ownerId?: string | null; setOwner: (id: string) => void }>): number {
    const main = this.ensureMain();
    const known = new Set(this.agents.keys());
    let n = 0;
    for (const item of items) {
      const current = String(item.ownerId || '').trim();
      if (current && known.has(current)) continue;
      item.setOwner(main.id);
      n += 1;
    }
    return n;
  }
}
