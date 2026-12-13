import {
  START_PROFILES,
  classifyProviderError,
  getStartProfile,
  providerErrorMessage,
  recommendOllamaModel,
} from '../src/onboarding.ts';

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

// --- Start profiles ---------------------------------------------------------

eq(
  START_PROFILES.map((p) => p.id),
  ['artisan', 'commercant', 'eglise-association', 'famille', 'developpeur'],
  'the five start profiles exist, in display order'
);

const BUILTIN_SKILLS = ['code-review', 'release-notes', 'research', 'whatsapp-recap'];
for (const profile of START_PROFILES) {
  assert(profile.label.fr !== '' && profile.label.en !== '', `${profile.id}: labels FR/EN`);
  assert(
    profile.description.fr !== '' && profile.description.en !== '',
    `${profile.id}: descriptions FR/EN`
  );
  assert(profile.tone.fr !== '' && profile.tone.en !== '', `${profile.id}: tone FR/EN`);
  for (const skill of profile.suggestedSkills) {
    assert(
      BUILTIN_SKILLS.includes(skill),
      `${profile.id}: suggested skill "${skill}" ships with the app`
    );
  }
}

eq(getStartProfile('artisan')?.uiMode, 'simple', 'artisan gets the simple UI');
eq(getStartProfile('developpeur')?.uiMode, 'advanced', 'developer gets the advanced UI');
eq(getStartProfile('inconnu'), null, 'unknown profile id returns null');
assert(
  getStartProfile('eglise-association')?.suggestedSkills.includes('whatsapp-recap'),
  'church/association profile suggests the WhatsApp recap'
);

// --- Provider error classification ------------------------------------------

eq(classifyProviderError({ status: 401 }), 'invalid-key', '401 is an invalid key');
eq(classifyProviderError({ status: 403 }), 'invalid-key', '403 is an invalid key');
eq(
  classifyProviderError({ message: 'Incorrect API key provided: sk-…' }),
  'invalid-key',
  'provider wording for a bad key'
);
eq(classifyProviderError({ status: 429 }), 'rate-limit', 'bare 429 is a rate limit');
eq(
  classifyProviderError({ status: 429, message: 'insufficient_quota' }),
  'quota',
  '429 with quota wording is a quota problem'
);
eq(
  classifyProviderError({ message: 'You exceeded your current quota' }),
  'quota',
  'quota wording without status'
);
eq(classifyProviderError({ status: 404 }), 'model-not-found', '404 is a missing model');
eq(
  classifyProviderError({ message: 'model "x" not found, try pulling it first' }),
  'model-not-found',
  'Ollama missing-model wording'
);
eq(
  classifyProviderError({ message: 'fetch failed: ECONNREFUSED 127.0.0.1:11434', provider: 'ollama' }),
  'ollama-unreachable',
  'Ollama connection refused'
);
eq(
  classifyProviderError({ message: 'fetch failed: ENOTFOUND api.example.com' }),
  'network',
  'DNS failure is a network problem'
);
eq(classifyProviderError({ status: 503 }), 'network', 'provider 5xx reads as unreachable');
eq(classifyProviderError({ message: 'something odd' }), 'unknown', 'unrecognised error stays unknown');
eq(classifyProviderError({}), 'unknown', 'empty error stays unknown');

// The plain-language message must never echo the raw error (it may hold a key).
const secret = 'sk-secret-value-1234567890';
const msg = providerErrorMessage(
  { status: 401, message: `Incorrect API key provided: ${secret}` },
  'fr'
);
eq(msg.kind, 'invalid-key', 'message kind follows classification');
assert(!msg.message.includes(secret) && !msg.hint.includes(secret), 'raw error never echoed');
assert(msg.message.includes('clé'), 'French message mentions the key');
const msgEn = providerErrorMessage({ status: 429 }, 'en');
assert(msgEn.message.includes('Too many requests'), 'English rate-limit message');

// --- Ollama recommendation ----------------------------------------------------

eq(
  recommendOllamaModel({ totalRamGb: 4 }).model,
  null,
  'small machine: no local model recommended'
);
eq(recommendOllamaModel({ totalRamGb: 8 }).model, 'llama3.2:3b', '8 GB tier');
eq(recommendOllamaModel({ totalRamGb: 16 }).model, 'llama3.1:8b', '16 GB tier');
eq(recommendOllamaModel({ totalRamGb: 64 }).model, 'qwen2.5:14b', '64 GB tier');
assert(
  recommendOllamaModel({ totalRamGb: 16 }).needsPull,
  'nothing installed means a pull would be needed (with consent)'
);

const alreadyThere = recommendOllamaModel({
  totalRamGb: 16,
  installedModels: ['mistral:7b', 'llama3.1:8b'],
});
eq(alreadyThere.model, 'llama3.1:8b', 'installed tier model is preferred');
eq(alreadyThere.needsPull, false, 'installed model needs no download');

const otherInstalled = recommendOllamaModel({
  totalRamGb: 8,
  installedModels: ['phi3:mini'],
});
eq(otherInstalled.model, 'phi3:mini', 'any installed model beats a download');
eq(otherInstalled.needsPull, false, 'installed model: no pull');

const smallButInstalled = recommendOllamaModel({
  totalRamGb: 4,
  installedModels: ['llama3.2:1b'],
});
eq(smallButInstalled.model, 'llama3.2:1b', 'installed model wins even on a small machine');

for (const ram of [4, 8, 16, 32]) {
  const rec = recommendOllamaModel({ totalRamGb: ram });
  assert(rec.reason.fr !== '' && rec.reason.en !== '', `reason FR/EN at ${ram} GB`);
}

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('onboarding checks passed');
