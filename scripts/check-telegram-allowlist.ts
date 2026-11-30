import {
  TG_DENY_REPLY,
  TG_NOTICE_INTERVAL_MS,
  TG_WAIT_REPLY,
  decideTelegramAccess,
  parseAllowed,
  parsePending,
  personFromTelegram,
} from '../src/telegram-allowlist.ts';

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

const interval = TG_NOTICE_INTERVAL_MS;
const now = 1_000_000;

// Allowed user always runs, never gated.
eq(
  decideTelegramAccess({
    fromId: '1',
    allowedIds: ['1'],
    pendingId: null,
    now,
    lastNoticeAt: null,
  }),
  { action: 'allow' },
  'allowed user is allowed'
);

// Empty allowlist, first writer becomes pending and is told to wait.
eq(
  decideTelegramAccess({
    fromId: '10',
    allowedIds: [],
    pendingId: null,
    now,
    lastNoticeAt: null,
  }),
  { action: 'wait', setPending: true, reply: TG_WAIT_REPLY },
  'first writer becomes pending'
);

// Later stranger while a candidate is pending is refused (not made pending).
eq(
  decideTelegramAccess({
    fromId: '20',
    allowedIds: [],
    pendingId: '10',
    now,
    lastNoticeAt: null,
  }),
  { action: 'deny', reply: TG_DENY_REPLY },
  'later stranger is denied, pending kept'
);

// Pending person writing again is not overwritten and may be reminded.
eq(
  decideTelegramAccess({
    fromId: '10',
    allowedIds: [],
    pendingId: '10',
    now,
    lastNoticeAt: now - interval,
  }),
  { action: 'wait', setPending: false, reply: TG_WAIT_REPLY },
  'pending writer can be reminded after interval'
);

eq(
  decideTelegramAccess({
    fromId: '10',
    allowedIds: [],
    pendingId: '10',
    now,
    lastNoticeAt: now - 1000,
  }),
  { action: 'wait', setPending: false, reply: null },
  'pending reminder is rate-limited'
);

// Stranger denial is rate-limited (including after allowlist is no longer empty).
eq(
  decideTelegramAccess({
    fromId: '99',
    allowedIds: ['1'],
    pendingId: null,
    now,
    lastNoticeAt: now - 1000,
  }),
  { action: 'deny', reply: null },
  'stranger denial is rate-limited'
);

eq(
  decideTelegramAccess({
    fromId: '99',
    allowedIds: ['1'],
    pendingId: null,
    now,
    lastNoticeAt: null,
  }),
  { action: 'deny', reply: TG_DENY_REPLY },
  'first stranger denial sends a reply'
);

// Empty / missing from id does not become a candidate.
eq(
  decideTelegramAccess({
    fromId: '',
    allowedIds: [],
    pendingId: null,
    now,
    lastNoticeAt: null,
  }),
  { action: 'deny', reply: null },
  'missing from id is ignored'
);

// Parsers
eq(parseAllowed(null), [], 'null allowed is empty');
eq(parseAllowed('not-json'), [], 'corrupt allowed is empty');
eq(parseAllowed('{"id":"1"}'), [], 'non-array allowed is empty');
eq(
  parseAllowed('[{"id":"1","name":"Ada","username":"ada","chat_id":"1","first_seen":"t"}]'),
  [{ id: '1', name: 'Ada', username: 'ada', chat_id: '1', first_seen: 't' }],
  'allowed list parses'
);
eq(parsePending(null), null, 'null pending is null');
eq(parsePending('nope'), null, 'corrupt pending is null');
eq(
  parsePending('{"id":"7","name":"Bo","username":"","chat_id":"7","first_seen":"t"}'),
  { id: '7', name: 'Bo', username: '', chat_id: '7', first_seen: 't' },
  'pending parses'
);

const person = personFromTelegram(
  { from: { id: 42, first_name: 'Ada', last_name: 'Lovelace', username: 'ada' }, chat: { id: 42 } },
  new Date('2026-11-30T12:00:00.000Z')
);
eq(
  person,
  { id: '42', name: 'Ada Lovelace', username: 'ada', chat_id: '42', first_seen: '2026-11-30T12:00:00.000Z' },
  'personFromTelegram maps from.id and display name'
);
eq(personFromTelegram({ text: 'hi' }), null, 'message without from.id is ignored');

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('telegram allowlist checks passed');
