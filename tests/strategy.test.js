import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';

// 静态契约检查；真实决策与作品效果另见 video-strategy.md。
const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('creation guidance retains eight skills and does not require the retired asset collection', async () => {
  const root = new URL('../skills/', import.meta.url);
  const dirs = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory());
  assert.deepEqual(dirs.map(entry => entry.name).sort(), [
    'video-craft', 'video-intent', 'video-library', 'video-plan', 'video-release', 'video-review',
    'video-skill-authoring', 'video-types',
  ]);
  for (const dir of dirs) {
    for (const path of await readdir(new URL(`${dir.name}/`, root), { recursive: true })) {
      if (!path.endsWith('.md')) continue;
      const text = await read(`skills/${dir.name}/${path.replaceAll('\\', '/')}`);
      assert.doesNotMatch(text, /10-gongnyang|637 张卡|`资产：/, `${dir.name}/${path}`);
    }
  }
});

test('persona, plan skill and contract agree on mandatory documents and distinct approval actors', async () => {
  for (const path of ['cordis.patch.yml', 'skills/video-plan/SKILL.md', 'docs/编写规范.md']) {
    const text = await read(path);
    for (const word of ['创意文档.md', '制作方案.md', '分镜脚本.md', 'save_documents', 'auto', 'smart', 'deep',
      'set_mode', 'review_sample', 'approve_sample', 'verify_delivery']) assert.ok(text.includes(word), `${path}: missing ${word}`);
    assert.doesNotMatch(text, /单一 `plan\.md`|同一份 plan\.md/);
  }
  const sample = await read('skills/video-plan/references/sample.md');
  assert.match(sample, /shortDraft/);
  assert.match(sample, /无媒体.+5 秒/);
  const review = await read('skills/video-review/SKILL.md');
  for (const field of ['evidenceIds', 'findings', 'passed']) assert.ok(review.includes(field));
});
