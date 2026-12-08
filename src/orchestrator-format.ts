/**
 * Routing format of the local orchestrator ("mini agent").
 *
 * For each user turn the small local model returns ONE JSON object:
 *   {"route":"answer","answer":"..."}                      small talk / simple question
 *   {"route":"tool","tool":"<name>","arguments":{...}}      a clear first tool step
 *   {"route":"agent","agent":"<name>","task":"..."}         one of the user's agents fits
 *   {"route":"escalate","reason":"complex|unsure|missing_tool"}
 *
 * The same prompt and JSON schema are exported to orchestrator/tools.json for the training kit,
 * so the dataset, the evaluation and the app never drift apart.
 */

export const ROUTING_FORMAT_VERSION = 1;
export const ESCALATE_REASONS = ['complex', 'unsure', 'missing_tool'] as const;
export const MAX_ANSWER_CHARS = 400;
export const MAX_TASK_CHARS = 300;

export type RoutingTool = { name: string; description: string; parameters: Record<string, any> };
export type RoutingAgent = { name: string; role?: string };
export type RoutingContext = { lang: string; workspace: string; sandbox: boolean };

export type RoutingDecision =
  | { route: 'answer'; answer: string }
  | { route: 'tool'; tool: string; arguments: Record<string, any> }
  | { route: 'agent'; agent: string; task: string }
  | { route: 'escalate'; reason: (typeof ESCALATE_REASONS)[number] };

export const ROUTER_PROMPT_TEMPLATE = `You are the router of Autonomous Agent, a calm assistant app for beginners.
Read the user's message and reply with ONE JSON object, nothing else:
- {"route":"answer","answer":"..."} only for greetings, thanks, small talk and simple timeless questions you can answer yourself in 1 to 3 short sentences. Answer in the language of the user's message, warm and simple.{tu_rule}
- {"route":"tool","tool":"<name>","arguments":{...}} when a tool below is clearly the FIRST step, even if more steps follow. Fill the arguments from the message; for a new file, pick a short lowercase file name.
- {"route":"agent","agent":"<name>","task":"..."} when the user asks for one of their agents below, or the request clearly matches its job. Write the task in one short sentence.
- {"route":"escalate","reason":"complex"|"unsure"|"missing_tool"} when no first step is obvious, when you are not sure, or when the needed tool is not listed.
For anything that changes over time (weather, news, prices, opening hours) use web_search if it is listed. Never invent facts about the user's files.
Never write long texts or documents yourself (presentations, reports, .pptx, .docx, .pdf, .xlsx): escalate with "complex".
Context: lang={lang} workspace={workspace} sandbox={sandbox}
Tools:
{tools}
Agents:
{agents}`;

/**
 * Tools the router may pick as a first step. The others (documents with many sections, shell,
 * browser clicks, messages to other people, API calls...) need the main model: the router escalates.
 */
export const ROUTER_TOOL_NAMES = [
  'read_file', 'list_files', 'search_files', 'write_file', 'office_read',
  'web_search', 'web_fetch', 'browser_navigate',
  'memory_write', 'memory_recall', 'memory_forget',
  'list_skills', 'todo_read', 'todo_add', 'brick_list',
  'image_generate', 'audio_transcribe', 'mcp_list',
] as const;

export const TU_RULE: Record<'fr' | 'en', string> = {
  fr: ' In French, use "tu".',
  en: '',
};

function firstSentence(s: unknown, max: number): string {
  const text = String(s || '').replace(/\s+/g, ' ').trim();
  const first = text.split(/(?<=[.!?])\s/)[0] || text;
  return first.length > max ? first.slice(0, max - 1).trimEnd() + '…' : first;
}

/** One line per tool in the router prompt: "- name: first sentence of the description". */
export function toolLine(t: RoutingTool): string {
  return `- ${t.name}: ${firstSentence(t.description, 100)}`;
}

export function agentLine(a: RoutingAgent): string {
  const role = firstSentence(a.role || '', 120);
  return `- ${String(a.name || '').trim()}: ${role || 'general helper'}`;
}

export function normLang(lang: string): 'fr' | 'en' {
  return String(lang || '').toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

export function workspaceLabel(workspace: string): string {
  const parts = String(workspace || '').split(/[\\/]+/).filter(Boolean);
  return (parts[parts.length - 1] || 'workspace').replace(/\s+/g, '_').slice(0, 60);
}

export function routerSystemPrompt(tools: RoutingTool[], agents: RoutingAgent[], ctx: RoutingContext): string {
  const lang = normLang(ctx.lang);
  // Function replacers: a "$" in a description or an agent role must stay literal.
  return ROUTER_PROMPT_TEMPLATE
    .replace('{tu_rule}', () => TU_RULE[lang])
    .replace('{lang}', () => lang)
    .replace('{workspace}', () => workspaceLabel(ctx.workspace))
    .replace('{sandbox}', () => (ctx.sandbox ? 'on' : 'off'))
    .replace('{tools}', () => (tools.length ? tools.map(toolLine).join('\n') : '(none)'))
    .replace('{agents}', () => (agents.length ? agents.map(agentLine).join('\n') : '(none)'));
}

/** Close an object schema so the grammar never adds unknown keys (nested too). */
function closeSchema(schema: any): any {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const out: any = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'description') continue;
    if (k === 'properties' && v && typeof v === 'object') {
      out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, closeSchema(pv)]));
    } else if (k === 'items') {
      out.items = closeSchema(v);
    } else {
      out[k] = v;
    }
  }
  const types = Array.isArray(out.type) ? out.type : [out.type];
  if (types.length === 1 && types[0] === 'object' && out.properties) out.additionalProperties = false;
  return out;
}

/**
 * JSON schema for llama.cpp's grammar-constrained output (response_format json_schema).
 * One variant per available tool, so tool arguments follow the real schema by construction.
 */
export function routingJsonSchema(tools: RoutingTool[], agents: RoutingAgent[]): Record<string, any> {
  const variants: any[] = [
    {
      type: 'object',
      properties: { route: { const: 'answer' }, answer: { type: 'string', minLength: 1, maxLength: MAX_ANSWER_CHARS } },
      required: ['route', 'answer'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: { route: { const: 'escalate' }, reason: { type: 'string', enum: [...ESCALATE_REASONS] } },
      required: ['route', 'reason'],
      additionalProperties: false,
    },
  ];
  const names = agents.map((a) => String(a.name || '').trim()).filter(Boolean);
  if (names.length) {
    variants.push({
      type: 'object',
      properties: {
        route: { const: 'agent' },
        agent: { type: 'string', enum: names },
        task: { type: 'string', minLength: 1, maxLength: MAX_TASK_CHARS },
      },
      required: ['route', 'agent', 'task'],
      additionalProperties: false,
    });
  }
  for (const t of tools) {
    variants.push({
      type: 'object',
      properties: { route: { const: 'tool' }, tool: { const: t.name }, arguments: closeSchema(t.parameters) },
      required: ['route', 'tool', 'arguments'],
      additionalProperties: false,
    });
  }
  return { anyOf: variants };
}

// ---- validation against the real tool schemas ----

function typeOk(value: any, t: any): boolean {
  if (Array.isArray(t)) return t.some((x) => typeOk(value, x));
  switch (t) {
    case 'string': return typeof value === 'string';
    case 'integer': return Number.isInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return !!value && typeof value === 'object' && !Array.isArray(value);
    case 'null': return value === null;
    default: return true;
  }
}

/** Minimal JSON-schema check for the subset used by the app's tools. Returns problems (empty = ok). */
export function schemaErrors(value: any, schema: any, path = '$'): string[] {
  if (!schema || typeof schema !== 'object') return [];
  if (schema.type !== undefined && !typeOk(value, schema.type)) return [`${path}: expected ${JSON.stringify(schema.type)}`];
  const errs: string[] = [];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) errs.push(`${path}: not one of ${schema.enum.join(', ')}`);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const props = schema.properties || {};
    for (const r of schema.required || []) if (!(r in value)) errs.push(`${path}: missing ${r}`);
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties && !(k in props)) errs.push(`${path}: unknown ${k}`);
      else if (k in props) errs.push(...schemaErrors(v, props[k], `${path}.${k}`));
    }
  }
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => errs.push(...schemaErrors(v, schema.items, `${path}[${i}]`)));
  return errs;
}

function extractJson(text: string): any {
  const s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(s);
  } catch {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
    throw new Error('not JSON');
  }
}

export type RoutingParse = { ok: true; decision: RoutingDecision } | { ok: false; error: string };

/** Parse and validate the model output. Anything unexpected is an error (the app then falls back). */
export function parseRouting(text: string, tools: RoutingTool[], agents: RoutingAgent[]): RoutingParse {
  let obj: any;
  try {
    obj = extractJson(text);
  } catch {
    return { ok: false, error: 'not_json' };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'not_object' };
  const keys = Object.keys(obj).sort().join(',');
  switch (obj.route) {
    case 'answer': {
      const answer = typeof obj.answer === 'string' ? obj.answer.trim() : '';
      if (keys !== 'answer,route' || !answer) return { ok: false, error: 'bad_answer' };
      if (answer.length > MAX_ANSWER_CHARS) return { ok: false, error: 'answer_too_long' };
      return { ok: true, decision: { route: 'answer', answer } };
    }
    case 'escalate':
      if (keys !== 'reason,route' || !ESCALATE_REASONS.includes(obj.reason)) return { ok: false, error: 'bad_escalate' };
      return { ok: true, decision: { route: 'escalate', reason: obj.reason } };
    case 'agent': {
      const name = String(obj.agent || '').trim();
      const task = typeof obj.task === 'string' ? obj.task.trim() : '';
      if (keys !== 'agent,route,task' || !task || task.length > MAX_TASK_CHARS) return { ok: false, error: 'bad_agent' };
      const hit = agents.find((a) => String(a.name || '').trim().toLowerCase() === name.toLowerCase());
      if (!hit) return { ok: false, error: 'unknown_agent' };
      return { ok: true, decision: { route: 'agent', agent: String(hit.name).trim(), task } };
    }
    case 'tool': {
      if (keys !== 'arguments,route,tool') return { ok: false, error: 'bad_tool' };
      const tool = tools.find((t) => t.name === obj.tool);
      if (!tool) return { ok: false, error: 'unknown_tool' };
      const args = obj.arguments;
      if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, error: 'bad_arguments' };
      const errs = schemaErrors(args, tool.parameters);
      if (errs.length) return { ok: false, error: 'invalid_arguments: ' + errs.slice(0, 3).join('; ') };
      return { ok: true, decision: { route: 'tool', tool: tool.name, arguments: args } };
    }
    default:
      return { ok: false, error: 'unknown_route' };
  }
}
