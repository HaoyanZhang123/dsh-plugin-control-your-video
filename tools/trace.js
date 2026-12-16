import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lstat, mkdir, readFile, readdir, rename, rmdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const digest = value => typeof value === 'string' && hex.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const modes = ['normal', 'research'];
const main = ('creative save_plan save_documents check_plan approve_plan prepare_run register_artifact render_sample approve_sample '
  + 'hold_sample review_sample review_full render_full revise_full verify_delivery generate_one_asset approve_media import_assets '
  + 'subtitle_edit set_mode extract sheet measure plan-check save_experience').split(' ');
const extra = 'create open status read_plan read_reference read_experience list_assets local_capabilities media_models recall host_tool'.split(' ');
const hostTools = 'skill pwsh bash web_search web_fetch read write edit apply_patch subagent workflow ask_user_question'.split(' ');
const skills = 'intent plan craft types review release library skill-authoring'.split(' ').map(name => 'video-' + name);
const codes = 'E_TIMEOUT E_CANCELLED E_VERIFY E_ABORTED E_RENDER E_ASSET E_SPEC E_EVIDENCE E_PATH E_UNKNOWN E_RECONCILE E_OUTPUT_EXISTS E_TOOL E_OPTIONS'.split(' ');
const errors = ['failed', 'unknown', 'cancelled', 'declined', 'blocked'];
const outputFile = /^output\/(sample|video|subtitle)-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.mp4$/;
const technical = ['valid', 'missing', 'tampered', 'unavailable'];
const content = ['agent-reviewed', 'failed', 'unreviewed', 'evidence-invalid'];
const componentNames = ['entry', 'preset', 'skills', 'tools', 'docs'];
const eventKeys = 'seq stage state attempt at code plan_revision artifact elapsed_ms file reserved currency call_id technical current content'.split(' ');
const researchKeys = 'host_call host_tool skill operation_ref stage_run_ref evidence_refs reference_ref feedback_ref source_ref mode phase role decision actor retry_of'.split(' ');
const eventName = n => String(n).padStart(9, '0') + '.event';
const create = (file, value) => writeFile(file, JSON.stringify(value) + '\n', { flag: 'wx' });
const exact = (obj, keys) => obj && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
function check(ok) { if (!ok) throw new Error('Invalid or incomplete CYV trace.'); }

async function directory(root, names, createNew = false) {
  for (const part of ['', ...names]) {
    root = join(root, part);
    if (part && createNew) await mkdir(root).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const stat = await lstat(root);
    check(stat.isDirectory() && !stat.isSymbolicLink());
  }
  return root;
}
async function read(file) {
  const stat = await lstat(file);
  check(stat.isFile() && stat.nlink === 1 && stat.size < 1e6);
  return JSON.parse(await readFile(file, 'utf8'));
}
async function build() {
  const base = fileURLToPath(new URL('../', import.meta.url));
  const groups = { entry: ['index.js', 'client.js', 'package.json'], preset: ['cordis.patch.yml'] };
  for (const folder of ['skills', 'tools', 'docs']) {
    groups[folder] = (await readdir(join(base, folder), { recursive: true }))
      .filter(name => /\.(js|md)$/.test(name)).map(name => folder + '/' + name.replaceAll('\\', '/'));
  }
  const components = {};
  for (const [group, names] of Object.entries(groups)) {
    const h = createHash('sha256');
    for (const name of names.sort()) h.update(name).update(hash(await readFile(join(base, name))));
    components[group] = h.digest('hex');
  }
  return { build: hash(JSON.stringify(components)), components };
}

export async function startTrace(root, { taskId, inputRevision = 1, configId, recording = 'normal' } = {}) {
  check(modes.includes(recording) && Number.isSafeInteger(inputRevision) && inputRevision > 0);
  check(configId === undefined || (typeof configId === 'string' && configId.length > 0 && configId.length <= 200));
  const base = await directory(root, ['.cyv', 'runs'], true);
  if (taskId === undefined) {
    const file = join(root, '.cyv', 'task.json');
    await create(file, randomUUID()).catch(error => { if (error.code !== 'EEXIST') throw error; });
    taskId = await read(file);
    check(typeof taskId === 'string' && uuid.test(taskId));
  }
  check(typeof taskId === 'string' && taskId.length > 0 && taskId.length <= 200);
  const id = randomUUID(), folder = join(base, id);
  const plugin = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
  const header = { schema_version: 2, task_id: hash(taskId), input_revision: inputRevision, run_id: id, recording,
    started_at: now(), plugin, ...await build(), node: process.versions.node, config_id: configId ? hash(configId) : null };
  await mkdir(folder);
  await create(join(folder, 'header.json'), header);
  await create(join(folder, 'head.json'), { count: 0, chain: hash(JSON.stringify(header)) });
  return { traceId: id, task: header.task_id, inputRevision, recording };
}

function validateEvent(e, seq, recording) {
  const enriched = Object.hasOwn(e, 'research');
  check(exact(e, enriched ? [...eventKeys, 'research'] : eventKeys));
  check(e.seq === seq && [...main, ...extra, 'delivery'].includes(e.stage));
  check(['started', 'ok', 'reused', 'skipped', ...errors].includes(e.state));
  check(Number.isSafeInteger(e.attempt) && e.attempt > 0 && digest(e.call_id));
  check(new Date(e.at).toISOString() === e.at && (e.code === null || codes.includes(e.code)));
  check([e.plan_revision, e.artifact].every(v => v === null || digest(v)));
  check([e.elapsed_ms, e.reserved].every(v => v === null || (Number.isSafeInteger(v) && v >= 0)));
  check((e.file === null && e.artifact === null) || (typeof e.file === 'string' && outputFile.test(e.file) && digest(e.artifact)));
  check(e.currency === null || (typeof e.currency === 'string' && /^[A-Z]{3}$/.test(e.currency)));
  check([null, ...technical].includes(e.technical) && [null, ...content].includes(e.content) && [null, false, true].includes(e.current));
  if (!enriched) return;
  const r = e.research;
  check(recording === 'research' && exact(r, researchKeys));
  check([null, ...hostTools].includes(r.host_tool) && [null, ...skills].includes(r.skill));
  check([r.host_call, r.operation_ref, r.stage_run_ref, r.reference_ref, r.feedback_ref, r.source_ref, r.retry_of]
    .every(v => v === null || digest(v)));
  check(Array.isArray(r.evidence_refs) && r.evidence_refs.length <= 100 && r.evidence_refs.every(digest));
  check([null, 'auto', 'smart', 'deep'].includes(r.mode) && [null, 'sample', 'full', 'revision'].includes(r.phase));
  check([null, 'sample', 'video', 'subtitle'].includes(r.role));
  check([null, 'approved', 'declined', 'passed', 'failed', 'held'].includes(r.decision));
  check([null, 'user', 'agent', 'tool'].includes(r.actor));
}

// Start/end events can interleave. Count only starts; an invocation ID cannot close twice.
function pairCalls(events) {
  const active = new Map(), seen = new Set(), counts = new Map();
  for (const e of events) {
    if (e.stage === 'delivery') {
      check(e === events.at(-1) && !active.size && ['ok', 'skipped'].includes(e.state));
    } else if (e.state === 'started') {
      check(!seen.has(e.call_id) && e.attempt === (counts.get(e.stage) ?? 0) + 1);
      seen.add(e.call_id);
      active.set(e.call_id, e);
      counts.set(e.stage, e.attempt);
    } else {
      const start = active.get(e.call_id);
      check(start?.stage === e.stage && start.attempt === e.attempt && e.state !== 'skipped');
      active.delete(e.call_id);
    }
  }
  return { active, counts };
}

async function load(folder, id) {
  const h = await read(join(folder, 'header.json'));
  check(exact(h, 'schema_version task_id input_revision run_id recording started_at plugin build components node config_id'.split(' ')));
  check(h.run_id === id && h.schema_version === 2 && modes.includes(h.recording) && Number.isSafeInteger(h.input_revision) && h.input_revision > 0);
  check(digest(h.task_id) && (h.config_id === null || digest(h.config_id)) && exact(h.components, componentNames));
  check(Object.values(h.components).every(digest) && h.build === hash(JSON.stringify(h.components)));
  check([h.node, h.plugin].every(v => typeof v === 'string' && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(v)) && new Date(h.started_at).toISOString() === h.started_at);
  const head = await read(join(folder, 'head.json'));
  const names = await readdir(folder);
  check(!names.includes('incomplete') && !names.some(name => name.endsWith('.pending')));
  const files = names.filter(n => n.endsWith('.event')).sort();
  check(files.length === head.count);
  let chain = hash(JSON.stringify(h));
  const events = [];
  for (const [i, name] of files.entries()) {
    check(name === eventName(i + 1));
    const e = await read(join(folder, name));
    validateEvent(e, i + 1, h.recording);
    chain = hash(chain + JSON.stringify(e));
    events.push(e);
  }
  check(head.chain === chain);
  return { folder, h, events, chain, ...pairCalls(events) };
}

// Serialize ONLY the journal transaction, not the work, questions or media service.
// Unremoved locks and torn writes fail closed. A failed optional recording must not
// retry, block or change the result of a business action.
const damaged = new Set();
async function transaction(root, id, fn, observing = false) {
  check(typeof id === 'string' && uuid.test(id) && !damaged.has(id));
  const folder = await directory(root, ['.cyv', 'runs', id]);
  const lock = join(folder, '.writer');
  let acquired = false;
  try {
    for (let tries = 0; ; tries++) {
      try { await mkdir(lock); acquired = true; break; }
      catch (error) {
        if (error.code !== 'EEXIST' || tries >= 100) throw error;
        await delay(10);
      }
    }
    const trace = await load(folder, id);
    check(!damaged.has(id));
    return await fn(trace);
  } catch (error) {
    if (observing) {
      damaged.add(id);
      await create(join(folder, 'incomplete'), true).catch(() => {});
    }
    throw error;
  } finally {
    if (acquired) await rmdir(lock);
  }
}
export async function getTraceMode(root, id) {
  return await transaction(root, id, trace => {
    check(trace.events.at(-1)?.stage !== 'delivery' && !trace.active.size);
    return trace.h.recording;
  });
}
async function append(trace, stage, state, attempt, callId, fields = {}) {
  const { events, folder, h } = trace;
  const e = { seq: events.length + 1, stage, state, attempt, at: now(), code: null, plan_revision: null,
    artifact: null, elapsed_ms: null, file: null, reserved: null, currency: null, call_id: callId,
    technical: null, current: null, content: null, ...fields };
  validateEvent(e, e.seq, h.recording);
  await create(join(folder, eventName(e.seq)), e);
  const pending = join(folder, randomUUID() + '.pending');
  await create(pending, { count: e.seq, chain: hash(trace.chain + JSON.stringify(e)) });
  await rename(pending, join(folder, 'head.json'));
  events.push(e);
}

const take = (value, options) => options.includes(value) ? value : null;
function facts(result) {
  return { technical: take(result?.technical, technical), current: take(result?.current, [true, false]),
    content: take(result?.content, content) };
}
function resultFields(stage, result) {
  const file = result?.relativePath ?? result?.path;
  const artifact = result?.sha256 ?? result?.digest;
  const plan = ['save_plan', 'save_documents', 'read_plan', 'approve_plan', 'check_plan', 'plan-check'].includes(stage)
    ? result?.digest : result?.planDigest;
  return {
    plan_revision: digest(plan) ? plan : null,
    ...(stage === 'verify_delivery' || stage === 'delivery' ? facts(result) : {}),
    ...(typeof file === 'string' && outputFile.test(file) && digest(artifact) ? { artifact, file } : {}),
    ...(stage === 'generate_one_asset' && !result?.replayed && Number.isSafeInteger(result?.reserved) && result.reserved >= 0
      && typeof result.currency === 'string' && /^[A-Z]{3}$/.test(result.currency)
      ? { reserved: result.reserved, currency: result.currency } : {}),
  };
}
function researchFacts(id, stage, meta, result, fields, text) {
  const args = meta.args ?? {};
  // Fixed namespaces make equal references comparable between versions; they
  // are linkable pseudonyms, never a guarantee that an ID is unguessable.
  const ref = (value, namespace = 'ref') => typeof value === 'string' && value
    ? hash(namespace + '\0' + value) : null;
  const ids = Array.isArray(args.evidenceIds) ? args.evidenceIds.slice(0, 100) : [];
  if (['extract', 'sheet', 'measure'].includes(stage)) {
    const match = /^(?:已抽取|已生成联系表|已测量|重测完成|重抽完成|已存在同键证据，复用不重抽|已存在这张联系表，复用不重抽)：([\w.-]+?)(?:\.png|\.json)?(?:（|\r?$)/m.exec(text);
    if (match) ids.push(match[1].replace(/\.(?:png|json)$/, ''));
  }
  const review = ['review_sample', 'review_full'].includes(stage);
  const decision = review && typeof result?.passed === 'boolean' ? (result.passed ? 'passed' : 'failed')
    : typeof result?.approved === 'boolean' ? (result.approved ? 'approved' : 'declined')
    : stage === 'hold_sample' && result ? 'held' : null;
  let actor = null;
  if (decision && !result?.reused) {
    if (review || result?.delegated === true) actor = 'agent';
    else if (['approve_sample', 'set_mode', 'approve_media'].includes(stage) || (stage === 'approve_plan' && result.needsUser === true)) actor = 'user';
  }
  return {
    host_tool: stage === 'host_tool' ? take(args.hostTool, hostTools) : null,
    skill: stage === 'host_tool' && args.hostTool === 'skill' ? take(args.skill, skills) : null,
    host_call: ref(meta.callId, 'host-call'), operation_ref: ref(result?.operationId ?? args.operationId, 'operation'),
    stage_run_ref: ref(result?.runId ?? args.runId, 'stage-run'), evidence_refs: ids.slice(0, 100).map(id => ref(id, 'evidence')).filter(Boolean),
    reference_ref: stage === 'read_reference' ? ref(args.source, 'reference') : null,
    feedback_ref: ref(args.feedback, 'feedback'), source_ref: stage === 'read_reference' ? null : ref(args.source ?? fields.file, 'source'),
    mode: take(result?.mode ?? args.mode, ['auto', 'smart', 'deep']),
    phase: take(result?.stage ?? args.stage, ['sample', 'full', 'revision']),
    role: fields.file?.match(outputFile)?.[1] ?? null, decision, actor, retry_of: null,
  };
}
function decode(stage, output) {
  if (typeof output !== 'string') return output;
  if (['extract', 'measure', 'sheet', 'recall', 'read_reference', 'read_plan'].includes(stage)) return {};
  try { return JSON.parse(output); } catch { return null; }
}
function outcome(stage, r) {
  if (!r || typeof r !== 'object') return 'unknown';
  if (r.failed === true) return 'failed';
  if (r.report?.pass === false || r.pass === false || r.passed === false || r.ok === false) return 'blocked';
  if (stage === 'verify_delivery' && !valid(r)) return 'blocked';
  if (r.approved === false || r.copied === false) return 'declined';
  return r.reused || r.replayed ? 'reused' : 'ok';
}
export async function observe(root, id, stage, fn, meta = {}) {
  if (!id || ![...main, ...extra].includes(stage)) return fn();
  if (stage === 'host_tool' && (!hostTools.includes(meta.args?.hostTool)
    || (meta.args?.hostTool === 'skill' && !skills.includes(meta.args?.skill))
    || meta.recording !== 'research')) return fn();
  const callId = hash(randomUUID());
  let attempt, enriched;
  try {
    await transaction(root, id, async trace => {
      enriched = trace.h.recording === 'research' && meta.recording === 'research';
      if (trace.events.at(-1)?.stage === 'delivery' || (!enriched && extra.includes(stage))) return;
      attempt = 1 + (trace.counts.get(stage) ?? 0);
      await append(trace, stage, 'started', attempt, callId);
    }, true);
  } catch { return fn(); }
  if (!attempt) return fn();
  const start = Date.now();
  const end = async (state, fields, result, text) => {
    const elapsed_ms = stage === 'host_tool' ? null : Math.max(0, Date.now() - start);
    try {
      await transaction(root, id, async trace => {
        check(trace.active.has(callId));
        const research = enriched && trace.h.recording === 'research' ? researchFacts(id, stage, meta, result, fields, text) : null;
        await append(trace, stage, state, attempt, callId, { ...fields, elapsed_ms, ...(research ? { research } : {}) });
      }, true);
    } catch { /* preserve the actual business result */ }
  };
  let output;
  try { output = await fn(); }
  catch (error) {
    const unknown = error?.code === 'E_RECONCILE';
    const cancelled = error?.name === 'AbortError' || ['E_ABORTED', 'ABORT_ERR', 'E_CANCELLED'].includes(error?.code);
    await end(unknown ? 'unknown' : cancelled ? 'cancelled' : 'failed',
      { code: !unknown && cancelled ? 'E_CANCELLED' : take(error?.code, codes) ?? 'E_UNKNOWN' });
    throw error;
  }
  try {
    const result = decode(stage, output);
    await end(outcome(stage, result), resultFields(stage, result), result, typeof output === 'string' ? output : '');
  } catch { await end('unknown', { code: 'E_UNKNOWN' }); }
  return output;
}
function valid(v) { return v?.technical === 'valid' && v.current === true && v.content === 'agent-reviewed'; }
function eligible(events, v) {
  if (!valid(v) || !digest(v.digest) || !digest(v.planDigest) || events.some(e => e.state === 'unknown')) return false;
  const produced = events.findLast(e => ['render_full', 'render_sample', 'revise_full', 'register_artifact'].includes(e.stage) && e.state === 'ok');
  if (!produced || produced.file !== v.path || produced.artifact !== v.digest || produced.plan_revision !== v.planDigest) return false;
  // A fresh same-stage success can supersede a known earlier failure, but the
  // failed event stays in the log and unknown outcomes can never be cleared here.
  const last = new Map();
  for (const e of events.slice(produced.seq)) if (!extra.includes(e.stage) && e.stage !== 'delivery' && e.state !== 'started') last.set(e.stage, e.state);
  return ![...last.values()].some(state => errors.includes(state));
}
export function finishTrace(root, id, verification) {
  return transaction(root, id, async trace => {
    const { events, active } = trace;
    check(!active.size);
    if (events.at(-1)?.stage !== 'delivery') {
      const ok = eligible(events, verification);
      const fields = ok ? resultFields('delivery', verification) : { ...facts(verification), code: events.at(-1)?.code ?? 'E_VERIFY' };
      await append(trace, 'delivery', ok ? 'ok' : 'skipped', 1, hash(randomUUID()), fields);
    }
    return { traceId: id, delivery: events.at(-1).state };
  });
}
export async function exportTrace(root, id, verification) {
  const { events, h, chain } = await transaction(root, id, trace => {
    check(trace.events.at(-1)?.stage === 'delivery' && !trace.active.size);
    return trace;
  });
  const last = events.at(-1);
  const verified = last.state === 'ok' && eligible(events, verification) && last.artifact === verification.digest
    && last.plan_revision === verification.planDigest && last.file === verification.path;
  const unknown = events.some(e => e.state === 'unknown');
  const previous = events.findLast(e => e.stage !== 'delivery' && !extra.includes(e.stage) && e.state !== 'started');
  const status = unknown ? 'unknown' : verified ? 'verified' : last.state === 'ok' ? 'outdated'
    : errors.includes(previous?.state) ? previous.state : 'incomplete';
  const body = events.map(e => JSON.stringify({ run_id: id, ...e })).join('\n') + '\n';
  const manifest = { ...h, model: null, cost: null, human_edits: null, ended_at: last.at,
    elapsed_ms: Math.max(0, Date.parse(last.at) - Date.parse(h.started_at)), status,
    coverage: events.some(e => e.stage === 'host_tool') ? 'plugin+selected-host' : 'plugin-only',
    trace_integrity: 'consistent', event_count: events.length, chain, events_sha256: hash(body),
    reconciliation_required: events.some(e => e.code === 'E_RECONCILE'),
    verification: facts(verification), user_accepted: null,
    artifacts: events.filter(e => e.artifact && ['render_sample', 'render_full', 'register_artifact', 'revise_full', 'subtitle_edit'].includes(e.stage)
      && e.state === 'ok').map(e => ({ ref: e.file, sha256: e.artifact, seq: e.seq })) };
  const ref = randomUUID(), folder = await directory(root, ['.cyv', 'exports', ref], true);
  await writeFile(join(folder, 'events.jsonl'), body, { flag: 'wx' });
  await create(join(folder, 'manifest.json'), manifest);
  return { directory: `.cyv/exports/${ref}`, manifest };
}
