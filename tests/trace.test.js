import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTrace,observe,finishTrace,exportTrace,getTraceMode } from '../tools/trace.js';
const rootOf=async t=>{const root=await mkdtemp(join(tmpdir(),'cyv-unit-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;};
const fake={path:'output/video-00000000-1111-2222-3333-444444444444.mp4',digest:'a'.repeat(64),planDigest:'b'.repeat(64),current:true,technical:'valid',content:'agent-reviewed'};
test('paired traces separate retries and never export private error text', async t=>{
 const root=await rootOf(t), input={taskId:'SECRET',configId:'SECRET',inputRevision:2};
 const a=await startTrace(root,input), b=await startTrace(root,input);
 assert.equal(a.task,b.task);assert.notEqual(a.traceId,b.traceId);
 for(const id of [a.traceId,b.traceId]){
   await assert.rejects(observe(root,id,'render_full',async()=>{throw Object.assign(new Error('SECRET C:\\Users\\person'),{code:'E_TIMEOUT'});}));
   if(id===b.traceId) await observe(root,id,'render_full',async()=>fake);
   await finishTrace(root,id,fake);
   const out=await exportTrace(root,id,fake);
   assert.equal(out.manifest.status,id===a.traceId?'failed':'verified');
   const text=await readFile(join(root,out.directory,'events.jsonl'),'utf8');
   assert.doesNotMatch(text+JSON.stringify(out.manifest),/SECRET|Users/);
   const events=text.trim().split('\n').map(s=>JSON.parse(s));
   assert.equal(events.filter(e=>e.state==='failed').length,1);
   assert.equal(events.at(-2).attempt,id===a.traceId?1:2);
   assert.equal(events.at(-1).state,id===a.traceId?'skipped':'ok');
 }
});
test('cancel, uncertain media and stale file cannot pass delivery',async t=>{
 const root=await rootOf(t);
  for(const [name,error,expected] of [['render_full',new DOMException('stop','AbortError'),'cancelled'],['generate_one_asset',Object.assign(new Error('reconciliation'),{code:'E_RECONCILE'}),'unknown'],['verify_delivery',null,'incomplete']]){
  const {traceId:id}=await startTrace(root);
  await observe(root,id,name,async()=>{if(error)throw error;return fake;}).catch(()=>{});
  await finishTrace(root,id,fake);
  assert.equal((await exportTrace(root,id,fake)).manifest.status,expected);
 }
});
test('broken diagnostic log is not authorization or a reason to repeat operations',async t=>{
 const root=await rootOf(t), {traceId:id}=await startTrace(root);
 await writeFile(join(root,'.cyv','runs',id,'000000001.event'),'not JSON');
 let count=0;await observe(root,id,'render_full',async()=>{count++;return fake;});
 assert.equal(count,1);await assert.rejects(finishTrace(root,id,fake));
});

const readEvents = async (root, id) => (await readFile(join(root, '.cyv', 'runs', id, 'head.json'), 'utf8')
  ? (await readdir(join(root, '.cyv', 'runs', id))).filter(name => name.endsWith('.event')).sort()
    .map(async name => JSON.parse(await readFile(join(root, '.cyv', 'runs', id, name), 'utf8'))) : []).reduce(async (all, item) => [...await all, await item], Promise.resolve([]));

test('normal is lightweight, research is double-gated and persists only allowed anonymous facts', async t => {
  const root = await rootOf(t);
  assert.equal((await startTrace(root)).recording, 'normal');
  await assert.rejects(startTrace(root, {recording:'private'}), /Invalid/);
  const normal = await startTrace(root, {taskId:'private-task'});
  assert.equal(await getTraceMode(root, normal.traceId), 'normal');
  let touched = 0;
  await observe(root, normal.traceId, 'read_reference', async () => { touched++; return 'text'; }, {recording:'research',args:{source:'docs/编写规范.md'}});
  await observe(root, normal.traceId, 'host_tool', async () => { touched++; return {failed:false}; }, {recording:'research',args:{hostTool:'read',path:'PRIVATE_PATH'}});
  assert.equal(touched, 2);
  assert.equal((await readEvents(root, normal.traceId)).length, 0, 'normal never records extra/host_tool');
  await observe(root, normal.traceId, 'verify_delivery', async () => fake);
  await observe(root, normal.traceId, 'read_reference', async () => 'text', {recording:'research',args:{source:'PRIVATE_REFERENCE'}});
  await observe(root, normal.traceId, 'host_tool', async () => ({failed:false}), {recording:'research',args:{hostTool:'pwsh'}});
  const normalEvents = await readEvents(root, normal.traceId);
  assert.equal(normalEvents.filter(e => e.stage === 'verify_delivery').length, 2);
  assert.equal(normalEvents.some(e => e.research), false);
  assert.doesNotMatch(JSON.stringify(normalEvents), /PRIVATE|text/);

  const research = await startTrace(root, {recording:'research'});
  assert.equal(await getTraceMode(root, research.traceId), 'research');
  const meta = {callId:'host-call',recording:'research',args:{hostTool:'skill',skill:'video-plan',prompt:'SECRET PROMPT',command:'SECRET COMMAND'}};
  await observe(root, research.traceId, 'host_tool', async () => ({failed:false}), meta);
  await observe(root, research.traceId, 'host_tool', async () => ({failed:true}), {...meta, args:{hostTool:'read',path:'SECRET_PATH'}});
  await observe(root, research.traceId, 'read_reference', async () => 'SECRET_RETURN_CANARY', {recording:'research',
    args:{source:'skills/video-plan/SKILL.md'}});
  await observe(root, research.traceId, 'extract', async () => '已抽取：r1-s01-0.0s-look.png\nSECRET_RETURN_CANARY',
    {recording:'research', args:{revision:'r1',shot:1,t:0,purpose:'look',source:'PRIVATE_INPUT'}});
  await observe(root, research.traceId, 'review_sample', async () => ({passed:true,planDigest:'a'.repeat(64)}),
    {recording:'research', args:{evidenceIds:['r1-s01-0.0s-look'],findings:'SECRET_FINDINGS'}});
  const events = await readEvents(root, research.traceId);
  assert.equal(events.length, 10);
  const failed = events.find(e => e.state === 'failed');
  assert.equal(failed.research.host_tool, 'read');
  assert.equal(failed.research.skill, null);
  assert.equal(events.find(e => e.stage === 'host_tool' && e.state === 'ok').research.skill, 'video-plan');
  const extract = events.find(e => e.stage === 'extract' && e.state === 'ok');
  const reference = events.find(e => e.stage === 'read_reference' && e.state === 'ok');
  assert.equal(extract.research.evidence_refs.length, 1);
  assert.match(reference.research.reference_ref, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(events), /SECRET|PRIVATE_INPUT|SECRET_RETURN_CANARY/);
  const other = await startTrace(root, {recording:'research'});
  await observe(root, other.traceId, 'extract', async () => '已抽取：r1-s01-0.0s-look.png', {recording:'research',
    args:{revision:'r1',shot:1,t:0,purpose:'look'}});
  await observe(root, other.traceId, 'read_reference', async () => 'other', {recording:'research',
    args:{source:'skills/video-plan/SKILL.md'}});
  const combined = [...events, ...await readEvents(root, other.traceId)];
  assert.equal(new Set(combined.filter(e => e.stage === 'extract' && e.state === 'ok').map(e => e.research.evidence_refs[0])).size, 1,
    '同一声明证据可跨版本配对');
  assert.equal(new Set(combined.filter(e => e.stage === 'read_reference' && e.state === 'ok')
    .map(e => e.research.reference_ref)).size, 1, '同一包内参考可跨版本配对');
});

test('an allowed host tool with missing research consent is not recorded, and extra outputs are not falsely unknown', async t => {
  const root = await rootOf(t), {traceId} = await startTrace(root, {recording:'research'});
  await observe(root, traceId, 'host_tool', async () => ({failed:true}), {args:{hostTool:'pwsh'}});
  await observe(root, traceId, 'host_tool', async () => ({failed:false}), {recording:'research',args:{hostTool:'shell'}});
  await observe(root, traceId, 'read_plan', async () => raw, {recording:'research'});
  const events = await readEvents(root, traceId);
  assert.deepEqual(events.filter(e => e.state !== 'started').map(e => [e.stage,e.state]), [['read_plan','ok']]);
});

const raw = '# text plan\nDo not export this';

test('concurrent starts and endings pair by invocation, finalization requires no active actions', async t => {
  const root = await rootOf(t), {traceId} = await startTrace(root);
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  const one = observe(root, traceId, 'extract', async () => { entered.resolve(); await gate.promise; return {}; });
  await entered.promise;
  await observe(root, traceId, 'measure', async () => ({kind:'duration'}));
  gate.resolve();
  await one;
  await finishTrace(root, traceId, fake);
  const events = await readEvents(root, traceId);
  assert.equal(events.length, 5);
  assert.equal(events[0].state, 'started');
  assert.equal(events[0].stage, 'extract');
  assert.equal(events[2].stage, 'measure');
  assert.equal(events[2].state, 'ok');
  assert.equal(events[3].stage, 'extract');
  assert.equal(events[3].state, 'ok');
  assert.equal(events[3].attempt, events[0].attempt);
  assert.equal(events[3].call_id, events[0].call_id);
  assert.notEqual(events[3].call_id, events[2].call_id);
  await assert.rejects(getTraceMode(root, traceId));
});

test('lost or torn journal tails and a surviving writer lock fail closed without re-running work', async t => {
  const root = await rootOf(t), {traceId} = await startTrace(root);
  await observe(root, traceId, 'render_full', async () => fake);
  await observe(root, traceId, 'check_plan', async () => ({pass:true}));
  const folder = join(root,'.cyv','runs',traceId);
  const original = await readFile(join(folder,'head.json'));
  const last = join(folder,'000000004.event');
  const originalLast = await readFile(last);
  await rm(last);
  await assert.rejects(finishTrace(root, traceId, fake));
  await writeFile(last, '{"not":"complete"}\n');
  await assert.rejects(finishTrace(root, traceId, fake));
  await rm(last);
  await writeFile(join(folder,'head.json'), original);
  await writeFile(last, (await readFile(join(folder,'000000003.event'),'utf8')).replace('"seq":3','"seq":4'));
  await assert.rejects(finishTrace(root, traceId, fake));
  await rm(last);
  await writeFile(last, originalLast);
  await writeFile(join(folder,'head.json'), original);
  await writeFile(join(folder,'999999999.pending'), '{}');
  await assert.rejects(finishTrace(root, traceId, fake));
  await rm(join(folder,'999999999.pending'));
  await mkdir(join(folder,'.writer'));
  await assert.rejects(finishTrace(root, traceId, fake));
  await rmdir(join(folder,'.writer'));
  assert.equal((await finishTrace(root, traceId, fake)).delivery, 'ok');
});

test('a crash after a start event cannot be finalized or exported; its work is not retried by trace', async t => {
  const root = await rootOf(t), {traceId} = await startTrace(root);
  let calls = 0;
  const output = await observe(root, traceId, 'render_full', async () => { calls++; await mkdir(join(root,'.cyv','runs',traceId,'.writer')); return fake; });
  assert.equal(calls, 1);
  assert.equal(output.digest, fake.digest);
  const folder = join(root,'.cyv','runs',traceId);
  await rmdir(join(folder,'.writer'));
  assert.equal((await readEvents(root,traceId)).length, 1);
  await assert.rejects(finishTrace(root,traceId,fake));
  await assert.rejects(exportTrace(root,traceId,fake));
  assert.equal(calls,1);
});

test('delivery verification requires agent-reviewed content and remains distinct from unknown reconciliation', async t => {
  const root = await rootOf(t);
  for (const content of [undefined,'unreviewed','failed','evidence-invalid']) {
    const {traceId} = await startTrace(root);
    const verification = {...fake,content};
    await observe(root, traceId, 'render_full', async () => fake);
    await finishTrace(root, traceId, verification);
    assert.equal((await exportTrace(root, traceId, verification)).manifest.status,'incomplete',String(content));
  }
  const {traceId} = await startTrace(root);
  await observe(root, traceId, 'render_full', async () => fake);
  await observe(root, traceId, 'verify_delivery', async () => ({...fake,content:'unreviewed'}));
  await observe(root, traceId, 'review_full', async () => ({passed:true,planDigest:fake.planDigest}));
  await observe(root, traceId, 'verify_delivery', async () => fake);
  await finishTrace(root,traceId,fake);
  const exported = await exportTrace(root,traceId,fake);
  assert.equal(exported.manifest.status,'verified');
  assert.equal(exported.manifest.artifacts.length,1);

  const uncertain = await startTrace(root);
  await observe(root, uncertain.traceId, 'generate_one_asset', async () => {throw Object.assign(new Error('PRIVATE_DETAIL'), {code:'E_RECONCILE'});}).catch(()=>{});
  await observe(root, uncertain.traceId, 'render_full', async () => fake);
  await finishTrace(root,uncertain.traceId,fake);
  const result = await exportTrace(root,uncertain.traceId,fake);
  assert.equal(result.manifest.status,'unknown');
  assert.equal(result.manifest.reconciliation_required,true);
  assert.equal(result.manifest.verification.content,'agent-reviewed');
  assert.doesNotMatch(await readFile(join(root,result.directory,'events.jsonl'),'utf8'),/PRIVATE_DETAIL/);
});

test('export is immutable and carries verifiable chain metadata', async t => {
  const root = await rootOf(t), {traceId} = await startTrace(root);
  await observe(root,traceId,'render_full',async()=>fake);
  await finishTrace(root,traceId,fake);
  const first = await exportTrace(root,traceId,fake);
  const second = await exportTrace(root,traceId,fake);
  assert.notEqual(first.directory, second.directory);
  assert.equal(first.manifest.chain,second.manifest.chain);
  assert.equal(first.manifest.event_count,3);
  assert.equal((await finishTrace(root,traceId,fake)).delivery, 'ok');
  assert.equal((await exportTrace(root,traceId,fake)).manifest.status,'verified');
});

test('known failures may be corrected only by a later success of the same stage; unknown blocks even after success', async t => {
  const root = await rootOf(t);
  const corrected = await startTrace(root);
  await observe(root, corrected.traceId, 'render_full', async () => {throw Object.assign(new Error('SECRET token'),{code:'E_RENDER'});}).catch(()=>{});
  await observe(root, corrected.traceId, 'render_full', async () => fake);
  await observe(root, corrected.traceId, 'verify_delivery', async () => ({...fake,content:'unreviewed'}));
  await observe(root, corrected.traceId, 'review_full', async () => ({passed:true,planDigest:fake.planDigest}));
  await observe(root, corrected.traceId, 'verify_delivery', async () => fake);
  await finishTrace(root, corrected.traceId, fake);
  const out = await exportTrace(root, corrected.traceId, fake);
  assert.equal(out.manifest.status,'verified');
  const events = await readEvents(root, corrected.traceId);
  assert.equal(events.filter(e => e.state === 'failed').length,1);
  assert.equal(events.filter(e => e.state === 'blocked').length,1);
  assert.doesNotMatch(JSON.stringify(out.manifest),/SECRET/);
  const unknown = await startTrace(root);
  await observe(root, unknown.traceId, 'generate_one_asset', async () => {throw Object.assign(new Error('timed out'),{code:'E_RECONCILE'});}).catch(()=>{});
  await observe(root, unknown.traceId, 'generate_one_asset', async () => fake);
  await observe(root, unknown.traceId, 'render_full', async () => fake);
  await finishTrace(root, unknown.traceId, fake);
  assert.equal((await exportTrace(root, unknown.traceId, fake)).manifest.status,'unknown');
  const stale = await startTrace(root);
  await observe(root, stale.traceId, 'render_full', async () => fake);
  await finishTrace(root, stale.traceId, fake);
  assert.equal((await exportTrace(root, stale.traceId, {...fake,current:false})).manifest.status,'outdated');
});
