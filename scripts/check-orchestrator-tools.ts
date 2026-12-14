import { existsSync, readFileSync } from 'node:fs';
import {
  parseRouting,
  routerSystemPrompt,
  routingJsonSchema,
  schemaErrors,
  workspaceLabel,
  type RoutingAgent,
} from '../src/orchestrator-format.ts';
import { TOOLS_JSON_PATH, buildToolsExport, renderToolsJson } from './orchestrator-tools-lib.ts';

let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}

// ---- export of the 47 real tools (46 + video_addon) + drift check ----
const data = buildToolsExport();
const names = data.tools.map((t) => t.name);
assert(new Set(names).size === names.length, 'tool names are unique');
assert(data.tool_count === 47, `47 tools exported (got ${data.tool_count})`);
for (const n of ['read_file', 'web_search', 'pptx_create', 'telegram_send', 'spawn_agent', 'handoff', 'ask_agent', 'create_agent']) {
  assert(names.includes(n), `export includes ${n}`);
}
assert(!names.includes('idc_commit'), 'idc_commit is not exported');
for (const t of data.tools) {
  const p = t.parameters || {};
  assert(p.type === 'object', `${t.name}: parameters is an object schema`);
  for (const r of p.required || []) assert(r in (p.properties || {}), `${t.name}: required "${r}" is a property`);
  assert(t.router_line.startsWith(`- ${t.name}: `) && t.router_line.length <= 120, `${t.name}: short router line`);
}
assert(existsSync(TOOLS_JSON_PATH), 'orchestrator/tools.json exists (run: bun run orchestrator:tools)');
if (existsSync(TOOLS_JSON_PATH)) {
  assert(readFileSync(TOOLS_JSON_PATH, 'utf-8') === renderToolsJson(), 'orchestrator/tools.json matches the code (run: bun run orchestrator:tools)');
}

for (const n of data.routing.router_tools) assert(names.includes(n), `router tool ${n} is a real tool`);
assert(data.routing.example.prompt.includes('workspace=Mes_documents'), 'export carries a rendered example prompt for the Python parity test');

// ---- prompt ----
const tools = data.tools;
const agents: RoutingAgent[] = [{ name: 'Chercheur', role: 'Fait des recherches sur le web. Toujours poli.' }];
assert(workspaceLabel('/home/marie/AutonomousAgent/') === 'AutonomousAgent', 'workspace label keeps the folder name');
assert(workspaceLabel('C:\\Users\\Jo\\Mes documents') === 'Mes_documents', 'workspace label handles Windows paths');
const prompt = routerSystemPrompt(tools.slice(0, 2), agents, { lang: 'fr-FR', workspace: '/x/Espace', sandbox: true });
assert(prompt.includes('Context: lang=fr workspace=Espace sandbox=on'), 'prompt carries the context line');
assert(prompt.includes('In French, use "tu".'), 'French prompt asks for "tu"');
assert(prompt.includes('- Chercheur: Fait des recherches sur le web.'), 'prompt lists agents with their first sentence');
assert(!/\{(tools|agents|lang|workspace|sandbox|tu_rule)\}/.test(prompt), 'no placeholder left');
const promptEn = routerSystemPrompt([], [], { lang: 'en', workspace: '', sandbox: false });
assert(promptEn.includes('Tools:\n(none)\nAgents:\n(none)') && !promptEn.includes('"tu"'), 'empty lists and English prompt');

assert(routerSystemPrompt([], [{ name: 'Prix', role: "Calcule $& et $' en euros." }], { lang: 'en', workspace: '', sandbox: false }).includes("- Prix: Calcule $& et $' en euros."), 'dollar signs stay literal');

// ---- JSON schema used for grammar-constrained output ----
const schema = routingJsonSchema(tools, agents);
assert(schema.anyOf.length === tools.length + 3, 'one schema variant per tool + answer/escalate/agent');
assert(routingJsonSchema(tools, []).anyOf.length === tools.length + 2, 'no agent variant without agents');
const wf = schema.anyOf.find((v: any) => v.properties?.tool?.const === 'write_file');
assert(wf && wf.properties.arguments.additionalProperties === false, 'tool arguments are closed objects');
const hasDescription = (s: any): boolean =>
  !!s && typeof s === 'object' &&
  (typeof s.description === 'string' ||
    Object.entries(s).some(([k, v]) => (k === 'properties' ? Object.values(v as any).some(hasDescription) : hasDescription(v))));
assert(!hasDescription(schema), 'descriptions are stripped from the grammar schema');

// ---- parser / validator ----
const ok = (text: string, route: string) => {
  const r = parseRouting(text, tools, agents);
  assert(r.ok && r.decision.route === route, `parses ${route}: ${text}`);
  return r;
};
const bad = (text: string, error: string) => {
  const r = parseRouting(text, tools, agents);
  assert(!r.ok && r.error.startsWith(error), `rejects (${error}): ${text} -> ${JSON.stringify(r)}`);
};
ok('{"route":"answer","answer":"Salut ! Comment je peux t\'aider ?"}', 'answer');
ok('```json\n{"route":"escalate","reason":"complex"}\n```', 'escalate');
const ag = ok('{"route":"agent","agent":"chercheur","task":"Trouve 3 articles sur le compost"}', 'agent');
assert(ag.ok && ag.decision.route === 'agent' && ag.decision.agent === 'Chercheur', 'agent name is normalized');
ok('{"route":"tool","tool":"web_search","arguments":{"query":"météo Lyon"}}', 'tool');
ok('{"route":"tool","tool":"write_file","arguments":{"path":"notes.md","content":"# Notes"}}', 'tool');
bad('bonjour', 'not_json');
bad('[1,2]', 'not_object');
bad('{"route":"answer","answer":""}', 'bad_answer');
bad('{"route":"answer","answer":"x","extra":1}', 'bad_answer');
bad(JSON.stringify({ route: 'answer', answer: 'x'.repeat(401) }), 'answer_too_long');
bad(JSON.stringify({ route: 'agent', agent: 'Chercheur', task: 'x'.repeat(301) }), 'bad_agent');
bad('{"route":"escalate","reason":"bored"}', 'bad_escalate');
bad('{"route":"agent","agent":"Inconnu","task":"x"}', 'unknown_agent');
bad('{"route":"tool","tool":"rm_rf","arguments":{}}', 'unknown_tool');
bad('{"route":"tool","tool":"idc_commit","arguments":{}}', 'unknown_tool');
bad('{"route":"tool","tool":"web_search","arguments":{}}', 'invalid_arguments');
bad('{"route":"tool","tool":"web_search","arguments":{"query":3}}', 'invalid_arguments');
bad('{"route":"tool","tool":"web_search","arguments":{"query":"x","bogus":true}}', 'invalid_arguments');
bad('{"route":"tool","tool":"web_search","arguments":[]}', 'bad_arguments');
bad('{"route":"fly"}', 'unknown_route');
assert(parseRouting('{"route":"tool","tool":"web_search","arguments":{"query":"x"}}', tools.filter((t) => t.name !== 'web_search'), agents).ok === false, 'tools not offered this turn are rejected');
assert(schemaErrors(['a', 1], { type: 'array', items: { type: 'string' } }).length === 1, 'array items are checked');
assert(schemaErrors(2.5, { type: 'integer' }).length === 1, 'integers are checked');

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('orchestrator tools + routing checks passed');
