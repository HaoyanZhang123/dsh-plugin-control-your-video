import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { digestText } from './workflow.js';

const modes = { smart: '智能协作', auto: '自主创作', deep: '深度协作' };
const error = text => ({ kind: 'error', text });
const retry = () => error('请先打开或刷新当前视频项目。 / Open or refresh the video project first.');

// Read only the mode. Running status here would re-hash the entire movie on every open.
async function snapshot(ctx, project, agent) {
  const { root, relative } = project;
  const stat = await lstat(root, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Project replaced');
  const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
  const state = ctx.controlYourVideoStore.get(digestText(process.platform === 'win32' ? root.toLowerCase() : root));
  const bound = state?.projectIdentity ?? state?.delegation?.projectIdentity;
  const mode = bound === identity && Object.hasOwn(modes, state?.delegation?.mode) ? state.delegation.mode : 'smart';
  return { agent, root, relative, identity, mode };
}

// This module lives under the video preset, not in the global store plugin. Only the
// bound agent's command catalog carries the mode; no background /command (log writes).
export function installModeUI(ctx, operations) {
  const seats = new Map();
  ctx.inject?.(['commands'], scope => {
    scope.commands.register(command(undefined, retry));
    return () => {
      for (const seat of seats.values()) seat.dispose();
      seats.clear();
    };
  });
  return { async bind(execution, project) {
    const agent = execution.agent;
    if (!agent?.ctx?.inject || !ctx.get?.('commands') || agent.session?.header?.origin === 'subagent') return;
    try {
      let seat = seats.get(agent);
      if (!seat) {
        seat = createSeat(ctx, operations, snapshot => {
          for (const peer of seats.values()) if (peer !== seat) peer.sync(snapshot);
        });
        const activation = agent.ctx.inject(['commands'], scope => {
          seat.attach(scope);
          return () => { seat.close(); seats.delete(agent); };
        });
        seat.dispose = () => activation.dispose();
        seats.set(agent, seat);
        await activation;
      }
      await seat.bind(execution, project);
    } catch { /* Optional UI is not a prerequisite for production. */ }
  } };
}

function command(current, handler) {
  return {
    name: 'cyv-mode',
    definitionId: current ? `cyv.mode.${current.mode}.${current.token}` : 'cyv.mode.unbound',
    description: '切换当前视频项目的协作模式 / Change video collaboration mode',
    input: { hint: 'smart | auto | deep' }, recordInput: false, handler,
  };
}

function createSeat(ctx, { open, workflow }, notify) {
  let current, publish, generation = 0;
  const live = agent => agent && agent.session?.header?.origin !== 'subagent' && ctx.agents.get(agent.id) === agent;
  async function bind({ agent }, project) {
    if (!publish || !live(agent)) return;
    const ticket = ++generation;
    try {
      const next = await snapshot(ctx, project, agent);
      if (ticket !== generation || !publish || !live(agent)) return;
      if (current && ['agent', 'root', 'identity', 'mode'].every(key => current[key] === next[key])) return;
      publish(next);
      notify(next);
    } catch {
      // A missing project or optional UI must not convert a completed tool call to a failure.
      if (ticket === generation) publish?.();
    }
  }
  async function handler({ agent, rawInput, commandId, signal }) {
    const target = current;
    if (!target || target.agent !== agent || !live(agent) || !commandId || signal.aborted) return retry();
    const [mode, token, ...rest] = rawInput.trim().split(/\s+/);
    if (!Object.hasOwn(modes, mode) || rest.length || (token && token !== target.token)) return retry();
    try {
      const project = await open(ctx.workingDirectory.get(agent.session), target.relative);
      const latest = await snapshot(ctx, project, agent);
      if (target !== current || !live(agent) || signal.aborted || latest.root !== target.root ||
          latest.identity !== target.identity || latest.mode !== target.mode) return retry();
      // The catalog token only prevents stale targeting. The workflow owns the real
      // userQuestions prompt and receipt, exactly as it does for natural language.
      const execution = { agent, callId: commandId, signal };
      const result = await workflow(project, { action: 'set_mode', mode }, execution);
      if (!result.approved) return error('未切换协作模式。 / Mode change declined.');
      if (current === target) await bind(execution, project);
      return { kind: 'success', text: `视频创作 · ${modes[result.mode]} / ${result.mode}` };
    } catch {
      return error('切换未确认，请在当前操作结束后刷新项目。 / Check the project after the current operation.');
    }
  }
  function attach(scope) {
    let dispose;
    publish = next => {
      current = next && { ...next, token: randomUUID() };
      dispose?.();
      dispose = scope.commands.register(command(current, handler));
    };
  }
  function sync(next) {
    if (!current || current.root !== next.root || !publish) return;
    if (current.identity !== next.identity) publish();
    else if (current.mode !== next.mode) publish({ ...current, mode: next.mode });
  }
  return { bind, attach, sync, close() { generation++; publish = current = undefined; } };
}
