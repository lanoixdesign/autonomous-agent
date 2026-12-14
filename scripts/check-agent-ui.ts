import { readFileSync } from 'node:fs';
import { knownToolNames } from '../src/tools.ts';
import { AGENT_EYES as EYES, AGENT_PALETTE as PALETTE } from '../src/agent-appearance.ts';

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
  'agent.new', 'agent.list', 'agent.chatTitle', 'agent.talking',
  'agent.main', 'agent.more', 'agent.less', 'agent.form.new', 'agent.form.edit', 'agent.form.help',
  'agent.form.name', 'agent.form.role', 'agent.form.tools', 'agent.form.toolsAll', 'agent.form.create',
  'agent.edit', 'agent.delete', 'agent.deleteConfirm', 'agent.tools.web', 'agent.tools.filesRead',
  'agent.form.look', 'agent.form.lookHelp', 'agent.form.color', 'agent.form.customColor',
  'agent.form.eyes', 'agent.form.preview', 'agent.form.swatch',
  'agent.eyes.neutral', 'agent.eyes.happy', 'agent.eyes.focused', 'agent.eyes.curious', 'agent.eyes.sleepy',
];
for (const k of needed) {
  assert(typeof en[k] === 'string' && en[k].length > 0, `missing EN ${k}`);
  assert(typeof fr[k] === 'string' && fr[k].length > 0, `missing FR ${k}`);
}
assert(fr['agent.new'].includes('Nouvel agent'), 'FR button is Nouvel agent');
assert(fr['agent.list'].startsWith('Tes ') || fr['agent.talking'].startsWith('Tu '), 'French uses tutoiement');
assert(en['agent.new'].includes('New agent'), 'EN button is New agent');
assert(Object.keys(en).length === Object.keys(fr).length, 'en/fr key counts match');

for (const id of ['agentlist', 'agentbox', 'agentcard', 'agentmenu', 'agname', 'agrole', 'agtools']) {
  assert(page.includes(`id="${id}"`), `missing UI id ${id}`);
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

assert(fr['agent.form.lookHelp'].includes('Choisis') && fr['agent.form.lookHelp'].includes('Tu pourras'), 'FR look help uses tutoiement');
assert(fr['agent.eyes.neutral'] === 'Neutre' && fr['agent.eyes.happy'] === 'Joyeux', 'FR eye labels');
assert(en['agent.form.look'] === 'Look' && en['agent.eyes.sleepy'] === 'Sleepy', 'EN look labels');

for (const id of ['aglook', 'agswatches', 'agcolor', 'ageyes', 'agpreview', 'agpreviewFace', 'thinkface']) {
  assert(page.includes(`id="${id}"`), `missing UI id ${id}`);
}
assert(page.includes('prefers-reduced-motion'), 'icon animation respects reduced motion');
assert(page.includes('appearance:{color:formLook.color,eyes:formLook.eyes}') || page.includes('appearance: {color:formLook.color, eyes:formLook.eyes}'), 'form saves appearance');
assert(page.includes('function agentFaceSVG') && page.includes('function setTitleBar'), 'icon helpers exist');
assert(page.includes('row agentmsg') || page.includes('row agentmsg d'), 'chat replies get the agent color class');
assert(page.includes('--ag-text-dark') && page.includes('--ag-text-light'), 'reply text has theme-aware colors');
assert(page.includes('agface.active') && page.includes('paintFace(face, lookOf(ag), true)'), 'icon animates next to the spinner');

const pal = page.match(/const AGENT_PALETTE=(\[[\s\S]*?\])/);
assert(!!pal, 'AGENT_PALETTE is in the chat page');
if (pal) {
  const listed = [...pal[1].matchAll(/"#([0-9A-Fa-f]{6})"/g)].map((m) => `#${m[1]}`);
  assert(listed.join() === PALETTE.join(','), `UI palette matches TS (${listed.join(',')})`);
  assert(listed.length === 8, 'palette has 8 swatches');
}
assert(page.includes('t("agent.eyes."+id)') || page.includes('t("agent.eyes." + id)'), 'eye buttons use i18n labels');
for (const eye of EYES) {
  assert(page.includes(`"${eye}"`), `eye preset ${eye} is in the UI list`);
  assert(typeof en[`agent.eyes.${eye}`] === 'string' && typeof fr[`agent.eyes.${eye}`] === 'string', `i18n for ${eye}`);
}

// one agent = one discussion: no per-agent conversation list, no "New discussion" button
assert(!page.includes('id="convs"') && !page.includes('id="newchat"') && !page.includes('nb.id="newchat"'), 'the per-agent discussions list and New discussion button are gone');
assert(!page.includes('agent.chats') && !page.includes('agent.newChat'), 'no Discussions with / New discussion labels');
assert(en['agent.chats'] === undefined && fr['agent.chats'] === undefined && en['agent.newChat'] === undefined && fr['agent.newChat'] === undefined, 'unused discussion-list strings removed in EN and FR');
assert(page.includes('function latestChatOf') && page.includes('pick(want)'), 'selecting an agent opens its single (most recent) discussion');

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('agent UI checks passed');
