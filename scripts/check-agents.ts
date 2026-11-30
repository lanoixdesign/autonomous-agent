import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AgentError,
  AgentRegistry,
  MAIN_AGENT_ID,
  DEFAULT_EYES,
  DEFAULT_MAIN_COLOR,
  defaultAgentName,
  normalizeTools,
} from '../src/agent-registry.ts';
import { knownToolNames, toolsForAllowlist } from '../src/tools.ts';

let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}

function eq(actual: unknown, expected: unknown, msg: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, `${msg}\n  expected ${e}\n  got      ${a}`);
}

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aa-agents-'));
}

eq(defaultAgentName('fr'), 'Mon premier agent', 'French default name');
eq(defaultAgentName('en'), 'My first agent', 'English default name');
eq(defaultAgentName(null), 'My first agent', 'fallback default name is English');

{
  const dir = tmpDir();
  const reg = new AgentRegistry(dir, 'fr');
  const main = reg.ensureMain();
  eq(main.id, MAIN_AGENT_ID, 'main id is stable');
  eq(main.main, true, 'main flag');
  eq(main.name, 'Mon premier agent', 'main name follows lang');
  eq(main.role, '', 'main role starts empty');
  eq(main.tools, null, 'main has all tools');
  assert(fs.existsSync(path.join(dir, 'agents', 'main', 'memory', 'profile.md')), 'private memory dir is created');
  assert(reg.ensureMain().id === MAIN_AGENT_ID, 'ensureMain is idempotent');
  eq(reg.list().length, 1, 'only the main agent exists at first');
  eq(main.appearance?.color, DEFAULT_MAIN_COLOR, 'main agent gets the default slate color');
  eq(main.appearance?.eyes, DEFAULT_EYES, 'main agent starts with a neutral expression');
  fs.rmSync(dir, { recursive: true, force: true });
}

{
  const dir = tmpDir();
  const file = path.join(dir, 'agents.json');
  fs.writeFileSync(file, JSON.stringify({ agents: [
    { id: 'main', name: 'Legacy main', role: '', tools: null, main: true, created: '2020-01-01T00:00:00.000Z', updated: '2020-01-01T00:00:00.000Z' },
    { id: 'a1', name: 'Legacy helper', role: 'Helps', tools: null, main: false, created: '2020-01-02T00:00:00.000Z', updated: '2020-01-02T00:00:00.000Z' },
  ] }, null, 1));
  const reg = new AgentRegistry(dir, 'en');
  const listed = reg.list();
  const main = listed.find((a) => a.main)!;
  const helper = listed.find((a) => a.id === 'a1')!;
  eq(main.appearance?.color, DEFAULT_MAIN_COLOR, 'existing main agent is given the default color');
  eq(main.appearance?.eyes, DEFAULT_EYES, 'existing main agent is given a neutral expression');
  assert(!!helper.appearance?.color && helper.appearance?.color !== DEFAULT_MAIN_COLOR, 'existing helper gets a distinct default color');
  eq(helper.appearance?.eyes, DEFAULT_EYES, 'existing helper gets a neutral expression');
  const saved = JSON.parse(fs.readFileSync(file, 'utf-8'));
  const savedMain = saved.agents.find((a: { id: string }) => a.id === 'main');
  eq(savedMain.appearance, { color: DEFAULT_MAIN_COLOR, eyes: DEFAULT_EYES }, 'defaults are persisted without derived text tints');
  const short = reg.create({ name: 'Short hex', appearance: { color: '#4a6', eyes: 'curious' } });
  eq(short.appearance?.color, '#44AA66', '#RGB is expanded');
  eq(short.appearance?.eyes, 'curious', 'curious eyes are accepted');
  const kept = reg.update(short.id, { appearance: { eyes: 'sleepy' } });
  eq(kept.appearance?.color, '#44AA66', 'updating only eyes keeps the color');
  eq(kept.appearance?.eyes, 'sleepy', 'eyes can be updated on their own');
  fs.rmSync(dir, { recursive: true, force: true });
}

{
  const dir = tmpDir();
  const reg = new AgentRegistry(dir, 'en');
  const renamed = reg.update(MAIN_AGENT_ID, { name: 'Atlas', role: 'Helps with everyday tasks' });
  eq(renamed.name, 'Atlas', 'main agent can be renamed');
  eq(renamed.role, 'Helps with everyday tasks', 'role is stored');
  const again = new AgentRegistry(dir, 'fr');
  eq(again.main().name, 'Atlas', 'rename persists and is not overwritten by a later language');
  fs.rmSync(dir, { recursive: true, force: true });
}

{
  const dir = tmpDir();
  const reg = new AgentRegistry(dir, 'en');
  const child = reg.create({ name: 'Researcher', role: 'Searches the web', tools: ['web_search', 'web_fetch'] });
  assert(child.id !== MAIN_AGENT_ID && child.main === false, 'created agent is not main');
  eq(child.tools, ['web_search', 'web_fetch'], 'tool allowlist is stored');
  try {
    reg.create({ name: 'Bad', tools: ['not_a_tool'] });
    assert(false, 'unknown tool should throw');
  } catch (e) {
    assert(e instanceof AgentError && e.code === 'unknown_tool', 'unknown tool is rejected');
  }
  try {
    reg.create({ name: '  ' });
    assert(false, 'empty name should throw');
  } catch (e) {
    assert(e instanceof AgentError && e.code === 'name_required', 'empty name is rejected');
  }
  const withLook = reg.create({ name: 'Look', appearance: { color: '#4a6696', eyes: 'happy' } });
  eq(withLook.appearance?.color, '#4A6696', 'color is normalized to #RRGGBB');
  eq(withLook.appearance?.eyes, 'happy', 'eye expression is stored');
  assert(withLook.appearance?.text?.light && withLook.appearance?.text?.dark, 'readable text tints are provided for both themes');
  try {
    reg.create({ name: 'Bad color', appearance: { color: 'red' } });
    assert(false, 'invalid color should throw');
  } catch (e) {
    assert(e instanceof AgentError && e.code === 'bad_appearance', 'invalid color is rejected');
  }
  try {
    reg.create({ name: 'Bad eyes', appearance: { eyes: 'calm' } });
    assert(false, 'unknown eyes should throw');
  } catch (e) {
    assert(e instanceof AgentError && e.code === 'bad_appearance', 'unknown eye expression is rejected');
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

{
  const dir = tmpDir();
  const reg = new AgentRegistry(dir, 'en');
  const extra = reg.create({ name: 'Helper' });
  const owned = { ownerId: extra.id, set: 0, setOwner(id: string) { this.ownerId = id; this.set += 1; } };
  const orphan = { ownerId: '', set: 0, setOwner(id: string) { this.ownerId = id; this.set += 1; } };
  const unknown = { ownerId: 'gone', set: 0, setOwner(id: string) { this.ownerId = id; this.set += 1; } };
  const already = { ownerId: MAIN_AGENT_ID, set: 0, setOwner(id: string) { this.ownerId = id; this.set += 1; } };
  eq(reg.migrateOwnerIds([owned, orphan, unknown, already]), 2, 'orphans and unknown owners are migrated');
  eq(orphan.ownerId, MAIN_AGENT_ID, 'empty owner becomes main');
  eq(unknown.ownerId, MAIN_AGENT_ID, 'unknown owner becomes main');
  eq(owned.ownerId, extra.id, 'known owner is left alone');
  eq(already.set, 0, 'main-owned conversation is not rewritten');
  try {
    reg.remove(MAIN_AGENT_ID);
    assert(false, 'deleting main should throw');
  } catch (e) {
    assert(e instanceof AgentError && e.code === 'main_required', 'main agent cannot be deleted');
  }
  const gone = reg.remove(extra.id);
  eq(gone.reassignTo, MAIN_AGENT_ID, 'deleted agent conversations should move to main');
  assert(reg.get(extra.id) === null, 'deleted agent is gone');
  fs.rmSync(dir, { recursive: true, force: true });
}

{
  const names = knownToolNames();
  assert(names.includes('web_search') && names.includes('read_file'), 'catalog includes everyday tools');
  const subset = toolsForAllowlist(['web_search', 'web_fetch']).map((t) => t.name);
  assert(subset.includes('web_search') && subset.includes('web_fetch') && subset.length === 2, 'allowlist keeps only named tools');
  assert(toolsForAllowlist(null).length === names.length, 'null allowlist keeps every default tool');
  assert(toolsForAllowlist([]).length === 0, 'empty allowlist keeps no default tools');
  try {
    normalizeTools(['nope']);
    assert(false, 'normalizeTools should reject unknown names');
  } catch (e) {
    assert(e instanceof AgentError, 'normalizeTools rejects unknown names');
  }
  eq(normalizeTools(null), null, 'null tools means all tools');
}

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('agent registry checks passed');
