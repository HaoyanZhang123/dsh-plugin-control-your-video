import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';
import { documentFixture } from './document-fixture.js';

test('registered media path activates only the exact committed plan and blocks stale grants', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'cyv-media-activation-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const agent = { id: 'root', session: { header: { id: 's', origin: 'root' } } };
  const grants = new Map(), projects = new Map();
  let tool, fail = false, yes = true, approvals = 0, sent = 0;
  const provider = { id: 'mock', models: [{ id: 'image', capabilities: ['image'] }], estimate: () => 6,
    generate: () => { sent++; return { mime: 'image/png', bytes: Buffer.from('89504e470d0a1a0a', 'hex') }; } };
  await apply({
    agents: { get: () => agent }, tools: { register: def => { if (def.name === 'cyv') tool = def; } },
    get: name => name === 'controlYourVideoMediaProviders' ? [provider] : undefined,
    workingDirectory: { get: () => workspace },
    userQuestions: { ask: async ({ questions: [q] }) => {
      approvals++;
      return { answers: [{ id: q.id, selected: yes ? [q.intent.approve] : [] }] };
    } },
    controlYourVideoStore: {
      locks: new Set(), get: key => projects.get(key),
      put: async (key, record) => {
        if (fail) throw new Error('simulated commit failure');
        projects.set(key, record);
      },
      mediaGrants: { get: key => grants.get(key), put: async (key, record) => { grants.set(key, record); } },
    },
  });
  const run = async (action, args = {}) => JSON.parse(await tool.execute({ action, project: 'film', ...args },
    { agent, callId: 'fixture', signal: new AbortController().signal }));
  const scope = { provider: 'mock', model: 'image', purpose: '测试图', currency: 'CNY', costLimit: 10 };
  const approve = (...media) => run('approve_plan', { external: { engine: 'fixture',
    canvas: { width: 320, height: 180, fps: 24 }, audio: 'none' }, sampleShots: [1], media });
  const generate = (grantId, operationId = 'asset') => run('generate_one_asset', { ...scope, grantId, operationId, text: 'fixture' });
  await run('create');
  await run('creative', { direction: 'fixture' });
  const docs = documentFixture();
  docs.plan = docs.plan.replace('费用与外发：无', '费用与外发：按审批明细发送提示词');
  await run('save_documents', docs);
  const old = (await approve({ ...scope, costLimit: 4 })).media[0].grantId;
  const before = approvals;
  await assert.rejects(approve(scope, { ...scope, model: 'missing' }));
  assert.equal(approvals, before);
  fail = true;
  await assert.rejects(approve(scope), /commit failure/);
  fail = false;
  const staged = Object.keys([...grants.values()][0].grants).find(id => id !== old);
  assert.ok(staged);
  await assert.rejects(generate(staged));
  await assert.rejects(generate(old), /remaining budget/);
  assert.equal(sent, 0);
  const current = (await approve(scope)).media[0].grantId;
  await assert.rejects(generate(staged));
  assert.equal((await generate(current)).remaining, 4);
  assert.equal((await approve(scope)).media[0].remaining, undefined);
  yes = false;
  assert.equal((await approve({ ...scope, costLimit: 20 })).approved, false);
  provider.estimate = () => 1;
  await assert.rejects(generate(current, 'after-decline'));
  assert.equal(sent, 1);
});
