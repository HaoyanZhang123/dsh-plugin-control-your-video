import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

const digestPattern = /^[a-f0-9]{64}$/;

// Never treat an unreadable or redirected file as a verified artifact. Resolve
// each component separately so even a junction pointing inside is rejected.
async function inspectFile(root, relative, read) {
  if (!isAbsolute(root) || typeof relative !== 'string' || /[:\x00]/.test(relative)) throw new Error('Unsafe path');
  const parts = relative.split(/[\\/]/);
  if (parts.some(name => !name || /[. ]$/.test(name))) throw new Error('Unsafe component');
  let file = resolve(root);
  for (const part of parts) {
    const dir = await lstat(file);
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error('Unsafe directory');
    file = join(file, part);
  }
  const before = await lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw new Error('Unsafe file');
  const handle = await open(file, 'r');
  try {
    const same = stat => stat.isFile() && stat.dev === before.dev && stat.ino === before.ino &&
      stat.size === before.size && stat.mtimeNs === before.mtimeNs && stat.nlink === 1n;
    if (!same(await handle.stat({ bigint: true }))) throw new Error('File changed');
    const result = await read(handle, Number(before.size));
    if (!same(await lstat(file, { bigint: true }))) throw new Error('File changed');
    return result;
  } finally {
    await handle.close();
  }
}

export async function verifyFile(root, artifact, signal) {
  signal?.throwIfAborted();
  if (typeof artifact?.digest !== 'string' || !digestPattern.test(artifact.digest)) return { state: 'unavailable' };
  try {
    const result = await inspectFile(root, artifact.path, async (handle, bytes) => {
      const hash = createHash('sha256');
      for await (const chunk of handle.createReadStream({ signal, autoClose: false })) hash.update(chunk);
      const digest = hash.digest('hex');
      return { state: digest === artifact.digest ? 'valid' : 'tampered', digest, bytes };
    });
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    return { state: error.code === 'ENOENT' ? 'missing' : 'unavailable' };
  }
}

// Caller must verify the source artifact itself first. Legacy entries stay
// readable by recall, but without a file digest they need fresh extraction.
export async function verifyEvidence(root, digest, evidenceIds, {visual=false}={}) {
  const invalid = () => Object.assign(new Error('证据缺失、已变更或不属于当前版本，请重新取证。'), { code: 'E_EVIDENCE' });
  if (typeof digest !== 'string' || !digestPattern.test(digest) || !Array.isArray(evidenceIds) || !evidenceIds.length ||
      new Set(evidenceIds).size !== evidenceIds.length || evidenceIds.some(id => typeof id !== 'string' || !id.trim())) throw invalid();
  const ids = [...evidenceIds];
  const dir = 'work/evidence';
  try {
    const entries = await inspectFile(root, `${dir}/index.json`, async handle => JSON.parse(await handle.readFile('utf8')));
    if (!Array.isArray(entries)) throw invalid();
    let hasFrame=false;
    for (const id of ids) {
      const matches = entries.filter(entry => entry.id === id);
      const [entry] = matches;
      if (matches.length !== 1 || entry.status !== 'current' || entry.source_sha256 !== digest ||
          !/^[a-zA-Z0-9_.-]+\.(png|json)$/.test(entry.file) || entry.file === 'index.json' ||
          ![`${id}.png`, `${id}.json`].includes(entry.file)) throw invalid();
      const result = await verifyFile(root, { path: `${dir}/${entry.file}`, digest: entry.file_sha256 });
      if (result.state !== 'valid' || !result.bytes) throw invalid();
      if (visual && ['extract','sheet'].includes(entry.action) && entry.file.endsWith('.png')) {
        hasFrame ||= await inspectFile(root,`${dir}/${entry.file}`,async handle=>{
          const header=Buffer.alloc(8);
          await handle.read(header,0,8,0);
          return header.toString('hex')==='89504e470d0a1a0a';
        });
      }
    }
    if (visual && !hasFrame) throw invalid();
    return ids;
  } catch {
    throw invalid();
  }
}
