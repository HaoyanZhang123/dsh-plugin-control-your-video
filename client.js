window.__ModuleLoader__.load({
  id: 'dsh-plugin-control-your-video',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const slot = 'conversation.composer.dock';
    const namespace = 'cyv-collaboration';
    const dictionary = {
      zh: {
        label: '视频创作协作模式', unbound: '请先创建或打开视频项目',
        smart: '智能协作', deep: '深度协作', auto: '自主创作',
        smartHint: '你审核方案，助手决定方向并检查小样。',
        deepHint: '方向、方案和小样都由你确认。', autoHint: '助手决定方向、方案并检查小样。',
        pending: '等待确认', failed: '切换未确认',
      },
      en: {
        label: 'Video collaboration mode', unbound: 'Create or open a video project first',
        smart: 'Collaborate', deep: 'Step by step', auto: 'Autonomous',
        smartHint: 'You approve the plan. The agent chooses the direction and reviews the sample.',
        deepHint: 'You approve the direction, plan and sample.', autoHint: 'The agent decides the direction, plan and sample.',
        pending: 'Confirm to switch', failed: 'Not confirmed',
      },
    };
    return {
      inject: ['slots', 'locale', 'remote', 'remote.commands'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(namespace, dictionary));
        const t = ctx.locale.bind(namespace);
        const changes = new Set();
        const refresh = id => { for (const entry of changes) if (!id || id === entry.id) entry.load(); };
        ctx.remote.$on('commands/change', () => refresh());
        ctx.remote.$on('agent-preset/selected', id => refresh(id));
        ctx.on('connection/reset', () => refresh());
        function Control({ id }) {
          React.useSyncExternalStore(React.useCallback(fn => ctx.locale.subscribe(fn), []), () => ctx.locale.getSnapshot());
          const [binding, setBinding] = React.useState(null);
          const [message, setMessage] = React.useState('');
          const pending = React.useRef(false);
          React.useEffect(() => {
            let version = 0;
            const entry = { id, async load() {
              const ticket = ++version;
              let next = null;
              try {
                const reply = await ctx.remote.commands.list(id);
                const key = reply.ok && reply.value.find(item => item.name === 'cyv-mode')?.definitionId;
                const match = /^cyv\.mode\.(smart|auto|deep)\.([a-f0-9-]{36})$/.exec(key);
                if (match) next = { mode: match[1], token: match[2] };
                if (key === 'cyv.mode.unbound') next = { mode: 'smart' };
              } catch { /* The session may already have closed. */ }
              if (ticket === version) setBinding(next);
            } };
            changes.add(entry);
            void entry.load();
            return () => { version++; changes.delete(entry); };
          }, [id]);
          if (!binding) return null;
          const title = binding.token ? t(binding.mode + 'Hint') : t('unbound');
          async function change(event) {
            if (!binding.token || pending.current) return;
            const mode = event.currentTarget.value;
            pending.current = true;
            setMessage('pending');
            try {
              const reply = await ctx.remote.commands.execute(id, `/cyv-mode ${mode} ${binding.token}`, []);
              setMessage(reply.ok && reply.value?.result.kind === 'success' ? '' : 'failed');
            } catch { setMessage('failed'); }
            finally { pending.current = false; refresh(id); }
          }
          return h('label', { title, style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'inherit' } },
            h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'aria-hidden': true },
              h('rect', { x: 1, y: 3, width: 10, height: 10, rx: 2 }), h('path', { d: 'M11 6L15 4V12L11 10' })),
            h('select', { 'aria-label': t('label') + ' · ' + title, value: binding.mode, disabled: !binding.token || message === 'pending',
              style: { font: 'inherit', color: 'inherit', background: 'transparent', border: 0, minHeight: 24, cursor: binding.token ? 'pointer' : 'default' },
              onChange: change }, ['auto','smart','deep'].map(key => h('option', { key, value: key, title: t(key + 'Hint') }, t(key)))),
            h('span', { role: 'status' }, message ? t(message) : ''));
        }
        function Seat({ useSession, useAccess, sessionId }) {
          const ready = useSession(s => s.openState === 'open' && !s.subagent && !s.removed);
          const read = useAccess('commands/list');
          const write = useAccess('commands/execute');
          return ready && read && write ? h(Control, { id: sessionId, key: sessionId }) : null;
        }
        ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, id: namespace, order: 2 }, Seat));
      },
    };
  },
});
