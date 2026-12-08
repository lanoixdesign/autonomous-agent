/**
 * Training kit smoke test (orchestrator/, Python stdlib only): parity of the prompt with the TS side,
 * deterministic dataset generation, stats and the syntax of every script. No torch, no GPU.
 * Skipped with a notice when python3 is not installed (the CI runner has it).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const kit = fileURLToPath(new URL('../orchestrator/', import.meta.url));
const python = ['python3', 'python'].find((p) => spawnSync(p, ['-c', 'import sys; assert sys.version_info >= (3, 9)']).status === 0);
if (!python) {
  console.log('orchestrator kit checks skipped (python3 not found)');
  process.exit(0);
}

let failed = 0;
function run(args: string[], label: string): string {
  const r = spawnSync(python!, args, { cwd: kit, encoding: 'utf-8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  if (r.status !== 0) {
    failed += 1;
    console.error(`FAIL: ${label}\n${r.stdout}\n${r.stderr}`);
  }
  return r.stdout;
}

const scripts = ['common.py', 'generate_dataset.py', 'stats.py', 'train.py', 'export_gguf.py', 'eval.py'];
run(['-c', `import ast,sys\nfor f in ${JSON.stringify(scripts)}: ast.parse(open(f, encoding='utf-8').read(), f)`], 'python syntax');
run(['common.py'], 'prompt/schema/parser parity with src/orchestrator-format.ts');

const tmp = mkdtempSync(join(tmpdir(), 'orch-kit-'));
try {
  const a = join(tmp, 'a');
  const b = join(tmp, 'b');
  run(['generate_dataset.py', '--train', '400', '--test', '80', '--out', a], 'generate dataset');
  run(['generate_dataset.py', '--train', '400', '--test', '80', '--out', b], 'generate dataset again');
  for (const f of ['train.jsonl', 'test.jsonl']) {
    if (readFileSync(join(a, f), 'utf-8') !== readFileSync(join(b, f), 'utf-8')) {
      failed += 1;
      console.error(`FAIL: ${f} is not deterministic`);
    }
  }
  const rows = readFileSync(join(a, 'train.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
  const routes = new Set(rows.map((r) => r.route));
  for (const r of ['answer', 'tool', 'agent', 'escalate']) if (!routes.has(r)) { failed += 1; console.error(`FAIL: no ${r} rows`); }
  const langs = new Set(rows.map((r) => r.lang));
  if (!langs.has('fr') || !langs.has('en')) { failed += 1; console.error('FAIL: dataset is not bilingual'); }
  const stats = run(['stats.py', '--data', a], 'stats');
  if (!stats.includes('=== test: 80 rows')) { failed += 1; console.error('FAIL: stats output'); }
  run(['train.py', '--dry-run', '--skip-tokenizer', '--data', a], 'train.py --dry-run');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('orchestrator kit checks passed');
