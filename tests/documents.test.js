import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspectDocuments, loadDocuments, saveDocuments } from '../tools/documents.js';
import { documentFixture } from './document-fixture.js';

const documents = documentFixture([2]);

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'cyv-docs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('legacy plan is untouched and partial sets never fall back or overwrite files', async t => {
  const root = await project(t);
  await writeFile(join(root, 'plan.md'), '旧方案');
  assert.equal(await loadDocuments(root), null);
  assert.deepEqual(await readdir(root), ['plan.md']);
  await writeFile(join(root, '创意文档.md'), '手稿');
  await assert.rejects(loadDocuments(root), /不完整/);
  await assert.rejects(saveDocuments(root, documents), /不完整/);
  assert.equal(await readFile(join(root, '创意文档.md'), 'utf8'), '手稿');
  assert.equal(await readFile(join(root, 'plan.md'), 'utf8'), '旧方案');
});

test('all three docs form one stable digest; preserve saved and externally edited versions', async t => {
  const root = await project(t);
  const saved = await saveDocuments(root, documents);
  assert.equal(saved.digest, createHash('sha256').update(saved.text).digest('hex'));
  for (const value of Object.values(documents)) assert.ok(saved.text.includes(value));
  assert.deepEqual(await loadDocuments(root), saved);
  assert.deepEqual(await saveDocuments(root, documents), saved);
  const revisions = join(root, '.cyv', 'revisions');
  assert.deepEqual(await readdir(revisions), [saved.digest]);
  await writeFile(join(root, '创意文档.md'), documents.brief + '\n偏好：用户手改');
  const edited = await loadDocuments(root);
  const patch = { ...documents, plan: documents.plan + '。' };
  for (const baseDigest of [undefined, saved.digest, null, 123, '']) {
    await assert.rejects(saveDocuments(root, { ...patch, baseDigest }), { code: 'E_DOCUMENT_CONFLICT' });
    assert.deepEqual(await loadDocuments(root), edited);
  }
  const second = await saveDocuments(root, { ...patch, brief: edited.brief, baseDigest: edited.digest });
  assert.equal(new Set([saved.digest, edited.digest, second.digest]).size, 3);
  for (const doc of [saved, edited, second]) assert.deepEqual(await loadDocuments(join(revisions, doc.digest)), doc);
  assert.deepEqual(await loadDocuments(root), second);
});

test('concurrent saves cannot mix versions or lose a successful snapshot', async t => {
  const root = await project(t);
  const attempts = await Promise.allSettled([documents, documentFixture([1, 2])]
    .map(doc => saveDocuments(root, doc)));
  const current = await loadDocuments(root);
  assert.ok(attempts.some(result => result.value?.digest === current.digest));
  for (const result of attempts) {
    if (result.status === 'rejected') assert.ok(['EEXIST', 'E_DOCUMENT_CONFLICT'].includes(result.reason.code));
    else assert.deepEqual(await loadDocuments(join(root, '.cyv', 'revisions', result.value.digest)), result.value);
  }
});

test('corrupt history is never silently replaced', async t => {
  const root = await project(t);
  const saved = await saveDocuments(root, documents);
  const path = join(root, '.cyv', 'revisions', saved.digest, '制作方案.md');
  await writeFile(path, '损坏');
  await assert.rejects(saveDocuments(root, { ...documentFixture([1, 2]), baseDigest: saved.digest }), /历史快照/);
  assert.equal(await readFile(path, 'utf8'), '损坏');
  assert.deepEqual(await loadDocuments(root), saved);
});

test('empty, oversized and invalid UTF-8 documents cannot overwrite existing files', async t => {
  const root = await project(t);
  const saved = await saveDocuments(root, documents);
  for (const brief of [undefined, '  ', '汉'.repeat(180000), '\ud800', 'a\0b']) {
    await assert.rejects(saveDocuments(root, { ...documents, brief }));
  }
  assert.deepEqual(await loadDocuments(root), saved);
  await writeFile(join(root, '分镜脚本.md'), Buffer.from([0xff]));
  await assert.rejects(loadDocuments(root));
  await assert.rejects(saveDocuments(root, documents));
});

test('links, directory junctions and interrupted writes fail closed', async t => {
  const root = await project(t), external = await project(t);
  await symlink(external, join(root, '.cyv'), 'junction');
  await assert.rejects(saveDocuments(root, documents), /链接/);
  assert.deepEqual(await readdir(external), []);
  const other = await project(t);
  await writeFile(join(external, 'source'), '原文');
  await link(join(external, 'source'), join(other, '创意文档.md'));
  await assert.rejects(saveDocuments(other, documents), /链接/);
  assert.equal(await readFile(join(external, 'source'), 'utf8'), '原文');
  await mkdir(join(other, '.cyv-documents.lock'));
  await assert.rejects(loadDocuments(other), /中断/);
  await assert.rejects(saveDocuments(other, documents), { code: 'EEXIST' });
});

test('joint inspection preserves plan report and verifies cross-document counts, durations and assets', () => {
  const good = inspectDocuments(documents);
  assert.equal(good.pass, true, JSON.stringify(good.findings));
  assert.deepEqual(good.declared, { totalSeconds: 2, shotCount: 1 });
  assert.equal(good.shots[0].durationSec, 2);
  assert.equal(good.review.required, true);
  assert.deepEqual(good.contract, { orientation: '横屏', audio: '无声' });
  for (const brief of ['总时长：3 秒', '总镜数：2', '全片时长：3 秒', '镜头总数：2', ' ']) {
    const report = inspectDocuments({ ...documents, brief: brief.trim() ? documents.brief + '\n' + brief : brief });
    assert.equal(report.pass, false);
    assert.equal(report.red, report.findings.filter(f => f.level === 'red').length);
  }
  assert.equal(inspectDocuments({ ...documents, storyboard: '无明细', plan: documents.storyboard }).pass, false);
  const shot = documents.storyboard.replace('本地代码绘制', '已有 assets/test.mp4');
  const missing = inspectDocuments({ ...documents, storyboard: shot }, { assetExists: () => false });
  assert.equal(missing.assets.blocked, 1);
  assert.equal(missing.pass, false);
});

test('older unstructured sets stay readable but cannot be approved or replace a new set', async t => {
  const root = await project(t);
  for (const file of ['创意文档.md', '制作方案.md', '分镜脚本.md']) await writeFile(join(root, file), '旧稿');
  const old = await loadDocuments(root);
  assert.equal(old.brief, '旧稿');
  assert.equal(inspectDocuments(old).pass, false);
  await assert.rejects(saveDocuments(root, documents), { code: 'E_DOCUMENT_CONFLICT' });
  const next = await saveDocuments(root, { ...documents, baseDigest: old.digest });
  assert.deepEqual(await loadDocuments(join(root, '.cyv', 'revisions', old.digest)), old);
  await assert.rejects(saveDocuments(root, { ...old, baseDigest: next.digest }), { code: 'E_DOCUMENT_FORMAT' });
  assert.deepEqual(await loadDocuments(root), next);
});

test('strong schema rejects malformed saves before publishing; optional values and extensions stay usable', async t => {
  const root = await project(t);
  const { brief, plan, storyboard } = documents;
  for (const patch of [
    { brief: brief.replace('用户需求：演示变化', '用户需求：待定') },
    { brief: brief.replace('禁止项：', '') },
    { brief: brief.replace('创意文档', '制作方案') },
    { plan: plan + '\n画幅：横屏' },
    { plan: plan.replace('横屏', '竖屏') },
    { plan: plan.replace('无声', '有声') },
    { plan: plan.replace('声音设计：', '声音设计：旁白') },
    { plan: plan.replace('2 秒', '2.001 秒') },
    { storyboard: storyboard.replace('验证|', '检查|') },
    { storyboard: storyboard.replace('|1|', '|99999999999999999999|') },
    { storyboard: storyboard.replace('2秒', '-2秒') },
    { storyboard: storyboard.replace('边缘|', '边缘|多余列|') },
    { storyboard: storyboard.replace('检查边缘', '不适用') },
    { storyboard: storyboard.replace('元素动效||', '元素动效|画外音|') },
  ]) {
    const candidate = { ...documents, ...patch };
    assert.equal(inspectDocuments(candidate).pass, false, JSON.stringify(patch));
    await assert.rejects(saveDocuments(root, candidate), { code: 'E_DOCUMENT_FORMAT' });
    assert.deepEqual(await readdir(root), []);
  }
  const extra = { brief: brief + '\n参考：本地草图', plan,
    storyboard: storyboard.replace('验证|','验证|字幕|').replace('|---|', '|---|---|').replace('检查边缘|','检查边缘|标题|') };
  const saved = await saveDocuments(root, extra);
  assert.equal(saved.storyboard, extra.storyboard);
});

test('sound design is conditional and may contain individual silent shots', () => {
  const doc = documentFixture([0.1, 0.2], { audio: '有声', orientation: '竖屏' });
  assert.equal(inspectDocuments(doc).pass, true);
  assert.equal(inspectDocuments({ ...doc, plan: doc.plan.replace('节拍提示', '') }).pass, false);
  for (const sound of ['', '待定', '不适用']) {
    assert.equal(inspectDocuments({ ...doc, storyboard: doc.storyboard.replace('节拍提示', sound) }).pass, false);
  }
  assert.equal(inspectDocuments({ ...doc, storyboard: doc.storyboard.replace('节拍提示', '静默') }).pass, true);
  assert.equal(inspectDocuments({ ...doc, storyboard: doc.storyboard.replaceAll('节拍提示', '静默') }).pass, false);
});

test('the published one-take example passes the actual save and load path', async t => {
  const root = await project(t);
  const contract = await readFile(new URL('../docs/三文档契约.md', import.meta.url), 'utf8');
  const examples = Array.from(contract.matchAll(/```markdown\r?\n([\s\S]*?)\r?\n```/g), hit => hit[1]);
  assert.equal(examples.length, 3);
  const [brief, plan, storyboard] = examples;
  const saved = await saveDocuments(root, { brief, plan, storyboard });
  const current = await loadDocuments(root);
  assert.deepEqual(current, saved);
  const report = inspectDocuments(current);
  assert.equal(report.pass, true);
  assert.deepEqual(report.declared, { totalSeconds: 8, shotCount: 1 });
});

test('declared existing inputs cannot be hidden behind a planned rendering step', () => {
  const plan = documents.plan.replace('程序绘制', '已有照片');
  const storyboard = documents.storyboard.replace('本地代码绘制||', '本地渲染|已有 assets/photo.png|');
  const inspect = (assetExists, change) => inspectDocuments({ ...documents, plan, storyboard, ...change }, { assetExists });
  assert.equal(inspect(() => false).pass, false);
  assert.equal(inspect(path => path === 'assets/photo.png').pass, true);
  assert.equal(inspect(() => true, { plan: plan.replace('已有照片', '') }).pass, false);
  assert.equal(inspect(() => true, { storyboard: storyboard.replace('assets/photo.png', '照片') }).pass, false);
});
