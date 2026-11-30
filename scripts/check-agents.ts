import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AgentError,
  AgentRegistry,
  MAIN_AGENT_ID,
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
  const withLook = reg.create({ name: 'Look', appearance: { color: '#4A6696', eyes: 'calm' } });
  eq(withLook.appearance, { color: '#4A6696', eyes: 'calm' }, 'optional appearance is stored as an extension point');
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
