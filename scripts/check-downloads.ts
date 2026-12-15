/** Checks for src/downloads.ts (shared by the local engine and the optional video module). */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DownloadError, downloadFile, extractArchive, gunzipFile, sha256File, tarProgram } from '../src/downloads.ts';
import { EngineError, downloadFile as engineDownload } from '../src/local-engine.ts';

let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}

assert(EngineError === DownloadError && engineDownload === downloadFile, 'local-engine re-exports the shared helpers');
assert(tarProgram('win32', 'C:\\Windows') === 'C:\\Windows\\System32\\tar.exe', 'Windows uses the System32 bsdtar explicitly');
assert(tarProgram('darwin') === 'tar' && tarProgram('linux') === 'tar', 'macOS/Linux use tar from PATH');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-dl-'));
try {
  // gunzip
  const payload = Buffer.from('bonjour '.repeat(1000));
  fs.writeFileSync(path.join(dir, 'a.gz'), zlib.gzipSync(payload));
  await gunzipFile(path.join(dir, 'a.gz'), path.join(dir, 'out', 'a.bin'));
  assert(fs.readFileSync(path.join(dir, 'out', 'a.bin')).equals(payload), 'gunzip restores the bytes');
  assert(!fs.existsSync(path.join(dir, 'out', 'a.bin.part')), 'no .part left after gunzip');
  fs.writeFileSync(path.join(dir, 'bad.gz'), 'not gzip');
  let code = '';
  try {
    await gunzipFile(path.join(dir, 'bad.gz'), path.join(dir, 'out', 'bad.bin'));
  } catch (e: any) {
    code = e.code;
  }
  assert(code === 'extract_failed' && !fs.existsSync(path.join(dir, 'out', 'bad.bin.part')), 'bad gzip fails cleanly');

  // extract (tar.gz built with the system tar), with and without an entry list
  fs.mkdirSync(path.join(dir, 'src', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'bin', 'tool'), 'x');
  fs.writeFileSync(path.join(dir, 'src', 'README'), 'y');
  const t = spawnSync('tar', ['-czf', path.join(dir, 'p.tar.gz'), '-C', path.join(dir, 'src'), 'bin', 'README']);
  if (t.status === 0) {
    extractArchive(path.join(dir, 'p.tar.gz'), path.join(dir, 'x1'));
    assert(fs.existsSync(path.join(dir, 'x1', 'bin', 'tool')) && fs.existsSync(path.join(dir, 'x1', 'README')), 'extracts the whole archive');
    extractArchive(path.join(dir, 'p.tar.gz'), path.join(dir, 'x2'), ['bin/tool']);
    assert(fs.existsSync(path.join(dir, 'x2', 'bin', 'tool')) && !fs.existsSync(path.join(dir, 'x2', 'README')), 'extracts only the kept entries');
    let ex = '';
    try {
      extractArchive(path.join(dir, 'missing.tar.gz'), path.join(dir, 'x3'));
    } catch (e: any) {
      ex = e.code;
    }
    assert(ex === 'extract_failed', 'a missing archive is reported as extract_failed');
  }
  assert((await sha256File(path.join(dir, 'src', 'README'))) === 'a1fce4363854ff888cff4b8e7875d600c2682390412a8cf79b37d0b11148b0fa', 'sha256File');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

if (failed) {
  console.error(`check-downloads: ${failed} failure(s)`);
  process.exit(1);
}
console.log('check-downloads: ok');
