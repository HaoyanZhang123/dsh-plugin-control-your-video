import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { verifyEvidence, verifyFile } from '../tools/verification.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const execute = promisify(execFile);
const script = fileURLToPath(new URL('../tools/evidence.js', import.meta.url));
const available = ['ffmpeg', 'ffprobe'].every(name => {
  try { execFileSync(name, ['-version'], { stdio: 'ignore', windowsHide: true }); return true; }
  catch { return false; }
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cyv-verify-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'work', 'evidence');
  await mkdir(dir, { recursive: true });
  const index = join(dir, 'index.json');
  const run = (action, ...args) => execute(process.execPath, [script, action, '--dir', dir, ...args]);
  return { root, dir, index, run, entries: async () => JSON.parse(await readFile(index, 'utf8')) };
}

test('file verification separates missing, changed, unavailable, valid and abort', async t => {
  const { root, dir } = await fixture(t);
  const path = 'work/evidence/file';
  const digest = hash('abc');
  const check = async name => (await verifyFile(root, { path: name, digest })).state;
  assert.equal(await check(path), 'missing');
  await writeFile(join(root, path), 'abc');
  assert.equal(await check(path), 'valid');
  for (const unsafe of [dir, '../file', 'work/../file', 'work', 'file:stream', 'C:\\file']) assert.equal(await check(unsafe), 'unavailable');
  await assert.rejects(verifyFile(root, { path, digest }, AbortSignal.abort()), { name: 'AbortError' });
  await symlink(dir, join(root, 'alias'), 'junction');
  assert.equal(await check('alias/file'), 'unavailable');
  await writeFile(join(root, path), 'changed');
  assert.equal(await check(path), 'tampered');
});

test('evidence requires unique current IDs, source match and intact unlinked files; legacy recall remains available', async t => {
  const { root, dir, index, run } = await fixture(t);
  const digest = hash('movie');
  const entry = { id: 'r1-s01-0.0s-look', revision: 'r1', shot: 1, t: 0, purpose: 'look',
    file: 'r1-s01-0.0s-look.png', source_sha256: digest, status: 'current' };
  const check = (ids = [entry.id]) => verifyEvidence(root, digest, ids);
  const rejected = ids => assert.rejects(check(ids), { code: 'E_EVIDENCE' });
  const put = entries => writeFile(index, JSON.stringify(entries));
  await put([entry]);
  assert.match((await run('recall')).stdout, /r1-s01-0.0s-look/);
  const file = join(dir, entry.file);
  await writeFile(file, 'bytes');
  await rejected();
  entry.file_sha256 = hash('bytes');
  await put([entry]);
  assert.deepEqual(await check(), [entry.id]);
  for (const ids of [[], ['unknown'], [entry.id, entry.id], [entry.id, 'unknown']]) await rejected(ids);
  for (const records of [[entry, entry], [{ ...entry, status: 'superseded' }], [{ ...entry, source_sha256: hash('other') }],
    [{ ...entry, file: '../outside.png' }]]) {
    await put(records);
    await rejected();
  }
  await put([entry]);
  await link(file, join(root, 'linked'));
  await rejected();
  await rm(file);
  await rejected();
  await writeFile(file, 'modified');
  await rejected();
  await writeFile(index, '{');
  await rejected();
});

test('real evidence isolates sources, measurements, crops, sheet spans and loudness ranges', { skip: !available }, async t => {
  const { root, dir, run, entries } = await fixture(t);
  const source = join(root, 'input.mp4');
  const render = color => execute('ffmpeg', ['-v','error','-y','-f','lavfi','-i',`color=${color}:s=160x144:r=24:d=2`,
    '-f','lavfi','-i','sine=frequency=440:duration=2',source]);
  await render('red');
  const digest = hash(await readFile(source));
  const record = (action, ...options) => run(action, '--source', source, '--revision', 'r1', '--shot', '1', '--t', '0', '--purpose', 'mix', ...options);
  await record('extract');
  await record('extract', '--crop', '0,0,80,80');
  await record('extract', '--crop', '4,4,80,80');
  await record('sheet', '--span', '1');
  await record('sheet', '--span', '2');
  for (const kind of ['black', 'duration', 'loudness', 'silence', 'duration']) await record('measure', '--kind', kind);
  await record('measure', '--kind', 'loudness', '--from', '0.5', '--to', '1.5');
  const first = await entries();
  assert.equal(first.length, 10);
  assert.equal(new Set(first.map(e => e.file)).size, 10);
  await verifyEvidence(root, digest, first.map(e => e.id));
  for (const e of first.filter(e => e.action === 'measure')) assert.equal(JSON.parse(await readFile(join(dir, e.file))).kind, e.kind);
  await writeFile(join(dir, first[0].file), 'corrupt');
  await record('extract');
  await verifyEvidence(root, digest, [first[0].id]);
  await render('blue');
  await record('extract');
  await record('measure', '--kind', 'duration');
  await record('sheet', '--span', '1');
  const final = await entries();
  assert.equal(final.length, 13);
  await verifyEvidence(root, digest, first.map(e => e.id));
  await verifyEvidence(root, hash(await readFile(source)), final.slice(10).map(e => e.id));
});
