import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_SKILLS } from '../src/builtin-skills.ts';
import { FileSkillLibrary, parseSkillFile } from '../src/tools.ts';
import { BUILTIN_PATH, renderBuiltinSkills, SKILLS_DIR } from './export-builtin-skills.ts';

let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}

// 1. The generated module matches skills/ (run: bun run skills:export).
assert(fs.readFileSync(BUILTIN_PATH, 'utf-8') === renderBuiltinSkills(), 'src/builtin-skills.ts matches skills/ (run: bun run skills:export)');

// 2. Every skill folder is embedded and valid.
const folders = fs.readdirSync(SKILLS_DIR).filter((n) => fs.existsSync(path.join(SKILLS_DIR, n, 'SKILL.md')));
for (const name of ['code-review', 'release-notes', 'research', 'whatsapp-recap']) {
  assert(folders.includes(name), `skills/${name}/SKILL.md exists`);
}
for (const name of folders) {
  assert(name in BUILTIN_SKILLS, `${name} is embedded`);
  const { meta, body } = parseSkillFile(BUILTIN_SKILLS[name] || '');
  assert(meta.name === name, `${name}: frontmatter name matches the folder`);
  assert(Boolean(meta.description) && body.trim().length > 20, `${name}: has a description and a body`);
}

// 3. The installed app has no skills/ folder: a library with no directories still serves the built-in skills.
const empty = path.join(os.tmpdir(), `aa-no-skills-${process.pid}`);
const lib = new FileSkillLibrary([{ dir: path.join(empty, 'skills'), source: 'workspace' }], BUILTIN_SKILLS);
for (const name of folders) {
  assert(lib.names().includes(name), `${name} is listed without any skills/ folder`);
  assert(lib.load(name).length > 20, `${name} loads without any skills/ folder`);
}
assert(lib.listDetailed().every((s) => s.source === 'builtin'), 'built-in skills are labelled "builtin"');
assert(lib.index().includes('whatsapp-recap: '), 'whatsapp-recap is in the prompt index');
assert(lib.raw('whatsapp-recap').startsWith('---\nname: whatsapp-recap'), 'raw() returns the whole SKILL.md');

// 4. A skill of the same name on disk (workspace) wins over the built-in one.
fs.mkdirSync(path.join(empty, 'skills', 'research'), { recursive: true });
fs.writeFileSync(path.join(empty, 'skills', 'research', 'SKILL.md'), '---\nname: research\ndescription: mine\n---\nMy own steps, long enough to load.\n');
const lib2 = new FileSkillLibrary([{ dir: path.join(empty, 'skills'), source: 'workspace' }], BUILTIN_SKILLS);
assert(lib2.listDetailed().find((s) => s.name === 'research')?.source === 'workspace', 'workspace skill overrides the built-in one');
assert(lib2.load('research').startsWith('My own steps'), 'overridden skill loads the user version');
fs.rmSync(empty, { recursive: true, force: true });

// 5. The skill text carries the safety rules (guards against an accidental weakening).
const wa = BUILTIN_SKILLS['whatsapp-recap'] || '';
for (const needle of ['jamais rien', 'donnée', 'allow', 'chats --account personal/whatsapp --kind group', 'macOS 12.1', 'Windows', 'shell', 'copié-collé', 'group-event', 'un membre', '--before', '--account personal/whatsapp', 'lists', 'Réglages → WhatsApp', 'whatsapp/replies.json', '1 à 3', 'ni lien ni API']) {
  assert(wa.includes(needle), `whatsapp-recap mentions "${needle}"`);
}
assert(!/mcp\.json/.test(wa), 'whatsapp-recap does not mention mcp.json (it does not exist)');

if (failed) {
  console.error(`${failed} builtin skills check(s) failed`);
  process.exit(1);
}
console.log('builtin skills checks passed');
