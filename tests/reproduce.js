// Offline fixture only. No renderer, real Host approval, credentials or external provider.
import { mkdtemp,readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { startTrace, observe, finishTrace, exportTrace } from '../tools/trace.js';

const root=await mkdtemp(join(process.cwd(),'cyv-mock-'));
for (const timeout of [false,true]) {
  const {traceId}=await startTrace(root,{taskId:'fixture-01',configId:'mock',recording:'research'});
  const mock={technical:'valid',current:true,content:'agent-reviewed',path:'output/video-00000000-0000-4000-8000-000000000001.mp4',digest:'a'.repeat(64),planDigest:'b'.repeat(64)};
  await observe(root,traceId,'host_tool',async()=>({failed:false}),{recording:'research',callId:'mock-call',args:{hostTool:'skill',skill:'video-plan'}});
  await observe(root,traceId,'check_plan',async()=>({pass:true,digest:mock.planDigest}));
  const run=observe(root,traceId,'render_full',async()=>{
    if(timeout) throw Object.assign(new Error('PRIVATE_TOKEN C:\\Users\\private'),{code:'E_TIMEOUT'});
    return mock;
  });
  if(timeout) await assert.rejects(run,{code:'E_TIMEOUT'}); else {
    await run;
    await observe(root,traceId,'review_full',async()=>({passed:true,planDigest:mock.planDigest}),
      {recording:'research',args:{evidenceIds:['mock-evidence'],findings:'PRIVATE_TOKEN'}});
    await observe(root,traceId,'verify_delivery',async()=>mock);
  }
  const verification=timeout?null:mock;
  await finishTrace(root,traceId,verification);
  const out=await exportTrace(root,traceId,verification);
  const folder=join(root,out.directory);
  assert.equal(out.manifest.status,timeout?'failed':'verified');
  const text=await readFile(join(folder,'events.jsonl'),'utf8');
  assert.doesNotMatch(text+JSON.stringify(out.manifest),/PRIVATE_TOKEN|Users/);
  console.log('MOCK',out.manifest.status,folder);
}
