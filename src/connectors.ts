import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertPublicHttpUrl, safeFetch } from './netguard.js';
import { maskUi, redactText, scrubbedEnv } from './redact.js';
import type { SecretStore } from './userconfig.js';
import {
  decideTelegramAccess,
  parseAllowed,
  parsePending,
  personFromTelegram,
  type TelegramPerson,
} from './telegram-allowlist.js';

export interface ApiConnectorRecord {
  id: string;
  name: string;
  base_url: string;
  auth_header: string;
  openapi_url: string;
  description: string;
  auto_get: boolean;
  spends: boolean;
  endpoints: number;
  created: string;
  updated: string;
}

export interface McpToolInfo {
  name: string;
  title: string;
  description: string;
  read_only: boolean;
  inputSchema?: Record<string, any>;
}

export interface McpServerRecord {
  id: string;
  name: string;
  preset: 'files' | 'github' | 'web' | 'custom';
  transport: 'stdio' | 'http';
  where: string;
  env_keys: string[];
  enabled: boolean;
  status: 'ready' | 'error' | 'disabled';
  tools: McpToolInfo[];
  error: { code: string; params?: Record<string, any> } | null;
  created: string;
  updated: string;
}

interface ConnectorsFile {
  apis: ApiConnectorRecord[];
  mcp: McpServerRecord[];
}

const READ_ONLY_NAME_RE = /^(?:get|list|read|search|find|fetch|describe|show|inspect|view|check|ping|query|count)_/i;

const ALLOWED_MCP_BINS = new Set(['npx', 'uvx', 'node', 'python3', 'python']);
const BLOCKED_MCP_FLAGS = new Set(['-e', '--eval', '-p', '--print', '-c', '--import', '--require', '-r']);
const BLOCKED_MCP_ENV_KEYS = new Set([
  'PATH',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'NODE_OPTIONS',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'SHELL',
  'HOME',
  'IFS',
  'BASH_ENV',
  'ENV',
]);

function parseEnvText(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !BLOCKED_MCP_ENV_KEYS.has(k.toUpperCase())) {
      out[k] = v;
    }
  }
  return out;
}

function validateMcpCommand(commandLine: string): [string, string[]] {
  const raw = String(commandLine || '').trim();
  if (!raw || /[;|&<>`$\n\r]/.test(raw)) {
    throw new Error('Commande MCP invalide : caractères shell interdits');
  }
  const parts = splitCommand(raw);
  if (!parts.length) throw new Error('Empty MCP command');
  const [bin, ...args] = parts;
  if (!ALLOWED_MCP_BINS.has(bin)) {
    throw new Error(`Exécutable MCP non autorisé : '${bin}' (autorisés : npx, uvx, node, python3, python)`);
  }
  for (const arg of args) {
    const low = arg.toLowerCase();
    if (
      BLOCKED_MCP_FLAGS.has(low) ||
      low.startsWith('--eval=') ||
      low.startsWith('--import=') ||
      low.startsWith('--require=')
    ) {
      throw new Error(`Option MCP non autorisée : ${arg}`);
    }
  }
  return [bin, args];
}

function splitCommand(cmd: string): string[] {
  const args: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        args.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) args.push(cur);
  return args;
}

function parseJsonRpcResponse(text: string): any {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return JSON.parse(trimmed);
  }
  // SSE response format (text/event-stream)
  let lastData: any = null;
  for (const line of trimmed.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        lastData = JSON.parse(payload);
      } catch {
        // ignore partial line
      }
    }
  }
  return lastData;
}

export class ConnectorManager {
  filePath: string;
  workspace: string;
  secrets: SecretStore;
  data: ConnectorsFile;
  private tgTimer: ReturnType<typeof setTimeout> | null = null;
  private tgOffset = 0;
  private tgRunning = false;
  private tgHandler: ((chatId: string, text: string, from: string) => Promise<string>) | null = null;
  private tgNoticeAt = new Map<string, number>();

  constructor(stateDir: string, workspace: string, secrets: SecretStore) {
    this.filePath = path.join(stateDir, 'connectors.json');
    this.workspace = workspace;
    this.secrets = secrets;
    this.data = this.load();
  }

  private load(): ConnectorsFile {
    if (!fs.existsSync(this.filePath)) return { apis: [], mcp: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      return {
        apis: Array.isArray(raw?.apis) ? raw.apis : [],
        mcp: Array.isArray(raw?.mcp) ? raw.mcp : [],
      };
    } catch {
      return { apis: [], mcp: [] };
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), { mode: 0o600, encoding: 'utf-8' });
  }

  // ---- Custom REST APIs ----

  listApis(): Array<Record<string, any>> {
    return this.data.apis.map((a) => {
      const sec = this.secrets.get(`api:${a.id}`);
      return {
        ...a,
        auth_set: Boolean(sec),
        auth_mask: maskUi(sec),
      };
    });
  }

  async saveApi(body: Record<string, any>, existingId?: string): Promise<Record<string, any>> {
    const old = existingId ? this.data.apis.find((x) => x.id === existingId) : null;
    if (existingId && !old) throw new Error('unknown API connector');

    const name = String(body.name ?? old?.name ?? '').trim().slice(0, 80);
    const baseUrl = String(body.base_url ?? old?.base_url ?? '').trim().replace(/\/+$/, '');
    const authHeader = String(body.auth_header ?? old?.auth_header ?? 'Authorization').trim() || 'Authorization';
    const openapiUrl = String(body.openapi_url ?? old?.openapi_url ?? '').trim();
    const description = String(body.description ?? old?.description ?? '').trim().slice(0, 400);
    const autoGet = body.auto_get !== undefined ? Boolean(body.auto_get) : old ? old.auto_get : true;
    const spends = body.spends !== undefined ? Boolean(body.spends) : old ? old.spends : false;

    if (!name) throw new Error('API name is required');
    await assertPublicHttpUrl(baseUrl);
    if (openapiUrl) await assertPublicHttpUrl(openapiUrl);

    let endpoints = old?.endpoints || 0;
    if (openapiUrl && openapiUrl !== old?.openapi_url) {
      try {
        const r = await safeFetch(openapiUrl, { signal: AbortSignal.timeout(5000) });
        if (r.ok) {
          const spec = (await r.json()) as any;
          if (spec?.paths && typeof spec.paths === 'object') {
            endpoints = Object.keys(spec.paths).length;
          }
        }
      } catch {
        // non-fatal
      }
    }

    const now = new Date().toISOString();
    let rec: ApiConnectorRecord;
    if (old) {
      Object.assign(old, { name, base_url: baseUrl, auth_header: authHeader, openapi_url: openapiUrl, description, auto_get: autoGet, spends, endpoints, updated: now });
      rec = old;
    } else {
      rec = {
        id: crypto.randomBytes(5).toString('hex'),
        name,
        base_url: baseUrl,
        auth_header: authHeader,
        openapi_url: openapiUrl,
        description,
        auto_get: autoGet,
        spends,
        endpoints,
        created: now,
        updated: now,
      };
      this.data.apis.push(rec);
    }

    if (typeof body.auth_value === 'string' && body.auth_value.trim()) {
      this.secrets.set(`api:${rec.id}`, body.auth_value.trim());
    }
    this.save();
    return this.listApis().find((x) => x.id === rec.id)!;
  }

  deleteApi(id: string): boolean {
    const before = this.data.apis.length;
    this.data.apis = this.data.apis.filter((a) => a.id !== id);
    if (this.data.apis.length === before) return false;
    this.secrets.delete(`api:${id}`);
    this.save();
    return true;
  }

  async callApi(
    idOrName: string,
    opts: { method?: string; path?: string; query?: Record<string, string>; headers?: Record<string, string>; body?: any }
  ): Promise<{ status: number; ok: boolean; body: string }> {
    const needle = idOrName.trim().toLowerCase();
    const api = this.data.apis.find((a) => a.id === idOrName || a.name.toLowerCase() === needle);
    if (!api) throw new Error(`API introuvable: ${idOrName}`);
    const method = (opts.method || 'GET').toUpperCase();
    const rawPath = String(opts.path || '').trim();
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPath) || rawPath.startsWith('//') || /(?:^|\/)\.\.(?:\/|$)/.test(rawPath)) {
      throw new Error('Chemin d’endpoint invalide');
    }
    const rel = rawPath.replace(/^\/+/, '');
    const baseParsed = new URL(api.base_url);
    const url = new URL(rel ? `${api.base_url}/${rel}` : api.base_url);
    if (url.origin !== baseParsed.origin) {
      throw new Error('Le chemin sort de l’origine de l’API configurée');
    }
    if (opts.query) {
      for (const [k, v] of Object.entries(opts.query)) url.searchParams.set(k, String(v));
    }
    await assertPublicHttpUrl(url.toString());
    const headers: Record<string, string> = { Accept: 'application/json' };
    for (const [hk, hv] of Object.entries(opts.headers || {})) {
      const kClean = String(hk || '').replace(/[\r\n]/g, '').trim();
      if (!kClean || kClean.toLowerCase() === 'host') continue;
      headers[kClean] = String(hv ?? '').replace(/[\r\n]/g, '');
    }
    const secret = this.secrets.get(`api:${api.id}`);
    if (secret && api.auth_header) {
      headers[api.auth_header] =
        api.auth_header.toLowerCase() === 'authorization' && !/^(Bearer|Basic|Token)\s+/i.test(secret)
          ? `Bearer ${secret}`
          : secret;
    }
    const init: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(20_000),
    };
    if (opts.body !== undefined && method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }
    const r = await safeFetch(url.toString(), { ...init, stripAuthOnCrossOrigin: true });
    const text = await r.text();
    return {
      status: r.status,
      ok: r.ok,
      body: redactText(text.slice(0, 8000), secret ? [secret] : []),
    };
  }

  // ---- MCP Servers (HTTP + stdio JSON-RPC 2.0) ----

  mcpPresets(): Array<Record<string, any>> {
    return [
      { id: 'files', name: 'My files', transport: 'stdio', installed: true, program: 'npx', default_folder: this.workspace },
      { id: 'github', name: 'GitHub', transport: 'http', installed: true, token_link: 'https://github.com/settings/personal-access-tokens/new' },
      { id: 'web', name: 'Web service', transport: 'http', installed: true },
      { id: 'custom', name: 'Custom MCP', transport: 'stdio', installed: true },
    ];
  }

  listMcp(): Array<Record<string, any>> {
    return this.data.mcp.map((m) => {
      const tok = this.secrets.get(`mcp:${m.id}:token`);
      return {
        ...m,
        token_set: Boolean(tok),
        token_mask: maskUi(tok),
      };
    });
  }

  private async mcpHttpRpc(url: string, token: string | null, method: string, params: any, id?: number): Promise<any> {
    await assertPublicHttpUrl(url);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const payload: Record<string, any> = { jsonrpc: '2.0', method };
    if (params !== undefined) payload.params = params;
    if (id !== undefined) payload.id = id;
    let r: Response;
    try {
      r = await safeFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12_000),
        stripAuthOnCrossOrigin: true,
      });
    } catch (e: any) {
      throw new Error(redactText(String(e?.message || e), token ? [token] : []));
    }
    const raw = await r.text();
    if (!r.ok) throw new Error(redactText(`HTTP ${r.status}: ${raw.slice(0, 250)}`, token ? [token] : []));
    if (id === undefined) return null;
    const parsed = parseJsonRpcResponse(raw);
    if (parsed?.error) throw new Error(redactText(parsed.error.message || JSON.stringify(parsed.error), token ? [token] : []));
    return parsed?.result;
  }

  private async mcpStdioRpc(
    commandLine: string,
    envMap: Record<string, string>,
    calls: Array<{ method: string; params?: any; notify?: boolean }>
  ): Promise<any[]> {
    const [bin, args] = validateMcpCommand(commandLine);
    return await new Promise((resolve, reject) => {
      const child = spawn(bin, args, {
        cwd: this.workspace,
        env: { ...scrubbedEnv(), ...envMap },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let buf = '';
      let errBuf = '';
      const responses = new Map<number, any>();
      const expectedIds: number[] = [];
      let done = false;

      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { child.kill(); } catch { /* ignore */ }
        if (err) reject(err);
        else resolve(expectedIds.map((id) => responses.get(id)));
      };

      const timer = setTimeout(() => {
        finish(new Error(`MCP stdio timeout${errBuf ? `: ${errBuf.slice(0, 200)}` : ''}`));
      }, 15_000);

      child.stderr.on('data', (d) => { errBuf += d.toString(); });
      child.on('error', (e) => finish(e));
      child.on('exit', (code) => {
        if (!done && expectedIds.some((id) => !responses.has(id))) {
          finish(new Error(`MCP exited (${code})${errBuf ? `: ${errBuf.slice(0, 200)}` : ''}`));
        }
      });

      child.stdout.on('data', (chunk) => {
        buf += chunk.toString();
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            if (msg?.id !== undefined) {
              if (msg.error) {
                finish(new Error(msg.error.message || JSON.stringify(msg.error)));
                return;
              }
              responses.set(Number(msg.id), msg.result);
              if (expectedIds.every((id) => responses.has(id))) {
                finish();
              }
            }
          } catch {
            // ignore non-json log line
          }
        }
      });

      let nextId = 1;
      for (const c of calls) {
        if (c.notify) {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: c.method, ...(c.params !== undefined ? { params: c.params } : {}) }) + '\n');
        } else {
          const id = nextId++;
          expectedIds.push(id);
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: c.method, ...(c.params !== undefined ? { params: c.params } : {}) }) + '\n');
        }
      }
      child.stdin.end();
    });
  }

  private normalizeTools(rawTools: any[]): McpToolInfo[] {
    if (!Array.isArray(rawTools)) return [];
    return rawTools.map((t) => {
      const name = String(t?.name || 'tool');
      const readOnly = Boolean(t?.annotations?.readOnlyHint) || READ_ONLY_NAME_RE.test(name);
      return {
        name,
        title: String(t?.title || name),
        description: String(t?.description || '').slice(0, 240),
        read_only: readOnly,
        inputSchema: t?.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : undefined,
      };
    });
  }

  async probeMcp(rec: McpServerRecord): Promise<McpServerRecord> {
    try {
      let toolsRaw: any[] = [];
      if (rec.transport === 'http') {
        const tok = this.secrets.get(`mcp:${rec.id}:token`);
        await this.mcpHttpRpc(rec.where, tok, 'initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'autonomous-agent', version: '0.11.0' },
        }, 1);
        const listRes = await this.mcpHttpRpc(rec.where, tok, 'tools/list', {}, 2);
        toolsRaw = listRes?.tools || [];
      } else {
        const envRaw = this.secrets.get(`mcp:${rec.id}:env`) || '';
        const envMap = parseEnvText(envRaw);
        const res = await this.mcpStdioRpc(rec.where, envMap, [
          {
            method: 'initialize',
            params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'autonomous-agent', version: '0.11.0' } },
          },
          { method: 'notifications/initialized', notify: true },
          { method: 'tools/list', params: {} },
        ]);
        toolsRaw = res[1]?.tools || [];
      }
      rec.tools = this.normalizeTools(toolsRaw);
      rec.status = rec.enabled ? 'ready' : 'disabled';
      rec.error = null;
    } catch (e: any) {
      rec.status = 'error';
      rec.error = { code: 'connect_failed', params: { detail: redactText(String(e?.message || e)).slice(0, 240) } };
    }
    rec.updated = new Date().toISOString();
    this.save();
    return rec;
  }

  async saveMcp(body: Record<string, any>, existingId?: string): Promise<Record<string, any>> {
    const old = existingId ? this.data.mcp.find((x) => x.id === existingId) : null;
    if (existingId && !old) throw new Error('unknown MCP server');

    const preset = (body.preset || old?.preset || 'custom') as McpServerRecord['preset'];
    let transport: 'stdio' | 'http' = old?.transport || 'stdio';
    let where = old?.where || '';
    let name = String(body.name ?? old?.name ?? '').trim();

    if (preset === 'files') {
      transport = 'stdio';
      let rawFolder = typeof body.folder === 'string' && body.folder.trim() ? body.folder.trim() : '';
      if (!rawFolder && old?.where) {
        const m = /^npx -y @modelcontextprotocol\/server-filesystem "([^"]+)"$/.exec(old.where);
        rawFolder = m ? m[1] : this.workspace;
      }
      if (!rawFolder) rawFolder = this.workspace;
      const wsReal = fs.realpathSync(this.workspace);
      const candidate = path.resolve(wsReal, rawFolder);
      if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
        throw new Error('Dossier introuvable dans l’espace de travail');
      }
      const realFolder = fs.realpathSync(candidate);
      if (realFolder !== wsReal && !realFolder.startsWith(wsReal + path.sep)) {
        throw new Error('Le dossier doit rester dans l’espace de travail');
      }
      const rel = path.relative(wsReal, realFolder).split(path.sep).join('/');
      if (rel === '.agent' || rel.startsWith('.agent/') || rel === '.git' || rel.startsWith('.git/') || rel.startsWith('.env')) {
        throw new Error('Accès refusé à ce dossier système');
      }
      where = `npx -y @modelcontextprotocol/server-filesystem "${realFolder}"`;
      name = name || 'My files';
    } else if (preset === 'github') {
      transport = 'http';
      where = 'https://api.githubcopilot.com/mcp/';
      name = name || 'GitHub';
    } else if (preset === 'web') {
      transport = 'http';
      where = String(body.url || old?.where || '').trim();
      await assertPublicHttpUrl(where);
      name = name || new URL(where).hostname;
    } else {
      transport = 'stdio';
      where = String(body.command || old?.where || '').trim();
      validateMcpCommand(where);
      name = name || where.split(/\s+/)[0] || 'Custom MCP';
    }

    const now = new Date().toISOString();
    let rec: McpServerRecord;
    if (old) {
      Object.assign(old, { name: name.slice(0, 60), preset, transport, where, updated: now });
      rec = old;
    } else {
      rec = {
        id: crypto.randomBytes(5).toString('hex'),
        name: name.slice(0, 60),
        preset,
        transport,
        where,
        env_keys: [],
        enabled: true,
        status: 'ready',
        tools: [],
        error: null,
        created: now,
        updated: now,
      };
      this.data.mcp.push(rec);
    }

    if (typeof body.token === 'string' && body.token.trim()) {
      this.secrets.set(`mcp:${rec.id}:token`, body.token.trim());
    }
    if (typeof body.env === 'string' && body.env.trim()) {
      this.secrets.set(`mcp:${rec.id}:env`, body.env);
      rec.env_keys = Object.keys(parseEnvText(body.env));
    }

    await this.probeMcp(rec);
    return this.listMcp().find((x) => x.id === rec.id)!;
  }

  async testMcp(id: string): Promise<Record<string, any>> {
    const rec = this.data.mcp.find((x) => x.id === id);
    if (!rec) throw new Error('unknown MCP server');
    await this.probeMcp(rec);
    return this.listMcp().find((x) => x.id === rec.id)!;
  }

  enableMcp(id: string, enabled: boolean): Record<string, any> {
    const rec = this.data.mcp.find((x) => x.id === id);
    if (!rec) throw new Error('unknown MCP server');
    rec.enabled = Boolean(enabled);
    rec.status = rec.enabled ? (rec.error ? 'error' : 'ready') : 'disabled';
    rec.updated = new Date().toISOString();
    this.save();
    return this.listMcp().find((x) => x.id === rec.id)!;
  }

  deleteMcp(id: string): boolean {
    const before = this.data.mcp.length;
    this.data.mcp = this.data.mcp.filter((x) => x.id !== id);
    if (this.data.mcp.length === before) return false;
    this.secrets.delete(`mcp:${id}:token`);
    this.secrets.delete(`mcp:${id}:env`);
    this.save();
    return true;
  }

  async callMcpTool(serverIdOrName: string, toolName: string, args: Record<string, any> = {}): Promise<string> {
    const needle = serverIdOrName.trim().toLowerCase();
    const rec = this.data.mcp.find((m) => m.id === serverIdOrName || m.name.toLowerCase() === needle);
    if (!rec) throw new Error(`Serveur MCP introuvable: ${serverIdOrName}`);
    if (!rec.enabled) throw new Error(`Serveur MCP désactivé: ${rec.name}`);

    let res: any;
    if (rec.transport === 'http') {
      const tok = this.secrets.get(`mcp:${rec.id}:token`);
      res = await this.mcpHttpRpc(rec.where, tok, 'tools/call', { name: toolName, arguments: args }, 3);
    } else {
      const envRaw = this.secrets.get(`mcp:${rec.id}:env`) || '';
      const out = await this.mcpStdioRpc(rec.where, parseEnvText(envRaw), [
        {
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'autonomous-agent', version: '0.11.0' } },
        },
        { method: 'notifications/initialized', notify: true },
        { method: 'tools/call', params: { name: toolName, arguments: args } },
      ]);
      res = out[1];
    }
    const content = Array.isArray(res?.content)
      ? res.content.map((c: any) => (c?.type === 'text' ? c.text : JSON.stringify(c))).join('\n')
      : JSON.stringify(res);
    return redactText(String(content || '(empty MCP result)').slice(0, 8000));
  }

  // ---- Telegram Bot Bridge ----

  // Clearing telegram:token does not delete telegram:allowed or telegram:pending,
  // so rotating the bot token does not silently drop the owner's allowlist.
  private loadAllowed(): TelegramPerson[] {
    return parseAllowed(this.secrets.get('telegram:allowed'));
  }

  private saveAllowed(people: TelegramPerson[]): void {
    this.secrets.set('telegram:allowed', JSON.stringify(people));
  }

  private loadPending(): TelegramPerson | null {
    return parsePending(this.secrets.get('telegram:pending'));
  }

  private savePending(person: TelegramPerson | null): void {
    if (!person) this.secrets.delete('telegram:pending');
    else this.secrets.set('telegram:pending', JSON.stringify(person));
  }

  telegramStatus(): {
    configured: boolean;
    running: boolean;
    allowed: TelegramPerson[];
    pending: TelegramPerson | null;
  } {
    return {
      configured: Boolean(this.secrets.get('telegram:token')),
      running: this.tgRunning,
      allowed: this.loadAllowed(),
      pending: this.loadPending(),
    };
  }

  approveTelegramPending(): boolean {
    const pending = this.loadPending();
    if (!pending) return false;
    const allowed = this.loadAllowed();
    if (!allowed.some((p) => p.id === pending.id)) allowed.push(pending);
    this.saveAllowed(allowed);
    this.savePending(null);
    this.tgNoticeAt.delete(pending.id);
    return true;
  }

  rejectTelegramPending(): boolean {
    const pending = this.loadPending();
    if (!pending) return false;
    this.savePending(null);
    this.tgNoticeAt.delete(pending.id);
    return true;
  }

  revokeTelegramAllowed(id: string): boolean {
    const tid = String(id || '').trim();
    if (!tid) return false;
    const allowed = this.loadAllowed();
    const next = allowed.filter((p) => p.id !== tid);
    if (next.length === allowed.length) return false;
    this.saveAllowed(next);
    return true;
  }

  private gateTelegram(person: TelegramPerson | null) {
    if (!person) return { action: 'deny' as const, reply: null as string | null };
    const allowed = this.loadAllowed();
    const pending = this.loadPending();
    const decision = decideTelegramAccess({
      fromId: person.id,
      allowedIds: allowed.map((p) => p.id),
      pendingId: pending?.id ?? null,
      now: Date.now(),
      lastNoticeAt: this.tgNoticeAt.get(person.id) ?? null,
    });
    if (decision.action === 'wait' && decision.setPending) this.savePending(person);
    if (decision.action !== 'allow' && decision.reply) this.tgNoticeAt.set(person.id, Date.now());
    return decision;
  }

  async sendTelegramMessage(chatId: string, text: string): Promise<Record<string, any>> {
    const token = this.secrets.get('telegram:token');
    if (!token) throw new Error('Jeton Telegram non configuré (Paramètres > Telegram).');
    const cleanChatId = String(chatId || '').trim();
    if (!cleanChatId || /[\s/?&#]/.test(cleanChatId)) {
      throw new Error('chat_id Telegram invalide');
    }
    let r: Response;
    try {
      r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: cleanChatId, text: String(text || '').slice(0, 4000) }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e: any) {
      throw new Error(redactText(String(e?.message || e), [token]));
    }
    const body = (await r.json()) as any;
    if (!r.ok || !body?.ok) {
      throw new Error(redactText(body?.description || `Telegram HTTP ${r.status}`, [token]));
    }
    return { ok: true, message_id: body.result?.message_id, chat_id: cleanChatId };
  }

  startTelegramPolling(handler: (chatId: string, text: string, from: string) => Promise<string>): void {
    this.tgHandler = handler;
    this.stopTelegramPolling();
    const token = this.secrets.get('telegram:token');
    if (!token) return;
    this.tgRunning = true;
    const pollOnce = async () => {
      if (!this.tgRunning) return;
      const curTok = this.secrets.get('telegram:token');
      if (!curTok) {
        this.tgRunning = false;
        return;
      }
      try {
        const r = await fetch(
          `https://api.telegram.org/bot${curTok}/getUpdates?timeout=20&offset=${this.tgOffset}`,
          { signal: AbortSignal.timeout(25_000) }
        );
        if (r.ok) {
          const body = (await r.json()) as any;
          if (body?.ok && Array.isArray(body.result)) {
            for (const upd of body.result) {
              this.tgOffset = Math.max(this.tgOffset, Number(upd.update_id || 0) + 1);
              const msg = upd.message;
              const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
              const chatId = msg?.chat?.id !== undefined ? String(msg.chat.id) : '';
              const from = String(msg?.from?.username || msg?.from?.first_name || 'user');
              if (text && chatId && this.tgHandler) {
                const decision = this.gateTelegram(personFromTelegram(msg));
                if (decision.action === 'allow') {
                  void this.tgHandler(chatId, text, from)
                    .then((ans) => this.sendTelegramMessage(chatId, ans || 'OK'))
                    .catch(() => {});
                } else if (decision.reply) {
                  void this.sendTelegramMessage(chatId, decision.reply).catch(() => {});
                }
              }
            }
          }
        }
      } catch {
        // retry silently
      }
      if (this.tgRunning) {
        this.tgTimer = setTimeout(pollOnce, 1500);
        this.tgTimer.unref?.();
      }
    };
    this.tgTimer = setTimeout(pollOnce, 1000);
    this.tgTimer.unref?.();
  }

  stopTelegramPolling(): void {
    this.tgRunning = false;
    if (this.tgTimer) {
      clearTimeout(this.tgTimer);
      this.tgTimer = null;
    }
  }
}
