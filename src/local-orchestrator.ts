/**
 * Local orchestrator ("mini agent"): a small model that routes each user message before the main
 * model. Off by default. Any problem (not installed, starting, timeout, invalid output, slow CPU)
 * means "no plan" and the app behaves exactly as without it.
 *
 * Sources:
 *   builtin   Ministral 3 3B Instruct (Q4_K_M GGUF) run by the embedded llama.cpp server
 *   gguf      the user's own GGUF file (path on disk, or https URL downloaded once), same engine
 *   endpoint  an OpenAI-compatible server (Ollama, LM Studio, llama.cpp, vLLM...)
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_MODEL,
  EngineError,
  LlamaServer,
  checkSystem,
  downloadFile,
  installEngine,
  isGguf,
  serverBinary,
  type Progress,
  type SystemCheck,
} from './local-engine.js';
import {
  parseRouting,
  routerSystemPrompt,
  routingJsonSchema,
  type RoutingAgent,
  type RoutingContext,
  type RoutingDecision,
  type RoutingTool,
} from './orchestrator-format.js';

export type OrchestratorSource = 'builtin' | 'gguf' | 'endpoint';

export type OrchestratorConfig = {
  enabled: boolean;
  source: OrchestratorSource;
  gguf_path: string;
  gguf_url: string;
  endpoint_url: string;
  endpoint_model: string;
  timeout_ms: number;
  /** The friendly opt-in card was shown (or answered) once. */
  prompted: boolean;
};

export const DEFAULT_CONFIG: OrchestratorConfig = {
  enabled: false,
  source: 'builtin',
  gguf_path: '',
  gguf_url: '',
  endpoint_url: '',
  endpoint_model: '',
  timeout_ms: 20000,
  prompted: false,
};

export type OrchestratorState =
  | 'off'
  | 'needs_download'
  | 'downloading'
  | 'starting'
  | 'ready'
  | 'slow'
  | 'error'
  | 'unsupported';

/** Generation speed below which the CPU is considered too slow (tokens per second). */
export const MIN_TOKENS_PER_SEC = 3;
/** Consecutive timeouts before switching to "slow" (main model only). */
export const MAX_TIMEOUTS = 3;
export const IDLE_STOP_MS = 30 * 60 * 1000;
export const ENDPOINT_KEY_ID = 'local_orchestrator_endpoint_key';

/** What the orchestrator needs from a model: one constrained completion. */
export interface RouterBackend {
  complete(
    messages: Array<{ role: 'system' | 'user'; content: string }>,
    schema: Record<string, any>,
    opts: { timeoutMs: number; signal?: AbortSignal }
  ): Promise<{ text: string; tokensPerSec?: number }>;
}

/** OpenAI-compatible chat completions with response_format json_schema (llama.cpp, LM Studio, Ollama, vLLM). */
export class OpenAIRouterBackend implements RouterBackend {
  constructor(
    private baseUrl: () => string,
    private model: string,
    private apiKey: () => string | null = () => null,
    private fetchImpl: typeof fetch = fetch
  ) {}

  async complete(messages: Array<{ role: 'system' | 'user'; content: string }>, schema: Record<string, any>, opts: { timeoutMs: number; signal?: AbortSignal }) {
    const signals = [AbortSignal.timeout(opts.timeoutMs), ...(opts.signal ? [opts.signal] : [])];
    const key = this.apiKey();
    const r = await this.fetchImpl(this.baseUrl().replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model: this.model || 'router',
        messages,
        temperature: 0,
        max_tokens: 200,
        response_format: { type: 'json_schema', json_schema: { name: 'route', strict: true, schema } },
      }),
      signal: AbortSignal.any(signals),
    });
    if (!r.ok) throw new EngineError('router_http', `HTTP ${r.status}`);
    const data: any = await r.json();
    const text = String(data?.choices?.[0]?.message?.content ?? '');
    const tps = Number(data?.timings?.predicted_per_second);
    return { text, tokensPerSec: Number.isFinite(tps) && tps > 0 ? tps : undefined };
  }
}

export type RouteInput = { text: string; tools: RoutingTool[]; agents: RoutingAgent[]; ctx: RoutingContext; signal?: AbortSignal };
export type RouteResult =
  | { ok: true; decision: RoutingDecision; ms: number; source: OrchestratorSource }
  | { ok: false; reason: string; ms: number };

type Deps = {
  fetchImpl?: typeof fetch;
  /** Tests: replace the model backend (no engine, no download). */
  backend?: RouterBackend;
  system?: () => SystemCheck;
  secrets?: { get(id: string): string | null; set(id: string, v: string): void; delete(id: string): void };
};

export class LocalOrchestrator {
  readonly root: string;
  private file: string;
  config: OrchestratorConfig;
  state: OrchestratorState = 'off';
  error = '';
  progress: Progress | null = null;
  tokensPerSec: number | null = null;
  stats = { routed: 0, local_answers: 0, planned_steps: 0, escalated: 0, fallbacks: 0 };
  last: Record<string, any> | null = null;
  private timeouts = 0;
  private gen = 0;
  private server: LlamaServer;
  private job: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(stateDir: string, private deps: Deps = {}) {
    this.root = path.join(path.resolve(stateDir), 'local-ai');
    this.file = path.join(path.resolve(stateDir), 'local-orchestrator.json');
    this.config = this.load();
    this.server = new LlamaServer(this.root);
    this.refreshState();
  }

  private load(): OrchestratorConfig {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
      return sanitizeConfig({ ...DEFAULT_CONFIG, ...raw });
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.config, null, 2));
  }

  system(): SystemCheck {
    return this.deps.system ? this.deps.system() : checkSystem();
  }

  builtinModelPath(): string {
    return path.join(this.root, 'models', BUILTIN_MODEL.file);
  }

  customUrlModelPath(): string {
    const slug = this.config.gguf_url.split('/').pop()?.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'model.gguf';
    return path.join(this.root, 'models', 'custom', slug.endsWith('.gguf') ? slug : slug + '.gguf');
  }

  /** Model file the embedded engine should load ('' for the endpoint source). */
  modelPath(): string {
    if (this.config.source === 'builtin') return this.builtinModelPath();
    if (this.config.source === 'gguf') return this.config.gguf_path.trim() || (this.config.gguf_url ? this.customUrlModelPath() : '');
    return '';
  }

  private modelReady(): boolean {
    const p = this.modelPath();
    if (!p || !fs.existsSync(p)) return false;
    if (this.config.source === 'builtin') return fs.existsSync(p + '.ok');
    return isGguf(p);
  }

  private needsEngine(): boolean {
    return !this.deps.backend && this.config.source !== 'endpoint';
  }

  /** The engine cannot run here (platform/macOS version), or the built-in model is too heavy for this PC. */
  private blocked(): boolean {
    if (!this.needsEngine()) return false;
    const sys = this.system();
    if (sys.supported) return false;
    return sys.reason === 'platform' || sys.reason === 'macos_too_old' || this.config.source === 'builtin';
  }

  private refreshState(): void {
    if (this.job) return;
    if (!this.config.enabled) {
      this.state = 'off';
      return;
    }
    if (this.blocked()) {
      this.state = 'unsupported';
      return;
    }
    if (this.state === 'slow' || this.state === 'error') return;
    if (this.deps.backend || this.config.source === 'endpoint') {
      this.state = 'ready';
      return;
    }
    const engineOk = Boolean(serverBinary(this.root));
    this.state = engineOk && this.modelReady() ? (this.server.running() ? 'ready' : 'starting') : 'needs_download';
  }

  /** Public view for the settings page (never contains the endpoint key). */
  view(): Record<string, any> {
    this.refreshState();
    const builtin = this.builtinModelPath();
    return {
      config: { ...this.config },
      state: this.state,
      error: this.error,
      progress: this.progress,
      tokens_per_sec: this.tokensPerSec,
      stats: { ...this.stats },
      last: this.last,
      system: this.system(),
      builtin: {
        label: BUILTIN_MODEL.label,
        license: BUILTIN_MODEL.license,
        size: BUILTIN_MODEL.size,
        downloaded: fs.existsSync(builtin) && fs.existsSync(builtin + '.ok'),
      },
      engine_installed: Boolean(serverBinary(this.root)),
      endpoint_key_set: Boolean(this.deps.secrets?.get(ENDPOINT_KEY_ID)),
    };
  }

  /** Apply settings. Turning it on (or changing the source) prepares the model in the background. */
  update(data: Record<string, any>): Record<string, any> {
    const next = sanitizeConfig({ ...this.config, ...pick(data, Object.keys(DEFAULT_CONFIG)) });
    if (next.source === 'gguf' && next.enabled && !next.gguf_path && !next.gguf_url) throw new EngineError('gguf_missing', 'choose a GGUF file or URL');
    if (next.source === 'gguf' && next.gguf_path && !isGguf(next.gguf_path)) throw new EngineError('gguf_invalid', 'this file is not a GGUF model');
    if (next.source === 'gguf' && next.gguf_url && !/^https:\/\//i.test(next.gguf_url)) throw new EngineError('gguf_url_invalid', 'the URL must start with https://');
    if (next.source === 'endpoint' && next.enabled && !/^https?:\/\/[^\s/]+/i.test(next.endpoint_url)) throw new EngineError('endpoint_invalid', 'enter the server address, e.g. http://localhost:11434/v1');
    if ('endpoint_key' in data && this.deps.secrets) {
      const k = String(data.endpoint_key || '').trim();
      if (k) this.deps.secrets.set(ENDPOINT_KEY_ID, k);
      else this.deps.secrets.delete(ENDPOINT_KEY_ID);
    }
    const changedModel = next.source !== this.config.source || next.gguf_path !== this.config.gguf_path || next.gguf_url !== this.config.gguf_url;
    this.config = next;
    this.save();
    if (changedModel) {
      this.cancel();
      this.job = null;
      this.abort = null;
      this.gen += 1;
      this.server.stop();
      if (this.state === 'slow' || this.state === 'error') this.state = 'off';
      this.error = '';
      this.tokensPerSec = null;
    }
    if (!next.enabled) {
      this.cancel();
      this.job = null;
      this.gen += 1;
      this.server.stop();
      this.state = 'off';
    } else {
      this.prepare();
    }
    return this.view();
  }

  /** Download what is missing, start the engine and measure the speed (background, idempotent). */
  prepare(): Promise<void> {
    if (this.job) return this.job;
    if (!this.config.enabled) return Promise.resolve();
    if (this.state === 'slow' || this.state === 'error') {
      this.state = 'off';
      this.error = '';
    }
    this.timeouts = 0;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    const mine = ++this.gen;
    const set = (st: OrchestratorState) => {
      if (mine === this.gen) this.state = st;
    };
    const run = async (): Promise<void> => {
      try {
        if (this.needsEngine()) {
          if (this.blocked()) {
            set('unsupported');
            return;
          }
          let bin = serverBinary(this.root);
          if (!bin || !this.modelReady()) set('downloading');
          if (!bin) bin = await installEngine(this.root, { signal, fetchImpl: this.deps.fetchImpl, onProgress: (p) => (mine === this.gen && (this.progress = p)) });
          if (this.config.source === 'builtin') {
            await downloadFile(BUILTIN_MODEL.url, this.builtinModelPath(), {
              sha256: BUILTIN_MODEL.sha256,
              size: BUILTIN_MODEL.size,
              signal,
              fetchImpl: this.deps.fetchImpl,
              onProgress: (received, total) => mine === this.gen && (this.progress = { phase: 'model', received, total }),
            });
          } else if (!this.config.gguf_path && this.config.gguf_url) {
            const dest = this.customUrlModelPath();
            await downloadFile(this.config.gguf_url, dest, {
              signal,
              fetchImpl: this.deps.fetchImpl,
              onProgress: (received, total) => mine === this.gen && (this.progress = { phase: 'model', received, total }),
            });
            if (!isGguf(dest)) {
              fs.rmSync(dest, { force: true });
              fs.rmSync(dest + '.ok', { force: true });
              throw new EngineError('gguf_invalid', 'the downloaded file is not a GGUF model');
            }
          }
          if (mine !== this.gen) return;
          this.progress = null;
          set('starting');
          await this.server.start(bin, this.modelPath());
        }
        set('starting');
        await this.benchmark(signal, mine);
      } catch (e: any) {
        if (signal.aborted) {
          set(this.config.enabled ? 'needs_download' : 'off');
        } else {
          set('error');
          if (mine === this.gen) {
            this.error = e?.code || 'engine_error';
            this.server.stop();
          }
        }
      }
    };
    // Cleared after the job settles (also when it returns synchronously, e.g. "unsupported").
    const job = run().finally(() => {
      if (this.job === job) {
        this.progress = null;
        this.job = null;
        this.abort = null;
      }
    });
    this.job = job;
    return job;
  }

  cancel(): void {
    this.abort?.abort();
  }

  /** Remove the downloaded engine and built-in model. */
  removeDownloads(): void {
    this.cancel();
    this.server.stop();
    fs.rmSync(this.root, { recursive: true, force: true });
    this.state = this.config.enabled ? 'needs_download' : 'off';
  }

  stop(): void {
    this.cancel();
    this.server.stop();
  }

  private backend(): RouterBackend {
    if (this.deps.backend) return this.deps.backend;
    if (this.config.source === 'endpoint') {
      return new OpenAIRouterBackend(() => this.config.endpoint_url, this.config.endpoint_model, () => this.deps.secrets?.get(ENDPOINT_KEY_ID) || null, this.deps.fetchImpl);
    }
    return new OpenAIRouterBackend(() => this.server.baseUrl, 'router', () => null, this.deps.fetchImpl);
  }

  /** Warm-up call (fills the prompt cache) that also measures the generation speed. */
  private async benchmark(signal?: AbortSignal, gen = this.gen): Promise<void> {
    const t0 = Date.now();
    const tools: RoutingTool[] = [];
    const ctx = { lang: 'en', workspace: 'workspace', sandbox: true };
    const r = await this.backend().complete(
      [{ role: 'system', content: routerSystemPrompt(tools, [], ctx) }, { role: 'user', content: 'Hello!' }],
      routingJsonSchema(tools, []),
      { timeoutMs: 120000, signal }
    );
    if (gen !== this.gen) return;
    this.tokensPerSec = r.tokensPerSec ?? null;
    const slow = (r.tokensPerSec !== undefined && r.tokensPerSec < MIN_TOKENS_PER_SEC) || (r.tokensPerSec === undefined && Date.now() - t0 > 60000);
    this.state = slow ? 'slow' : 'ready';
    this.touch();
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (!this.needsEngine()) return;
    this.idleTimer = setTimeout(() => {
      if (!this.job) {
        this.server.stop();
        if (this.state === 'ready') this.state = 'starting';
      }
    }, IDLE_STOP_MS);
    this.idleTimer.unref?.();
  }

  /** True when a route call may return a plan right now. */
  active(): boolean {
    this.refreshState();
    return this.config.enabled && this.state === 'ready';
  }

  private fallback(reason: string, t0: number): RouteResult {
    this.stats.fallbacks += 1;
    this.last = { fallback: reason, at: new Date().toISOString() };
    return { ok: false, reason, ms: Date.now() - t0 };
  }

  /** Route one user message. Never throws: any problem is a fallback to the main model. */
  async route(input: RouteInput): Promise<RouteResult> {
    const t0 = Date.now();
    if (!this.config.enabled) return { ok: false, reason: 'off', ms: 0 };
    this.refreshState();
    if (this.needsEngine() && this.state === 'starting' && !this.server.running() && !this.job) {
      void this.prepare(); // restarted after being idle: this turn uses the main model
      return this.fallback('starting', t0);
    }
    if (this.state !== 'ready') return this.fallback(this.state, t0);
    this.touch();
    try {
      const sys = routerSystemPrompt(input.tools, input.agents, input.ctx);
      const r = await this.backend().complete(
        [{ role: 'system', content: sys }, { role: 'user', content: input.text }],
        routingJsonSchema(input.tools, input.agents),
        { timeoutMs: this.config.timeout_ms, signal: input.signal }
      );
      this.timeouts = 0;
      if (r.tokensPerSec) this.tokensPerSec = r.tokensPerSec;
      const parsed = parseRouting(r.text, input.tools, input.agents);
      if (!parsed.ok) return this.fallback('invalid_output', t0);
      const d = parsed.decision;
      this.stats.routed += 1;
      if (d.route === 'answer') this.stats.local_answers += 1;
      else if (d.route === 'escalate') this.stats.escalated += 1;
      else this.stats.planned_steps += 1;
      const ms = Date.now() - t0;
      this.last = { route: d.route, ...(d.route === 'tool' ? { tool: d.tool } : {}), ...(d.route === 'agent' ? { agent: d.agent } : {}), ms, at: new Date().toISOString() };
      return { ok: true, decision: d, ms, source: this.config.source };
    } catch (e: any) {
      if (input.signal?.aborted) return { ok: false, reason: 'cancelled', ms: Date.now() - t0 };
      const timeout = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      if (timeout) {
        this.timeouts += 1;
        if (this.timeouts >= MAX_TIMEOUTS) this.state = 'slow';
        return this.fallback('timeout', t0);
      }
      if (this.needsEngine() && !this.server.running()) {
        this.state = 'error';
        this.error = 'engine_crashed';
      }
      return this.fallback('engine_error', t0);
    }
  }
}

function pick(obj: Record<string, any>, keys: string[]): Record<string, any> {
  return Object.fromEntries(Object.entries(obj || {}).filter(([k]) => keys.includes(k)));
}

export function sanitizeConfig(raw: Record<string, any>): OrchestratorConfig {
  const source: OrchestratorSource = ['builtin', 'gguf', 'endpoint'].includes(raw.source) ? raw.source : 'builtin';
  const str = (v: any, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const t = Number(raw.timeout_ms);
  return {
    enabled: raw.enabled === true,
    source,
    gguf_path: str(raw.gguf_path),
    gguf_url: str(raw.gguf_url),
    endpoint_url: str(raw.endpoint_url),
    endpoint_model: str(raw.endpoint_model, 200),
    timeout_ms: Number.isFinite(t) ? Math.min(60000, Math.max(3000, Math.round(t))) : DEFAULT_CONFIG.timeout_ms,
    prompted: raw.prompted === true,
  };
}
