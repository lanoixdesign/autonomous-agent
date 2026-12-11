import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Permissions } from '../src/permissions.ts';
import { defaultTools } from '../src/tools.ts';
import {
  parseStatusAccounts,
  allowListPreflight,
  allowListRefusal,
  isSandboxWhatsappRead,
  whatsappViolation,
} from '../src/whatsapp-guard.ts';

let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}

// ---- 1. Hard deny: anything but the read-only subcommands, wherever the CLI appears in the line ----
const mustDeny = [
  'agent-whatsapp add personal/whatsapp',
  'agent-whatsapp allow 120363000000000001@g.us --account personal/whatsapp',
  'agent-whatsapp deny +33612345678 --account personal/whatsapp',
  'agent-whatsapp clear',
  'agent-whatsapp remove personal/whatsapp',
  'agent-whatsapp approve abc123',
  'agent-whatsapp mcp install --client claude-code',
  'agent-whatsapp mcp',
  'agent-whatsapp draft +33612345678 "salut"',
  'agent-whatsapp draft +33612345678 salut --open',
  'agent-whatsapp --json add personal/whatsapp',
  'agent-whatsapp --config-dir /tmp/x read abc',
  'agent-whatsapp --state-dir=/tmp/x status',
  'agent-whatsapp read abc --open',
  '/usr/local/bin/agent-whatsapp allow x',
  'npx -y @agentcomms/whatsapp add personal/whatsapp',
  'npx -y @agentcomms/whatsapp@0.37.0 allow x',
  'node /usr/lib/node_modules/@agentcomms/whatsapp/dist/cli.mjs add personal/whatsapp',
  "bash -c 'agent-whatsapp add personal/whatsapp'",
  'sh -c "agent-whatsapp allow x"',
  'echo hi; agent-whatsapp add personal/whatsapp',
  'agent-whatsapp status && agent-whatsapp add personal/whatsapp',
  'agent-whatsapp unknowncmd',
  'agentcomms secrets migrate',
  'npx -y @agentcomms/core comms_server_install',
  'AGENT_COMMS_AGENT= agent-whatsapp add x',
];
for (const c of mustDeny) assert(whatsappViolation(c) !== null, `denied: ${c}`);

const mustAllow = [
  'agent-whatsapp sync --account personal/whatsapp',
  'agent-whatsapp status',
  'agent-whatsapp status --json',
  'agent-whatsapp --json status',
  'agent-whatsapp chats --account personal/whatsapp --kind group',
  'agent-whatsapp read 120363000000000001@g.us --account personal/whatsapp --limit 50',
  'agent-whatsapp search "add" --account personal/whatsapp',
  'agent-whatsapp search allow --account personal/whatsapp',
  'agent-whatsapp --help',
  'agent-whatsapp',
  'npx -y @agentcomms/whatsapp status --json',
  'ls -la',
  'git status',
  'echo agent whatsapp',
  'cat notes.txt',
];
for (const c of mustAllow) assert(whatsappViolation(c) === null, `not denied: ${c} (${whatsappViolation(c)?.slice(0, 40)})`);
assert((whatsappViolation('agent-whatsapp add x') || '').includes('REFUSED'), 'refusal is bilingual (EN part)');
assert((whatsappViolation('agent-whatsapp add x') || '').includes('REFUSÉ'), 'refusal is bilingual (FR part)');

// ---- 2. Sandbox: exactly the read-only subcommands of the bare program, nothing around them ----
for (const c of [
  'agent-whatsapp sync --account personal/whatsapp',
  'agent-whatsapp status',
  'agent-whatsapp status --json',
  'agent-whatsapp chats --account personal/whatsapp --kind group',
  'agent-whatsapp read abc@g.us --account personal/whatsapp --limit 50',
  'agent-whatsapp search invoice --account personal/whatsapp',
]) assert(isSandboxWhatsappRead(c), `sandbox lets through: ${c}`);
for (const c of [
  'agent-whatsapp add personal/whatsapp',
  'agent-whatsapp allow x',
  'agent-whatsapp draft +1 x',
  'agent-whatsapp mcp install',
  'agent-whatsapp read abc ; rm -rf x',
  'agent-whatsapp read abc | cat',
  'agent-whatsapp read abc > out.txt',
  'agent-whatsapp status && ls',
  'agent-whatsapp read $(whoami)',
  'agent-whatsapp --config-dir /tmp read abc',
  '/usr/local/bin/agent-whatsapp read abc',
  'npx @agentcomms/whatsapp read abc',
  'agent-whatsapp',
  'agent-whatsapp --help',
  'agent-whatsapps read abc',
]) assert(!isSandboxWhatsappRead(c), `sandbox blocks: ${c}`);

// ---- 3. permissions.yaml cannot re-open it: not by commands.allow, not by tool rule, not by --yolo ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-wa-'));
const yamlPath = path.join(dir, 'permissions.yaml');
fs.writeFileSync(yamlPath, 'defaults:\n  execute: allow\ncommands:\n  allow:\n    - "agent-whatsapp *"\n  deny: []\n');
for (const yolo of [false, true]) {
  const perms = Permissions.load(yamlPath, yolo);
  const bad = perms.decide('shell', 'execute', 'command', 'agent-whatsapp add personal/whatsapp');
  assert(bad.mode === 'deny', `commands.allow "agent-whatsapp *" does not open "add" (yolo=${yolo}): ${bad.mode}`);
  const draft = perms.decide('shell', 'execute', 'command', 'agent-whatsapp draft +1 x --open');
  assert(draft.mode === 'deny', `draft stays denied (yolo=${yolo})`);
}
// By default (no yaml rule), a read-only call is "ask", like any shell command.
const dflt = Permissions.load(null, false);
assert(dflt.decide('shell', 'execute', 'command', 'agent-whatsapp read abc --account personal/whatsapp').mode === 'ask', 'read is "ask" by default');
assert(dflt.decide('shell', 'execute', 'command', 'agent-whatsapp allow x').mode === 'deny', 'allow is "deny" by default');
assert(dflt.decide('shell', 'execute', 'command', 'agent-whatsapp mcp install --client cursor').mode === 'deny', 'mcp install is "deny" by default');

// ---- 4. Allow-list check (status output) ----
const status = (allow: number, account = 'personal/whatsapp') =>
  JSON.stringify({ ok: true, data: { accounts: [{ account, chatLists: { allow, deny: 0 } }] } });
assert(allowListRefusal(status(1), null) === null, 'one allowed chat: OK');
assert(allowListRefusal(status(3), 'personal/whatsapp') === null, 'several allowed chats: OK');
assert((allowListRefusal(status(0), null) || '').includes('aucun groupe'), 'no allowed chat: refused (FR)');
assert((allowListRefusal(status(0), null) || '').includes('allow list'), 'no allowed chat: refused (EN)');
assert((allowListRefusal(status(0), null) || '').includes('agent-whatsapp allow <identifiant-du-groupe>'), 'refusal says what to do');
assert(allowListRefusal(status(2, 'work/whatsapp'), 'personal/whatsapp') !== null, 'wrong account: refused');
assert(allowListRefusal(JSON.stringify({ ok: true, data: { accounts: [] } }), null) !== null, 'no account: refused');
assert(allowListRefusal('not json', null) !== null, 'unreadable status: refused (fails closed)');
assert(allowListRefusal('', null) !== null, 'empty status: refused (fails closed)');
const pre = allowListPreflight('agent-whatsapp read abc@g.us --account personal/whatsapp --limit 50');
assert(pre?.statusCommand === 'agent-whatsapp status --no-check --account personal/whatsapp', `preflight command: ${pre?.statusCommand}`);
assert(allowListPreflight('agent-whatsapp chats')?.missingAccount === true, 'chats without --account is flagged as missing the account');
assert(allowListPreflight('agent-whatsapp read abc@g.us --account=personal/whatsapp')?.statusCommand === 'agent-whatsapp status --no-check --account personal/whatsapp', 'preflight reads --account=');
assert(allowListPreflight('agent-whatsapp read abc@g.us --account personal/whatsapp')?.missingAccount === false, '--account given: not missing');
assert(allowListPreflight('agent-whatsapp search x --account=personal/whatsapp')?.account === 'personal/whatsapp', 'preflight reads --account=');
assert(allowListPreflight('agent-whatsapp status') === null && allowListPreflight('agent-whatsapp sync') === null, 'no preflight for status/sync');
assert(allowListPreflight('ls') === null, 'no preflight for other commands');
assert(allowListPreflight('npx -y @agentcomms/whatsapp read x')?.statusCommand.startsWith('npx -y @agentcomms/whatsapp status'), 'preflight through npx');

// ---- 5. Through the real `shell` tool, with a fake agent-whatsapp on PATH (no WhatsApp needed) ----
const bin = path.join(dir, 'bin');
fs.mkdirSync(bin);
const fake = path.join(bin, 'agent-whatsapp');
fs.writeFileSync(
  fake,
  `#!/bin/sh
echo "$@" >> "${dir}/calls.log"
case "$1" in
  status) cat "${dir}/status.json" ;;
  read|chats|search|sync) echo "FAKE-OUTPUT $1" ;;
  *) echo "FAKE-ADMIN $1"; exit 0 ;;
esac
`,
  { mode: 0o755 },
);
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
const shell = defaultTools().find((t) => t.name === 'shell');
assert(shell, 'shell tool exists');
const mkCtx = (sandbox: boolean) =>
  ({ workspace: dir, denyPaths: [], pathDeny: [], sandboxOn: () => sandbox, maxOutput: 6000, shellTimeout: 30 }) as any;
const run = async (cmd: string, sandbox: boolean) => {
  try {
    return { ok: true, out: String(await shell!.execute(mkCtx(sandbox), { command: cmd })) };
  } catch (e: any) {
    return { ok: false, out: String(e?.message || e) };
  }
};
const calls = () => (fs.existsSync(`${dir}/calls.log`) ? fs.readFileSync(`${dir}/calls.log`, 'utf-8') : '');

for (const sandbox of [true, false]) {
  const tag = `sandbox=${sandbox}`;
  fs.writeFileSync(`${dir}/status.json`, status(0));
  fs.rmSync(`${dir}/calls.log`, { force: true });
  let r = await run('agent-whatsapp read abc@g.us --account personal/whatsapp', sandbox);
  assert(!r.ok && r.out.includes('aucun groupe'), `${tag}: read refused when no group is allowed`);
  assert(!calls().includes('read'), `${tag}: the real read never ran when no group is allowed`);
  r = await run('agent-whatsapp chats --account personal/whatsapp --kind group', sandbox);
  assert(!r.ok, `${tag}: chats refused when no group is allowed`);
  r = await run('agent-whatsapp status --json', sandbox);
  assert(r.ok && r.out.includes('"allow"'), `${tag}: status still runs (it is how the user sees the lists)`);
  r = await run('agent-whatsapp sync --account personal/whatsapp', sandbox);
  assert(r.ok && r.out.includes('FAKE-OUTPUT sync'), `${tag}: sync runs`);

  fs.writeFileSync(`${dir}/status.json`, status(1));
  fs.rmSync(`${dir}/calls.log`, { force: true });
  r = await run('agent-whatsapp read abc@g.us --account personal/whatsapp --limit 50', sandbox);
  assert(r.ok && r.out.includes('FAKE-OUTPUT read'), `${tag}: read runs once a group is allowed: ${r.out.slice(0, 80)}`);
  assert(calls().includes('status --no-check --account personal/whatsapp'), `${tag}: the allow list was checked first, with the account`);

  fs.rmSync(`${dir}/calls.log`, { force: true });
  for (const admin of ['add personal/whatsapp', 'allow abc@g.us --account personal/whatsapp', 'deny abc', 'clear', 'remove personal/whatsapp', 'draft +33600000000 hi --open', 'mcp install --client cursor', 'approve x']) {
    r = await run(`agent-whatsapp ${admin}`, sandbox);
    assert(!r.ok && r.out.includes('REFUS'), `${tag}: "${admin.split(' ')[0]}" is refused by the shell tool`);
  }
  assert(!calls().includes('FAKE-ADMIN'), `${tag}: no admin subcommand ever reached the program`);
}

// The sandbox still blocks everything else it blocked before.
let r = await run('agent-whatsapp read abc --account personal/whatsapp | cat', true);
assert(!r.ok && r.out.includes('sandbox'), 'sandbox: chaining is still blocked');
r = await run('curl https://example.com', true);
assert(!r.ok && r.out.includes('not in the allowlist'), 'sandbox: curl is still not allowed');
r = await run('bash -c "agent-whatsapp read abc"', true);
assert(!r.ok, 'sandbox: bash is still not allowed');

// ---- 6. Real output formats seen on a Mac (macOS 12.7, @agentcomms/whatsapp 0.37.0), with fake ids ----
const realStatus = (allowed: number, denied = 0) => `personal/whatsapp
  store   /Users/testuser/Library/Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite
  access  readable
  lists   ${allowed} allowed, ${denied} denied
  index   221 chats, 3814 messages, 12 with media, 0 status-update chat(s) · synced 2026-12-11T12:00:00.000Z

Reads: local files only: this package has no network client and never connects to WhatsApp.
Sends: never: \`draft\` returns a link that opens WhatsApp with the text filled in, and the person sends it.
`;
assert(allowListRefusal(realStatus(1), 'personal/whatsapp') === null, 'real text status "lists 1 allowed, 0 denied": OK');
assert((allowListRefusal(realStatus(0), 'personal/whatsapp') || '').includes('aucun groupe'), 'real text status "lists 0 allowed": refused');
assert((allowListRefusal(realStatus(0, 3), 'personal/whatsapp') || '').includes('aucun groupe'), 'deny list only (0 allowed, 3 denied): still refused');
assert(allowListRefusal(realStatus(2, 5), 'personal/whatsapp') === null, '2 allowed, 5 denied: OK');
assert(allowListRefusal(realStatus(1), 'work/whatsapp') !== null, 'real text status of another account: refused');
assert(allowListRefusal(realStatus(1).replace(/\n/g, '\r\n'), 'personal/whatsapp') === null, 'CRLF status text: OK');
assert(allowListRefusal('\u001b[1mpersonal/whatsapp\u001b[0m\n  lists   1 allowed, 0 denied\n', 'personal/whatsapp') === null, 'coloured status text: OK');
assert(allowListRefusal(realStatus(1).replace(/ {3}/g, ' '), 'personal/whatsapp') === null, 'single-space status text: OK');
// Real format with no list at all: 0.37.0 prints no "lists" line, only store / access / index.
const noLists = realStatus(1).replace(/^ {2}lists.*\n/m, '');
assert(JSON.stringify(parseStatusAccounts(noLists)) === JSON.stringify([{ account: 'personal/whatsapp', allow: 0 }]), 'no lists line = no allow list');
assert((allowListRefusal(noLists, 'personal/whatsapp') || '').includes('aucun groupe'), 'real text status without a lists line: refused');
const truncated = 'personal/whatsapp\n  store   /Users/testuser/Library/Group Containers/x/ChatStorage.sqlite\n';
assert(allowListRefusal(truncated, 'personal/whatsapp') !== null, 'truncated status (no lists, no index): refused (fails closed)');
assert(allowListRefusal('error: something went wrong', null) !== null, 'error text: refused');
assert(JSON.stringify(parseStatusAccounts(realStatus(4))) === JSON.stringify([{ account: 'personal/whatsapp', allow: 4 }]), 'parseStatusAccounts reads the text format');

// Options on the read subcommands: --account separated or joined is fine; unknown options are refused.
for (const c of [
  'agent-whatsapp sync --account personal/whatsapp',
  'agent-whatsapp sync --account=personal/whatsapp',
  'agent-whatsapp status --account personal/whatsapp',
  'agent-whatsapp chats --account personal/whatsapp --kind group',
  'agent-whatsapp chats --kind group --account=personal/whatsapp',
  'agent-whatsapp read 120363000000000009@g.us --account personal/whatsapp --limit 20',
  'agent-whatsapp read 120363000000000009@g.us --account=personal/whatsapp --before 20 --limit 20',
  'agent-whatsapp search "réunion" --account personal/whatsapp --chat 120363000000000009@g.us',
]) {
  assert(whatsappViolation(c) === null, `accepted: ${c} (${whatsappViolation(c)?.slice(0, 60)})`);
  assert(isSandboxWhatsappRead(c), `sandbox accepts: ${c}`);
}
for (const c of [
  'agent-whatsapp read 120363000000000009@g.us --account ../../etc',
  'agent-whatsapp read 120363000000000009@g.us --account personal',
  'agent-whatsapp chats --account personal/whatsapp --unknown-option',
  'agent-whatsapp read 120363000000000009@g.us --account personal/whatsapp --source /tmp/x.sqlite',
]) assert(whatsappViolation(c) !== null, `refused: ${c}`);

// Through the shell tool: missing --account, and the text status format from the fake program.
fs.writeFileSync(fake, `#!/bin/sh
echo "$@" >> "${dir}/calls.log"
if [ "$1" = "status" ]; then cat "${dir}/status.txt"; exit 0; fi
echo "FAKE-OUTPUT $1"
`, { mode: 0o755 });
for (const sandbox of [true, false]) {
  const tag = `sandbox=${sandbox}`;
  fs.writeFileSync(`${dir}/status.txt`, realStatus(0));
  fs.rmSync(`${dir}/calls.log`, { force: true });
  let r = await run('agent-whatsapp chats --kind group', sandbox);
  assert(!r.ok && r.out.includes('--account personal/whatsapp'), `${tag}: chats without --account is refused with the fix`);
  assert(calls() === '', `${tag}: nothing ran for a command without --account`);
  r = await run('agent-whatsapp chats --account personal/whatsapp --kind group', sandbox);
  assert(!r.ok && r.out.includes('aucun groupe'), `${tag}: text status "0 allowed": chats refused`);
  fs.writeFileSync(`${dir}/status.txt`, realStatus(1));
  r = await run('agent-whatsapp chats --account personal/whatsapp --kind group', sandbox);
  assert(r.ok && r.out.includes('FAKE-OUTPUT chats'), `${tag}: text status "1 allowed": chats runs: ${r.out.slice(0, 100)}`);
  r = await run('agent-whatsapp read 120363000000000009@g.us --account=personal/whatsapp --limit 20', sandbox);
  assert(r.ok && r.out.includes('FAKE-OUTPUT read'), `${tag}: --account= form runs`);
  r = await run('agent-whatsapp read 120363000000000009@g.us --account personal/whatsapp --before 20', sandbox);
  assert(r.ok && r.out.includes('FAKE-OUTPUT read'), `${tag}: paging with --before runs`);
  fs.rmSync(`${dir}/calls.log`, { force: true });
  r = await run('agent-whatsapp add personal/whatsapp', sandbox);
  assert(!r.ok && calls() === '', `${tag}: add still refused before reaching the program`);
}

fs.rmSync(dir, { recursive: true, force: true });
if (failed) {
  console.error(`${failed} whatsapp guard check(s) failed`);
  process.exit(1);
}
console.log('whatsapp guard checks passed');
