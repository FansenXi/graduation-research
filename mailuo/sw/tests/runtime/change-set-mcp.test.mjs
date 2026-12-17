import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {text} from 'node:stream/consumers';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {convertWorkspaceToCurrentProject, decodeProject} from '../../dist/project-files/src/project-codec.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const primary = 'legacy-relation:relation:letter';

async function startService(env) {
  const child = spawn(process.execPath, ['tools/run-project-server.mjs'], {cwd, env, windowsHide:true});
  child.stderr.pipe(process.stderr);
  const lines = createInterface({input:child.stdout});
  const closed = once(child, 'close');
  const url = await Promise.race([once(lines, 'line').then(([line]) => JSON.parse(line).address),
    closed.then(() => { throw Error('服务在就绪前退出'); })]);
  return {url, async close() { child.kill(); await closed; }};
}
async function cli(env, name, input, args = []) {
  const child = spawn(process.execPath, ['tools/project-client/cli.mjs', name, ...(input ? ['--input','-'] : []), ...args], {cwd, env, windowsHide:true});
  const done = once(child, 'close'), out = text(child.stdout), err = text(child.stderr);
  child.stdin.end(input ? JSON.stringify(input) : undefined);
  const [[status], stdout, stderr] = await Promise.all([done, out, err]);
  if (status !== 0) throw Error(stderr);
  return JSON.parse(stdout);
}
async function fixture() {
  const w = JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json', import.meta.url), 'utf8'));
  w.formatVersion = '0.5.2'; w.exchange = {format:'mailuo-exchange',version:1};
  delete w.schema.relationTypes[0].roles.author;
  delete w.relations[0].roles.author;
  for (const d of w.views[0].authoredDisplay.relationDisplays) d.branches = d.branches.filter(b => b.role !== 'author');
  w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  w.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:210,y:20}});
  return migrateWorkspaceV2ToV3(w);
}

test('MCP change set previews and commits a complete relation edit atomically', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mailuo-change-set-mcp-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const site = join(root, 'site');
  await mkdir(site);
  await writeFile(join(site, 'index.html'), '<html><head></head></html>');
  const env = {...process.env, MAILUO_SERVICE_ROOT:join(root,'sessions'), MAILUO_SERVICE_SITE:site, MAILUO_SERVICE_PORT:'0'};
  delete env.MAILUO_SERVICE_TOKEN;
  const service = await startService(env);
  t.after(() => service.close());
  env.MAILUO_SERVICE_URL = service.url;
  const base = await fixture();
  const file = join(root, 'input.mlproj');
  await writeFile(file, await convertWorkspaceToCurrentProject(new TextEncoder().encode(JSON.stringify(base)), {name:'test',sourceName:'fixture.json'}));
  const opened = await cli(env, 'open', undefined, ['--file',file]);
  const client = new Client({name:'change-set-acceptance',version:'1.0.0'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:['tools/project-client/mcp.mjs'],cwd,env}));
  t.after(() => client.close());
  const call = (name, args) => client.callTool({name:'project_' + name,arguments:args});
  async function invoke(name, args) {
    const result = await call(name,args);
    assert.ok(!result.isError, JSON.stringify(result.content));
    return JSON.parse(result.content[0].text);
  }
  async function reject(name, args) {
    const result = await call(name,args);
    assert.ok(result.isError, JSON.stringify(result.content));
  }
  const {tools} = await client.listTools();
  for (const name of ['project_relation_context','project_change_preview','project_change_commit']) {
    assert.ok(tools.some(tool => tool.name === name), name);
  }
  const commitSchema = tools.find(tool => tool.name === 'project_change_commit').inputSchema;
  assert.ok(commitSchema.properties.previewId);
  assert.ok(!Object.hasOwn(commitSchema.properties,'operations'));
  const sessionId = opened.sessionId;
  const a = {sessionId,clientId:(await invoke('connect',{sessionId})).clientId};
  const b = {sessionId,clientId:(await invoke('connect',{sessionId})).clientId};
  const snapshot = () => invoke('snapshot',a);
  const before = await snapshot();
  const context = await invoke('relation_context',{...a,relationId:'relation:letter'});
  assert.equal(context.revision,before.revision);
  const relation = context.relations.find(item => item.id === 'relation:letter');
  assert.ok(relation);
  assert.ok(relation.semantics.some(item => item.id === primary));
  assert.equal(relation.displays.length,2);
  const byRecord = await invoke('relation_context',{...a,recordId:'person:a'});
  assert.ok(byRecord.relations.some(item => item.id === 'relation:letter'));
  assert.ok(byRecord.records.some(item => item.id === 'person:a'));

  const operations = [
    {type:'relation-type.derive',fromTypeId:'fixture.correspondence',id:'test:teaching',label:'指导'},
    {type:'semantic.reclassify',relationId:'relation:letter',semanticId:primary,typeId:'test:teaching'},
    {type:'semantic.add',relationId:'relation:letter',semanticId:'semantic:reverse',typeId:'fixture.correspondence',roles:{sender:['person:b'],recipient:['person:a']},fields:{}},
    {type:'relation.create',id:'relation:new',typeId:'test:teaching',roles:{sender:['person:a'],recipient:['person:c']},fields:{}},
    {type:'semantic.add',relationId:'relation:new',semanticId:'semantic:second',typeId:'fixture.correspondence',roles:{sender:['person:c'],recipient:['person:a']},fields:{}},
    {type:'relation-display.add',viewId:'view:layers',id:'display:new',layerId:'layer:letters',relationId:'relation:new',branches:[
      {id:'sender',role:'sender',nodeDisplayId:'node:a:letters'},
      {id:'recipient',role:'recipient',nodeDisplayId:'node:c:letters'},
    ]},
  ];
  const request = {expectedRevision:before.revision,requestId:randomUUID(),operations};
  const invalid = structuredClone(operations);
  invalid.at(-1).branches[1].nodeDisplayId = 'node:missing';
  await reject('change_preview',{...a,...request,requestId:randomUUID(),operations:invalid});
  const duplicate = [...operations.slice(0,2),{type:'relation.create',id:'relation:reverse',typeId:'test:teaching',roles:{sender:['person:b'],recipient:['person:a']},fields:{}}];
  await reject('change_preview',{...a,...request,requestId:randomUUID(),operations:duplicate});
  assert.deepEqual(await snapshot(),before);

  const staleRequest = {...request,requestId:randomUUID()};
  const stalePreview = await invoke('change_preview',{...b,...staleRequest});
  const staleConfirmation = {...b,expectedRevision:staleRequest.expectedRevision,requestId:staleRequest.requestId,previewId:stalePreview.previewId};
  const superseded = await invoke('change_preview',{...a,...request});
  const preview = await invoke('change_preview',{...a,...request});
  await reject('change_commit',{...a,requestId:request.requestId,expectedRevision:request.expectedRevision,previewId:superseded.previewId});
  assert.equal(preview.revision,before.revision);
  assert.ok(preview.previewId);
  for (const [kind,id] of [['relation-type','test:teaching'],['relation','relation:letter'],['relation','relation:new'],['view','view:layers']]) {
    assert.ok(preview.changes.some(change => change.kind === kind && change.id === id), `${kind} ${id}`);
  }
  assert.deepEqual(await snapshot(),before);
  const confirmation = {...a,expectedRevision:request.expectedRevision,requestId:request.requestId,previewId:preview.previewId};
  await reject('change_commit',{...confirmation,operations});
  await reject('change_commit',{...confirmation,clientId:b.clientId});
  assert.deepEqual(await snapshot(),before);

  const committed = await invoke('change_commit',confirmation);
  assert.equal(committed.revision,before.revision+1);
  assert.equal(committed.status,'committed');
  assert.ok(committed.receipt);
  assert.equal(committed.receipt.replayed,false);
  assert.equal(committed.canUndo,true);
  assert.equal(committed.canRedo,false);
  const after = await snapshot();
  const editedContext = await invoke('relation_context',{...a,relationId:'relation:letter'});
  const editedSemantics = editedContext.relations[0].semantics;
  assert.equal(editedSemantics.find(item => item.id === primary).relationTypeId,'test:teaching');
  assert.deepEqual(editedSemantics.find(item => item.id === 'semantic:reverse').roles,{sender:['person:b'],recipient:['person:a']});
  assert.ok(after.workspace.schema.relationTypes.some(item => item.id === 'test:teaching'));
  assert.equal(after.workspace.relations.find(item => item.id === 'relation:new').mailuoSemantics.items.length,2);
  assert.ok(after.workspace.views.find(item => item.id === 'view:layers').authoredDisplay.relationDisplays.some(item => item.id === 'display:new'));
  const replay = await invoke('change_commit',confirmation);
  assert.equal(replay.receipt.replayed,true);
  assert.deepEqual(await snapshot(),after);
  await reject('change_commit',staleConfirmation);
  assert.deepEqual(await snapshot(),after);
  const undone = await invoke('undo',{...a,expectedRevision:committed.revision,requestId:randomUUID()});
  assert.deepEqual((await snapshot()).workspace,before.workspace);
  assert.equal(undone.canRedo,true);
  const redone = await invoke('redo',{...a,expectedRevision:undone.revision,requestId:randomUUID()});
  assert.deepEqual((await snapshot()).workspace,after.workspace);
  const output = join(root,'saved.mlproj');
  await cli(env,'export',{...a,expectedRevision:redone.revision},['--output',output]);
  const saved = await decodeProject(await readFile(output));
  assert.deepEqual(saved.workspace,after.workspace);
  const reopened = await cli(env,'open',undefined,['--file',output]);
  assert.notEqual(reopened.sessionId,sessionId);
  assert.deepEqual(reopened.workspace,after.workspace);
});
