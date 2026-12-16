import { createHash } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectPlan } from './plan-check.js';

const files = { brief: '创意文档.md', plan: '制作方案.md', storyboard: '分镜脚本.md' };
const keys = Object.keys(files);
const limit = 512 * 1024;
const lock = '.cyv-documents.lock';

function bundle(input) {
  // Length-delimited headings prevent embedded Markdown headings shifting document boundaries.
  const text = keys.map(key => {
    const value = input[key];
    if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() || value.includes('\0')) {
      throw new Error(`${files[key]} 需要非空 UTF-8 正文。`);
    }
    return `# ${files[key]}（${Buffer.byteLength(value)} 字节）\n\n${value}`;
  }).join('\n\n---\n\n');
  if (Buffer.byteLength(text) > limit) throw new Error('三份文档合计超过 512 KiB。');
  const digest = createHash('sha256').update(text).digest('hex');
  return { text, digest, brief: input.brief, plan: input.plan, storyboard: input.storyboard };
}

async function stat(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function directory(path, create = false) {
  if (create) await mkdir(path).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const info = await stat(path);
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error('文档目录必须是普通目录，不能是链接。');
  return path;
}

async function readSet(root) {
  const values = {};
  for (const key of keys) {
    const path = join(root, files[key]);
    const info = await stat(path);
    if (!info) continue;
    if (!info.isFile() || info.nlink !== 1n || info.size > limit) {
      throw new Error(`${files[key]} 必须是普通、无链接且大小合规的文件。`);
    }
    const handle = await open(path, 'r');
    try {
      const current = await handle.stat({ bigint: true });
      if (info.dev !== current.dev || info.ino !== current.ino || current.size > limit) {
        throw new Error('文档读取期间发生变化。');
      }
      values[key] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await handle.readFile());
    } finally { await handle.close(); }
  }
  if (!Object.keys(values).length) return null;
  if (keys.some(key => !(key in values))) throw new Error('三份文档不完整，请恢复缺失的文件，不能回退旧方案。');
  return bundle(values);
}

export async function loadDocuments(root) {
  await directory(root);
  const checkLock = async () => {
    if (await stat(join(root, lock))) throw new Error('文档保存中或上次保存中断，请核对历史快照后再继续。');
  };
  await checkLock();
  const result = await readSet(root);
  // An entire save can fit between the two marker checks. Do not accept a mixed revision.
  if ((await readSet(root))?.digest !== result?.digest) throw new Error('文档读取期间发生变化，请重新读取。');
  await checkLock();
  return result;
}

async function writeSet(dir, doc) {
  for (const key of keys) await writeFile(join(dir, files[key]), doc[key], { flag: 'wx' });
}

async function archive(revisions, doc) {
  const target = join(revisions, doc.digest);
  if (await stat(target)) {
    await directory(target);
    if ((await readSet(target))?.digest !== doc.digest) throw new Error('历史快照已损坏，拒绝覆盖。');
    return;
  }
  const staging = await mkdtemp(join(revisions, '.snapshot-'));
  try {
    await writeSet(staging, doc);
    await rename(staging, target);
  } finally { await rm(staging, { recursive: true, force: true }); }
}

// The project root comes from openProject. A create-exclusive lock also fences other Hosts.
export async function saveDocuments(root, input) {
  const next = bundle(input);
  const report = inspectDocuments(next);
  if (!report.pass) {
    const issues = report.findings.filter(f => f.level === 'red').slice(0, 5);
    throw Object.assign(new Error(`三文档未保存，见 docs/三文档契约.md：${issues.map(f => f.message).join('；')}`),
      { code: 'E_DOCUMENT_FORMAT', findings: issues });
  }
  await directory(root);
  const marker = join(root, lock);
  await mkdir(marker);
  let recover = false;
  try {
    const previous = await readSet(root);
    // The comparison must happen under the same writer lock as publication.
    // Repeating an identical save without a base is safe; an explicit stale base is not.
    const idempotent = previous?.digest === next.digest && input.baseDigest === undefined;
    if (!idempotent && input.baseDigest !== previous?.digest) {
      throw Object.assign(new Error('三文档已变化或缺少 baseDigest，请 read_plan 重读、核对手改内容后再提交。'),
        { code: 'E_DOCUMENT_CONFLICT' });
    }
    const meta = await directory(join(root, '.cyv'), true);
    const revisions = await directory(join(meta, 'revisions'), true);
    if (previous) await archive(revisions, previous);
    if (previous?.digest === next.digest) return next;
    await archive(revisions, next);
    const staged = await directory(join(marker, 'staged'), true);
    await writeSet(staged, next);
    const moved = [], published = [];
    try {
      for (const key of keys) {
        const name = files[key], path = join(root, name);
        if (previous) {
          await rename(path, join(marker, name));
          moved.push(name);
        }
        // link is exclusive: never overwrite a file created since the initial read.
        await link(join(staged, name), path);
        published.push(name);
        await rm(join(staged, name));
      }
      if (previous && (await readSet(marker))?.digest !== previous.digest) throw new Error('保存期间原文档发生变化。');
      if ((await readSet(root))?.digest !== next.digest) throw new Error('发布的文档与快照不一致。');
    } catch (error) {
      // Leave the lock and backups in place if even rollback fails. Never mask a torn set as valid.
      recover = true;
      // Never discard a user's edit to a document that had already become visible.
      // If any published byte changed, leave the backups and lock for manual recovery.
      for (const name of published) {
        const path = join(root, name);
        const backup = join(marker, `failed-${name}`);
        await rename(path, backup);
        const key = keys.find(k => files[k] === name);
        const info = await stat(backup);
        if (!info?.isFile() || info.nlink !== 1n || info.size > limit) throw error;
        const handle = await open(backup, 'r');
        try {
          if (!(await handle.readFile()).equals(Buffer.from(next[key]))) throw error;
        } finally { await handle.close(); }
      }
      for (const name of moved) await link(join(marker, name), join(root, name));
      recover = false;
      throw error;
    }
    return next;
  } finally {
    if (!recover) await rm(marker, { recursive: true, force: true });
  }
}

const fields = {
  brief: ['用户需求', '创作目标', '目标受众', '核心创意', '风格', '保留项', '禁止项', '画幅', '音轨', '成功标准'],
  plan: ['总时长', '总镜数', '画幅', '音轨', '结构', '技术路线', '视觉设计', '声音设计', '素材与资源', '风险', '小样验证', '费用与外发', '交付标准'],
};
const columns = ['镜号', '时长', '画面', '目的', '动源', '声音', '做法', '素材', '验证'];
const optional = new Set(['保留项', '禁止项', '声音设计', '素材与资源']);
const placeholder = /^(?:待定|待确认|待填写|待补|未定|未填写|未知|TBD|TODO|[-—…？?]+)$/i;
const empty = value => !value || /^(?:无|不适用|N\/A)$/i.test(value);
const silent = value => empty(value) || /^(?:无声|静默|静音)$/.test(value);
const lines = text => String(text ?? '').trim().split(/\r?\n/).map(line => line.trim());
const cells = line => /^\|.*\|$/.test(line) ? line.slice(1, -1).split('|').map(cell => cell.trim()) : [];

function readFields(key, content, reject) {
  const values = new Map();
  for (const line of content) {
    if (!line || /^#{2,6} /.test(line)) continue;
    const match = line.match(/^(?:- )?([^:：]+)[:：](.*)$/);
    if (!match) {
      reject('document-line', `${files[key]} 请逐行写「字段：值」，补充内容也使用独立字段。`);
      continue;
    }
    const name = match[1].trim(), value = match[2].trim();
    if (values.has(name)) reject('document-duplicate', `${files[key]} 含同名字段，请各保留一项。`);
    values.set(name, value);
  }
  for (const name of fields[key]) {
    const value = values.get(name);
    const explicitNone = name === '费用与外发' && value === '无';
    if (!values.has(name) || (!optional.has(name) && empty(value) && !explicitNone) || placeholder.test(value)) {
      reject('document-field', `${files[key]} 缺少或未确定「${name}」。`);
    }
  }
  return Object.fromEntries(values);
}

// Parse the fixed table first. Never feed arbitrary headings, numeric IDs or extra
// columns to the legacy free-form parser: it merges rows and guesses field roles.
function readShots(content, audio, reject) {
  const start = content.findIndex(Boolean);
  content = start < 0 ? [] : content.slice(start);
  const header = cells(content[0] ?? ''), separator = cells(content[1] ?? '');
  if (columns.some((name, i) => header[i] !== name) || header.length !== new Set(header).size || header.includes('') ||
      separator.length !== header.length || separator.some(c => !/^:?-{3,}:?$/.test(c))) {
    reject('storyboard-table', `分镜脚本.md 需要表头 |${columns.join('|')}| 和等宽的 Markdown 分隔行。`);
    return [];
  }
  const rows = [];
  for (const line of content.slice(2)) {
    const row = cells(line), id = rows.length + 1;
    if (row.length !== header.length) {
      reject('storyboard-columns', `第 ${id} 镜列数与表头不一致，表内不能断行。`);
      continue;
    }
    if (!/^\d+$/.test(row[0]) || Number(row[0]) !== id) reject('storyboard-id', `镜号从 1 连续递增，此处应为 ${id}。`);
    // Use the actual row number for bounded coverage checks, even on invalid input.
    row[0] = String(id);
    for (let i = 1; i < columns.length; i++) {
      const name = columns[i], value = row[i];
      if (placeholder.test(value) || (empty(value) && name !== '素材' && !(name === '声音' && (audio === '无声' || value === '无')))) {
        reject('storyboard-field', `第 ${id} 镜需填写「${name}」。`);
      }
    }
    if (audio === '无声' && !silent(row[5])) reject('storyboard-sound', `第 ${id} 镜与无声音轨冲突。`);
    if (/^(?:已有|已具备|已复制)/.test(row[7]) && !/\.[\w]+(?:$|\s|[，、；;])/.test(row[7])) {
      reject('storyboard-asset', `第 ${id} 镜注明已有素材时需列项目相对文件路径。`);
    }
    rows.push(row.slice(0, columns.length));
  }
  if (audio === '有声' && !rows.some(row => !silent(row[5]))) reject('storyboard-sound', '有声作品至少一镜应有实际声音设计。');
  return rows;
}

function seconds(value) {
  const hit = /^(\d+(?:\.\d{1,6})?)\s*(?:秒|s)$/i.exec(value);
  const micros = hit && Math.round(Number(hit[1]) * 1e6);
  return Number.isSafeInteger(micros) && micros > 0 ? micros : null;
}

export function inspectDocuments(doc, options = {}) {
  const errors = [];
  const reject = (code, message) => errors.push({ level: 'red', code, message });
  const content = {};
  for (const key of keys) {
    const [title, ...body] = lines(doc[key]);
    const expected = '# ' + files[key].slice(0, -3);
    if (title !== expected) reject('document-title', `${files[key]} 首行应为「${expected}」。`);
    content[key] = body;
  }
  const brief = readFields('brief', content.brief, reject);
  const plan = readFields('plan', content.plan, reject);
  const orientation = plan.画幅, audio = plan.音轨;
  if (!['横屏', '竖屏', '方形'].includes(orientation) || brief.画幅 !== orientation) {
    reject('document-orientation', '画幅应为横屏、竖屏或方形，且创意与方案一致。');
  }
  if (!['有声', '无声'].includes(audio) || brief.音轨 !== audio || (audio === '无声') !== silent(plan.声音设计)) {
    reject('document-audio', '音轨应为有声或无声，且与创意和方案声音设计一致。');
  }
  const rows = readShots(content.storyboard, audio, reject);
  if (empty(plan.素材与资源) && rows.some(row => !empty(row[7]))) {
    reject('document-assets', '分镜使用了素材，方案需填写「素材与资源」。');
  }
  const total = seconds(plan.总时长);
  const times = rows.map(row => seconds(row[1]));
  if (!total || times.includes(null) || times.reduce((a, b) => a + b, 0) !== total ||
      ['总时长', '目标时长', '全片时长'].some(name => [brief, plan].some(obj => Object.hasOwn(obj, name) && seconds(obj[name]) !== total))) {
    reject('document-duration', '总时长与各镜时长须为正数（如 2.5 秒），合计和各处声明必须相同。');
  }
  const counts = ['总镜数', '镜头总数', '总镜头数'].flatMap(name => [brief[name], plan[name]]).filter(v => v !== undefined);
  if (counts.some(v => !/^\d+\s*镜?$/.test(v) || parseInt(v, 10) !== rows.length)) {
    reject('document-shot-count', '总镜数必须与分镜行数相同。');
  }
  // Make explicit existing inputs take precedence over a route such as “渲染”
  // which the shared asset checker would otherwise interpret as a planned file.
  const table = [[...columns, '状态'], columns.concat('状态').map(() => '---'),
    ...rows.map(row => [...row, /^(?:已有|已具备|已复制)/.test(row[7]) ? '已有' : ''])]
    .map(row => `|${row.join('|')}|`).join('\n');
  const report = inspectPlan(`总时长：${(total ?? 0) / 1e6} 秒\n总镜数：${rows.length}\n${table}`, options);
  // The snapshot digest supersedes the former optional hand-written status line.
  report.findings = report.findings.filter(f => f.code !== 'state-missing').concat(errors);
  report.yellow = report.findings.filter(f => f.level === 'yellow').length;
  report.red += errors.length;
  report.pass = report.red === 0;
  report.contract = { orientation, audio };
  return report;
}
