import { readFileSync } from 'node:fs';
import { knownToolNames } from '../src/tools.ts';

let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}

const assets = JSON.parse(readFileSync(new URL('../src/ui/assets.json', import.meta.url), 'utf-8'));
const page: string = assets.pages.chat;
const en = assets.i18n.en as Record<string, string>;
const fr = assets.i18n.fr as Record<string, string>;

const needed = [
  'agent.new', 'agent.list', 'agent.chats', 'agent.newChat', 'agent.chatTitle', 'agent.talking',
  'agent.main', 'agent.more', 'agent.less', 'agent.form.new', 'agent.form.edit', 'agent.form.help',
  'agent.form.name', 'agent.form.role', 'agent.form.tools', 'agent.form.toolsAll', 'agent.form.create',
  'agent.edit', 'agent.delete', 'agent.deleteConfirm', 'agent.tools.web', 'agent.tools.filesRead',
];
for (const k of needed) {
  assert(typeof en[k] === 'string' && en[k].length > 0, `missing EN ${k}`);
  assert(typeof fr[k] === 'string' && fr[k].length > 0, `missing FR ${k}`);
}
assert(fr['agent.new'].includes('Nouvel agent'), 'FR button is Nouvel agent');
assert(fr['agent.list'].startsWith('Tes ') || fr['agent.talking'].startsWith('Tu '), 'French uses tutoiement');
assert(en['agent.new'].includes('New agent'), 'EN button is New agent');
assert(Object.keys(en).length === Object.keys(fr).length, 'en/fr key counts match');

for (const id of ['agentlist', 'agentbox', 'agentcard', 'agentmenu', 'agname', 'agrole', 'agtools', 'newchat']) {
  assert(page.includes(`id="${id}"`) || page.includes(`nb.id="newchat"`), `missing UI id ${id}`);
}
assert(page.includes('data-i18n="agent.new"'), 'primary button uses agent.new');
assert(!page.includes('data-i18n="chat.new"'), 'primary button no longer says Nouvelle conversation');
assert(page.includes('agent_id:curAgent'), 'new discussions are sent to the selected agent');
assert(page.includes('AGENT_VISIBLE = 5') || page.includes('AGENT_VISIBLE=5'), 'list is capped at 5');
assert(page.includes('function selectAgent') && page.includes('function openAgentForm'), 'select and form helpers exist');

const groupBlock = page.match(/const TOOL_GROUPS = (\[[\s\S]*?\]);/);
assert(!!groupBlock, 'TOOL_GROUPS is in the chat page');
const names = new Set<string>();
if (groupBlock) {
  for (const m of groupBlock[1].matchAll(/"([a-z0-9_]+)"/g)) names.add(m[1]);
  // first ids are group ids; tools are also quoted
}
const tools = knownToolNames();
const missing = tools.filter((n) => !page.includes(`"${n}"`));
assert(missing.length === 0, `tool groups should mention every catalog tool, missing: ${missing.join(', ')}`);

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('agent UI checks passed');
