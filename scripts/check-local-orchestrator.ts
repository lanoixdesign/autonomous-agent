/** Local orchestrator checks with a mocked engine: system checks, download (resume + SHA-256), routing, fallbacks, agent plans. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../src/agent.ts';
import { BUILTIN_MODEL, ENGINE_ASSETS, checkSystem, downloadFile, isGguf } from '../src/local-engine.ts';
import { DEFAULT_CONFIG, ENDPOINT_KEY_ID, LocalOrchestrator, MAX_TIMEOUTS, sanitizeConfig, type RouterBackend } from '../src/local-orchestrator.ts';
import { Permissions } from '../src/permissions.ts';
import type { LLMBackend, LLMReply } from '../src/llm.ts';
import type { ChatMessage } from '../src/types.ts';

let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'local-orch-'));
const GB = 1024 ** 3;

// ---- system checks ----
const sys = (o: Parameters<typeof checkSystem>[0]) => checkSystem({ cpus: 8, ram: 16 * GB, ...o });
assert(sys({ platform: 'darwin', arch: 'arm64', darwinRelease: '24.1.0' }).supported, 'macOS 15 arm64 ok');
assert(sys({ platform: 'darwin', arch: 'x64', darwinRelease: '22.4.0' }).supported, 'macOS 13.3 Intel ok');
assert(sys({ platform: 'darwin', arch: 'x64', darwinRelease: '22.3.0' }).reason === 'macos_too_old', 'macOS 13.2 too old');
assert(sys({ platform: 'darwin', arch: 'x64', darwinRelease: '20.6.0' }).reason === 'macos_too_old', 'Big Sur too old');
assert(sys({ platform: 'win32', arch: 'x64' }).supported, 'Windows x64 ok');
assert(sys({ platform: 'win32', arch: 'x64', ram: 4 * GB }).reason === 'low_memory', '4 GB RAM is too little');
assert(sys({ platform: 'linux', arch: 'x64', cpus: 2 }).reason === 'few_cpus', '2 CPUs is too few');
assert(sys({ platform: 'freebsd', arch: 'x64' }).reason === 'platform', 'unknown platform');
for (const k of ['darwin-arm64', 'darwin-x64', 'win32-x64']) {
  assert(/^[0-9a-f]{64}$/.test(ENGINE_ASSETS[k]?.sha256 || ''), `engine asset pinned for ${k}`);
}
assert(BUILTIN_MODEL.url.includes('/resolve/') && /^[0-9a-f]{64}$/.test(BUILTIN_MODEL.sha256) && BUILTIN_MODEL.license === 'Apache-2.0', 'built-in model pinned');

// ---- download: progress, resume, checksum ----
const payload = Buffer.concat([Buffer.from('GGUF'), crypto.randomBytes(200_000)]);
const sha = crypto.createHash('sha256').update(payload).digest('hex');
let lastRange: string | null = null;
let honorRange = true;
const fakeFetch = (async (_url: any, init: any = {}) => {
  const range = init?.headers?.Range || null;
  lastRange = range;
  if (range && honorRange) {
    const from = Number(/bytes=(\d+)-/.exec(range)![1]);
    return new Response(payload.subarray(from), { status: 206, headers: { 'content-length': String(payload.length - from) } });
  }
  return new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } });
}) as typeof fetch;

const dest = path.join(tmp, 'dl', 'model.gguf');
let progressCalls = 0;
await downloadFile('https://x/model.gguf', dest, { sha256: sha, size: payload.length, fetchImpl: fakeFetch, onProgress: () => progressCalls++ });
assert(fs.readFileSync(dest).equals(payload) && fs.existsSync(dest + '.ok') && progressCalls > 0, 'download + progress + .ok marker');
assert(isGguf(dest), 'GGUF magic detected');
lastRange = 'unchanged';
await downloadFile('https://x/model.gguf', dest, { sha256: sha, size: payload.length, fetchImpl: fakeFetch });
assert(lastRange === 'unchanged', 'a finished download is not fetched again');

const dest2 = path.join(tmp, 'dl', 'resume.gguf');
fs.writeFileSync(dest2 + '.part', payload.subarray(0, 50_000));
await downloadFile('https://x/model.gguf', dest2, { sha256: sha, size: payload.length, fetchImpl: fakeFetch });
assert(lastRange === 'bytes=50000-' && fs.readFileSync(dest2).equals(payload), 'resume with an HTTP Range request');

const dest3 = path.join(tmp, 'dl', 'norange.gguf');
fs.writeFileSync(dest3 + '.part', payload.subarray(0, 50_000));
honorRange = false;
await downloadFile('https://x/model.gguf', dest3, { sha256: sha, size: payload.length, fetchImpl: fakeFetch });
assert(fs.readFileSync(dest3).equals(payload), 'restart from zero when the server ignores Range');
honorRange = true;

const dest4 = path.join(tmp, 'dl', 'bad.gguf');
let code = '';
try {
  await downloadFile('https://x/model.gguf', dest4, { sha256: '0'.repeat(64), size: payload.length, fetchImpl: fakeFetch });
} catch (e: any) {
  code = e.code;
}
assert(code === 'checksum_mismatch' && !fs.existsSync(dest4) && !fs.existsSync(dest4 + '.part'), 'checksum mismatch removes the file');

// ---- orchestrator with a mocked engine ----
class MockBackend implements RouterBackend {
  replies: Array<string | Error> = [];
  tps = 20;
  calls = 0;
  async complete() {
    this.calls += 1;
    const r = this.replies.shift() ?? '{"route":"escalate","reason":"unsure"}';
    if (r instanceof Error) throw r;
    return { text: r, tokensPerSec: this.tps };
  }
}
const secrets = new Map<string, string>();
const secretStore = { get: (k: string) => secrets.get(k) ?? null, set: (k: string, v: string) => void secrets.set(k, v), delete: (k: string) => void secrets.delete(k) };
const okSystem = () => checkSystem({ platform: 'linux', arch: 'x64', cpus: 8, ram: 16 * GB });
const backend = new MockBackend();
const stateDir = path.join(tmp, 'state');
const orch = new LocalOrchestrator(stateDir, { backend, system: okSystem, secrets: secretStore });
assert(orch.config.enabled === false && orch.view().state === 'off', 'off by default');
assert(!fs.existsSync(path.join(stateDir, 'local-ai')), 'nothing is downloaded while off');
const tools = [{ name: 'web_search', description: 'Search the web.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }];
const agents = [{ name: 'Chercheur', role: 'Recherches.' }];
const ctx = { lang: 'fr', workspace: '/w', sandbox: true };
const off = await orch.route({ text: 'Salut', tools, agents, ctx });
assert(!off.ok && off.reason === 'off' && backend.calls === 0, 'off: no model call, main model path');

orch.update({ enabled: true, source: 'builtin', endpoint_key: 'secret-123' });
await orch.prepare();
const v = orch.view();
assert(v.state === 'ready' && v.tokens_per_sec === 20, 'ready after warm-up');
assert(!JSON.stringify(v).includes('secret-123') && v.endpoint_key_set === true && secrets.get(ENDPOINT_KEY_ID) === 'secret-123', 'endpoint key stored as a secret, never shown');
assert(JSON.parse(fs.readFileSync(path.join(stateDir, 'local-orchestrator.json'), 'utf-8')).enabled === true, 'config saved');

backend.replies.push('{"route":"answer","answer":"Salut ! Je suis là."}');
let r = await orch.route({ text: 'Salut', tools, agents, ctx });
assert(r.ok && r.decision.route === 'answer', 'answer route');
backend.replies.push('{"route":"tool","tool":"web_search","arguments":{"query":"météo Lyon"}}');
r = await orch.route({ text: 'Météo Lyon ?', tools, agents, ctx });
assert(r.ok && r.decision.route === 'tool' && r.decision.tool === 'web_search', 'tool route');
backend.replies.push('{"route":"agent","agent":"Chercheur","task":"Trouver 3 articles."}');
r = await orch.route({ text: 'Demande au chercheur', tools, agents, ctx });
assert(r.ok && r.decision.route === 'agent', 'agent route');
backend.replies.push('{"route":"tool","tool":"shell","arguments":{"command":"rm -rf /"}}');
r = await orch.route({ text: 'x', tools, agents, ctx });
assert(!r.ok && r.reason === 'invalid_output', 'a tool that was not offered falls back');
backend.replies.push('not json at all');
r = await orch.route({ text: 'x', tools, agents, ctx });
assert(!r.ok && r.reason === 'invalid_output', 'invalid output falls back');
backend.replies.push(new Error('boom'));
r = await orch.route({ text: 'x', tools, agents, ctx });
assert(!r.ok && r.reason === 'engine_error' && orch.view().state === 'ready', 'engine error falls back');
for (let i = 0; i < MAX_TIMEOUTS; i++) {
  const e = new Error('timeout');
  e.name = 'TimeoutError';
  backend.replies.push(e);
  r = await orch.route({ text: 'x', tools, agents, ctx });
  assert(!r.ok && r.reason === 'timeout', 'timeout falls back');
}
assert(orch.view().state === 'slow', `${MAX_TIMEOUTS} timeouts in a row -> slow (main model only)`);
r = await orch.route({ text: 'x', tools, agents, ctx });
assert(!r.ok && r.reason === 'slow', 'slow: no more model calls');
const st = orch.view().stats;
assert(st.local_answers === 1 && st.planned_steps === 2 && st.fallbacks >= 6, 'stats are counted');

backend.tps = 1;
await orch.prepare();
assert(orch.view().state === 'slow', 'slow CPU detected at warm-up (1 token/s)');
backend.tps = 20;
await orch.prepare();
assert(orch.view().state === 'ready', 'a new test brings it back when the CPU is fast enough');

const weak = new LocalOrchestrator(path.join(tmp, 'weak'), { system: () => checkSystem({ platform: 'win32', arch: 'x64', cpus: 8, ram: 4 * GB }) });
weak.update({ enabled: true });
assert(weak.view().state === 'unsupported', 'built-in model refused with 4 GB RAM');
const oldMac = new LocalOrchestrator(path.join(tmp, 'mac'), { system: () => checkSystem({ platform: 'darwin', arch: 'x64', cpus: 8, ram: 16 * GB, darwinRelease: '20.6.0' }) });
let gerr = '';
try {
  oldMac.update({ enabled: true, source: 'gguf', gguf_path: dest });
} catch (e: any) {
  gerr = e.code;
}
assert(!gerr && oldMac.view().state === 'unsupported', 'embedded engine unavailable on macOS < 13.3 even with a custom GGUF');
oldMac.update({ enabled: true, source: 'endpoint', endpoint_url: 'http://localhost:11434/v1', endpoint_model: 'qwen' });
assert(oldMac.view().state !== 'unsupported', 'an OpenAI-compatible endpoint works on any Mac');

let ecode = '';
try {
  orch.update({ enabled: true, source: 'gguf', gguf_path: path.join(tmp, 'dl', 'missing.gguf') });
} catch (e: any) {
  ecode = e.code;
}
assert(ecode === 'gguf_invalid', 'a non-GGUF file is refused');
try {
  orch.update({ enabled: true, source: 'endpoint', endpoint_url: 'localhost' });
} catch (e: any) {
  ecode = e.code;
}
assert(ecode === 'endpoint_invalid', 'an endpoint without http(s):// is refused');
assert(sanitizeConfig({ timeout_ms: 1, source: 'evil', enabled: 'yes' }).timeout_ms === 3000, 'timeout clamped');
assert(sanitizeConfig({ source: 'evil', enabled: 'yes' }).source === 'builtin' && sanitizeConfig({ enabled: 'yes' }).enabled === false, 'config sanitized');
assert(DEFAULT_CONFIG.enabled === false, 'default is off');
orch.update({ enabled: false });
assert(orch.view().state === 'off', 'turning it off');
orch.stop();

// ---- agent plans ----
class RecLLM implements LLMBackend {
  model = 'rec';
  seen: ChatMessage[][] = [];
  async chat(messages: ChatMessage[]): Promise<LLMReply> {
    this.seen.push(JSON.parse(JSON.stringify(messages)));
    return { message: { role: 'assistant', content: 'final from main model' }, prompt_tokens: 1, completion_tokens: 1, cost: 0 };
  }
}
let executed: any = null;
const makeAgent = (llm: RecLLM) =>
  new Agent({
    llm,
    tools: [{ name: 'read_file', description: 'Read a file.', category: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }, execute: async (_c, a) => { executed = a; return 'hello file'; } }],
    permissions: Permissions.load(null, false),
    auditRecord: () => {},
    ctx: { workspace: tmp, denyPaths: [], pathDeny: [], sandboxOn: () => true, maxOutput: 6000, shellTimeout: 30, skills: { index: () => '' }, memory: { context: () => '' } } as any,
    confirm: async () => true,
    swarm: null,
  });
const llm1 = new RecLLM();
const res1 = await makeAgent(llm1).run('Salut', { plan: { answer: 'Salut ! Comment je peux t’aider ?' } });
assert(res1.answer.startsWith('Salut !') && llm1.seen.length === 0, 'answer plan: no main-model call');
const llm2 = new RecLLM();
const res2 = await makeAgent(llm2).run('Lis notes.txt', { plan: { call: { name: 'read_file', arguments: { path: 'notes.txt' } } } });
const hist = llm2.seen[0] || [];
const toolMsg = hist.find((m) => m.role === 'tool');
const callMsg = hist.find((m) => m.role === 'assistant' && m.tool_calls?.length);
assert(executed?.path === 'notes.txt' && toolMsg?.content === 'hello file', 'tool plan: executed through the normal tool path');
assert(/^[A-Za-z0-9]{9}$/.test(callMsg?.tool_calls?.[0]?.id || '') && callMsg?.tool_calls?.[0]?.id === toolMsg?.tool_call_id, 'tool plan: 9-char call id linked to the result');
assert(res2.answer === 'final from main model' && res2.tool_calls === 1, 'tool plan: the main model writes the final answer');
const llm3 = new RecLLM();
executed = null;
await makeAgent(llm3).run('x', { plan: { call: { name: 'shell', arguments: { command: 'ls' } } } });
assert(executed === null && !(llm3.seen[0] || []).some((m) => m.role === 'tool'), 'a plan for a tool the agent does not have is ignored');
const llm4 = new RecLLM();
await makeAgent(llm4).run('x');
assert(llm4.seen[0].length === 2 && llm4.seen[0][1].role === 'user', 'without a plan the history is unchanged');

// UI: the Settings section and chat banner exist, and every lo.* text is translated in both languages ("tu" in French).
const assets = JSON.parse(fs.readFileSync(path.join(import.meta.dir, '../src/ui/assets.json'), 'utf8'));
const settingsPage: string = assets.pages.settings;
const chatPage: string = assets.pages.chat;
assert(settingsPage.includes('id="localai"') && settingsPage.includes('href="#localai"'), 'settings: local mini-AI section + nav link');
assert(chatPage.includes('id="lobanner"'), 'chat: opt-in banner');
const loKeys = (lang: string) => Object.keys(assets.i18n[lang]).filter((k) => k.startsWith('lo.')).sort();
assert(loKeys('en').length >= 40 && JSON.stringify(loKeys('en')) === JSON.stringify(loKeys('fr')), 'lo.* keys: same set in EN and FR');
for (const k of loKeys('fr')) {
  assert(String(assets.i18n.fr[k]).trim() && String(assets.i18n.en[k]).trim(), `lo.* text not empty: ${k}`);
  assert(!/\b(vous|votre|vos)\b/i.test(assets.i18n.fr[k]), `French uses "tu": ${k}`);
}
for (const m of (settingsPage + chatPage).matchAll(/["'](lo\.[A-Za-z0-9_.]+)["']/g)) {
  const k = m[1].replace(/\.$/, '');
  assert(k in assets.i18n.en || loKeys('en').some((x) => x.startsWith(k + '.')), `used key is defined: ${k}`);
}

const STATES = ['off', 'needs_download', 'downloading', 'starting', 'ready', 'slow', 'error'];
for (const st of STATES) assert(`lo.st.${st}` in assets.i18n.en, `status text for state ${st}`);
for (const r of ['platform', 'macos_too_old', 'low_memory', 'few_cpus']) assert(`lo.st.unsupported.${r}` in assets.i18n.en, `status text for unsupported/${r}`);
for (const r of [...STATES, 'unsupported', 'invalid_output', 'timeout', 'engine_error', 'file_exists', 'cancelled']) {
  if (r !== 'ready') assert(`lo.why.${r}` in assets.i18n.en, `fallback reason text: ${r}`);
}
for (const r of ['answer', 'tool', 'agent', 'escalate']) assert(`lo.route.${r}` in assets.i18n.en && `lo.try.${r}` in assets.i18n.en, `route text: ${r}`);

fs.rmSync(tmp, { recursive: true, force: true });
if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('local orchestrator checks passed');
