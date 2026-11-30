import { ASK_AGENT_MAX_DEPTH, canAskAgent, findAgentByRef, publicProposal } from '../src/agent-calls.ts';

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

eq(canAskAgent(['main'], 'main', 'researcher'), { ok: true }, 'main may ask researcher');
eq(canAskAgent(['main', 'researcher'], 'researcher', 'writer'), { ok: true }, 'second hop is allowed');
eq(
  canAskAgent(['main', 'researcher', 'writer'], 'writer', 'coder'),
  { ok: false, reason: 'depth' },
  `third hop is blocked at ${ASK_AGENT_MAX_DEPTH}`
);
eq(canAskAgent(['main', 'researcher'], 'researcher', 'main'), { ok: false, reason: 'cycle' }, 'calling back is a cycle');
eq(canAskAgent(['main'], 'main', 'main'), { ok: false, reason: 'self' }, 'cannot ask itself');
eq(canAskAgent(['main'], 'main', ''), { ok: false, reason: 'missing' }, 'empty target is missing');

const list = [
  { id: 'main', name: 'Mon premier agent' },
  { id: 'a1', name: 'Chercheur' },
];
eq(findAgentByRef(list, 'a1')?.id, 'a1', 'find by id');
eq(findAgentByRef(list, 'chercheur')?.id, 'a1', 'find by name, case-insensitive');
eq(findAgentByRef(list, 'inconnu'), null, 'unknown ref is null');

eq(publicProposal(null), null, 'no proposal');
eq(
  publicProposal({
    id: 'p1',
    taskId: 't',
    name: 'X',
    role: 'Y',
    tools: null,
    created: 't',
    status: 'denied',
  }),
  null,
  'non-pending proposal is hidden'
);
assert(publicProposal({
  id: 'p1', taskId: 't', name: 'X', role: 'Y', tools: null, created: 't', status: 'pending',
})?.id === 'p1', 'pending proposal is published');

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('agent call checks passed');
