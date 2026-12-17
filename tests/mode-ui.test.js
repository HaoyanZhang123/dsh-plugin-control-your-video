import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { mkdtemp, mkdir, rename, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { installModeUI } from '../tools/mode-ui.js';
import { createWorkflow } from '../tools/workflow.js';
import { openProject } from '../tools/project.js';

test('UI package is additive and optional on a tool-only host', async () => {
  await installModeUI({}, {}).bind({}, {});
  const pkg = JSON.parse(await readFile(new URL('../package.json',import.meta.url)));
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.ok(pkg.files.includes(pkg.exports['./client'].slice(2)));
  const source = await readFile(new URL('../client.js',import.meta.url), 'utf8');
  assert.ok(source.includes(`id: '${pkg.name}'`));
  assert.match(source, /conversation\.composer\.dock/);
  assert.doesNotMatch(source, /require\(['"]@deepseek-ai|localStorage|document\.body/);
});

const installed = process.env.DSH_INSTALL_DIR;
test('DSH session commands use the workflow prompt, isolate projects and reject stale mode selections',
  { skip: !installed || !process.versions.electron }, async t => {
    const dsh = createRequire(join(installed, 'package.json'));
    const { Context } = dsh('@deepseek-ai/cordis');
    const { createScope } = dsh('@deepseek-ai/dsh-scope');
    const { CommandRuntime } = dsh('@deepseek-ai/dsh-commands');
    const { UserQuestionService } = dsh('@deepseek-ai/dsh-user-questions');
    const workspace = await mkdtemp(join(tmpdir(), 'cyv-mode-'));
    t.after(() => rm(workspace,{ recursive:true,force:true }));
    const app = new Context(), preset = {}, agents = new Map(), records = new Map(), events = [];
    const store = { get: key => records.get(key), put: async (key,value) => records.set(key,value) };
    const open = (w,path) => openProject(w,path);
    let allow = false, count = 0, modes, commands;
    await app.plugin({ apply(ctx) {
      ctx.provide('controlYourVideoStore',store); ctx.provide('agents',agents);
      ctx.provide('workingDirectory',{ get: () => workspace });
      ctx.on('user-questions/request',({questions:[q]}) => {
        count++;
        return {answers:[{id:q.id,selected:[allow ? q.intent.approve : q.intent.reject]}]};
      });
    } });
    await app.plugin(CommandRuntime);
    await app.plugin(UserQuestionService);
    await app.plugin({ inject:['commands'],apply(ctx) { commands = ctx.commands; } });
    const parent = createScope(app,preset);
    const make = id => {
      const agent = {id,session:{header:{id},append:(type,data)=>events.push({type,data})}};
      agent.ctx = createScope(app,agent,{parent:preset}).ctx;
      agents.set(id,agent);
      return agent;
    };
    const a = make('a'), b = make('b');
    const plugin = parent.ctx.plugin({ inject:['controlYourVideoStore','userQuestions','agents','workingDirectory'], apply(ctx) {
      modes = installModeUI(ctx,{open,workflow:createWorkflow({store,requestApproval:q=>ctx.userQuestions.ask(q)})});
    } });
    await plugin;
    const key = agent => commands.list(agent).find(item=>item.name==='cyv-mode')?.definitionId;
    const run = async (agent,line) => (await commands.execute(agent,`/cyv-mode ${line}`,[],new AbortController().signal)).result;
    const project = await openProject(workspace,'film',{create:true});
    assert.equal(key(a),'cyv.mode.unbound');
    assert.equal((await run(a,'auto')).kind,'error');
    await modes.bind({agent:a},project);
    assert.match(key(a),/^cyv\.mode\.smart\./);
    assert.equal(key(b),'cyv.mode.unbound');
    const token = key(a).split('.').at(-1);
    assert.equal((await run(a,`auto ${token}`)).kind,'error');
    assert.equal(count,1);
    assert.equal(records.size,0);
    allow = true;
    assert.equal((await run(a,`auto ${token}`)).kind,'success');
    assert.match(key(a),/^cyv\.mode\.auto\./);
    assert.equal([...records.values()][0].delegation.receipt.callId,events.at(-1).data.commandId);
    assert.equal((await run(a,`deep ${token}`)).kind,'error');
    assert.equal(count,2);
    await modes.bind({agent:b},project);
    assert.match(key(b),/^cyv\.mode\.auto\./);
    assert.notEqual(key(a),key(b));
    assert.equal((await run(a,'deep')).kind,'success');
    assert.match(key(b),/^cyv\.mode\.deep\./);
    await rename(project.root,join(workspace,'moved'));
    await mkdir(project.root);
    assert.equal((await run(b,'deep')).kind,'error');
    assert.equal(count,3);
    await plugin.dispose();
    assert.equal(key(a),undefined);
    assert.equal(key(b),undefined);
  });
