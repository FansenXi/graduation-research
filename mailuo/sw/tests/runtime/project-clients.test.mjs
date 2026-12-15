import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {mkdtemp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {text} from 'node:stream/consumers';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {decodeProject, encodeProject, replaceProjectWorkspace} from '../../dist/project-files/src/project-codec.js';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
async function startService(env) {
  const child = spawn(process.execPath, ['tools/run-project-server.mjs'], {cwd, env, windowsHide: true});
  child.stderr.pipe(process.stderr);
  const lines = createInterface({input: child.stdout});
  const closed = once(child, 'close');
  const url = await Promise.race([once(lines, 'line').then(([line]) => JSON.parse(line).address),
    closed.then(() => { throw Error('服务在就绪前退出'); })]);
  return {url, async close() { child.kill(); await closed; }};
}
async function cli(env, name, input, args = []) {
  const child = spawn(process.execPath, ['tools/project-client/cli.mjs', name, ...(input ? ['--input', '-'] : []), ...args], {cwd, env, windowsHide: true});
  const done = once(child, 'close'), out = text(child.stdout), err = text(child.stderr);
  child.stdin.end(input ? JSON.stringify(input) : undefined);
  const [[status], stdout, stderr] = await Promise.all([done, out, err]);
  if (status !== 0) throw Error(stderr);
  return JSON.parse(stdout);
}

test('CLI and MCP share one editable session, idempotent writes, undo history and exported attachments across restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mailuo-cli-mcp-'));
  const site = join(root, 'site');
  await mkdir(site);
  await writeFile(join(site, 'index.html'), '<html><head></head></html>');
  const env = {...process.env, MAILUO_SERVICE_ROOT: join(root, 'sessions'), MAILUO_SERVICE_SITE: site, MAILUO_SERVICE_PORT: '0'};
  delete env.MAILUO_SERVICE_TOKEN;
  let service = await startService(env);
  t.after(async () => service.close());
  env.MAILUO_SERVICE_URL = service.url;
  const example = await decodeProject(new Uint8Array(await readFile(new URL('../../../案例项目/克虏伯与满德商行_书页案例.mlproj', import.meta.url))));
  const attachment = Uint8Array.from([0, 7, 0, 255, 65]);
  const path = 'attachments/notes.bin';
  example.resources.set(path, attachment);
  example.manifest.resources.push({kind:'attachment',path,size:attachment.length,sha256:createHash('sha256').update(attachment).digest('hex')});
  const inputFile = join(root, 'input.mlproj');
  await writeFile(inputFile, await encodeProject(example));
  const opened = await cli(env, 'open', undefined, ['--file', inputFile]);
  const client = new Client({name:'acceptance',version:'1.0.0'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:['tools/project-client/mcp.mjs'],cwd,env}));
  t.after(() => client.close());
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'project_confirm'));
  async function invoke(name, args) {
    const r = await client.callTool({name:'project_' + name,arguments:args});
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  }
  const sessionId = opened.sessionId;
  const c = await invoke('connect', {sessionId});
  const original = opened.workspace.records[0];
  const identity = {sessionId,clientId:c.clientId};
  const change = {expectedRevision:opened.revision,requestId:randomUUID(),operations:[{
    type:'record.upsert',expectedRevision:original.revision,value:{...original,fields:{...original.fields,name:'已核查的名称'}},
  }]};
  const preview = await invoke('preview', {...identity,...change});
  assert.equal(preview.revision, 0);
  const edited = await invoke('commit', {...identity,...change});
  assert.equal(edited.workspace.records[0].fields.name,'已核查的名称');
  const cliIdentity = {sessionId,clientId:opened.clientId};
  assert.deepEqual((await cli(env, 'snapshot', cliIdentity)).workspace,edited.workspace);
  const undone = await cli(env,'undo',{...cliIdentity,expectedRevision:1,requestId:randomUUID()});
  assert.deepEqual(undone.workspace,opened.workspace);
  assert.equal(undone.canRedo,true);
  await service.close();
  service = await startService(env);
  env.MAILUO_SERVICE_URL = service.url;
  const resumed = await cli(env,'connect',{sessionId});
  assert.equal(resumed.revision,undone.revision);
  const reconnect = {sessionId,clientId:resumed.clientId};
  const replay = await cli(env,'commit',{...reconnect,...change});
  assert.equal(replay.receipt.replayed,true);
  assert.equal(replay.receipt.committedRevision,1);
  assert.deepEqual(replay.workspace,undone.workspace);
  assert.equal(replay.canRedo,true);
  await assert.rejects(cli(env,'commit',{...reconnect,...change,operations:[]}),/different|reused|相同|冲突/);
  const redone = await cli(env,'redo',{...reconnect,expectedRevision:resumed.revision,requestId:randomUUID()});
  assert.deepEqual(redone.workspace,edited.workspace);
  const outputFile = join(root,'saved.mlproj');
  await cli(env,'export',{...reconnect,expectedRevision:redone.revision},['--output',outputFile]);
  const saved = await decodeProject(new Uint8Array(await readFile(outputFile)));
  assert.deepEqual(saved.workspace,edited.workspace);
  assert.deepEqual(saved.resources.get(path),attachment);
  const reopened = await cli(env,'open',undefined,['--file',outputFile]);
  assert.notEqual(reopened.sessionId,sessionId);
  assert.deepEqual(reopened.workspace,saved.workspace);
});

test('official MCP tools publish discoverable, atomic increments to a real layered project', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mailuo-layer-edit-'));
  t.diagnostic(`Isolated project and history: ${root}`);
  const site = join(root, 'site'), storeRoot = join(root, 'sessions');
  await mkdir(site);
  await writeFile(join(site, 'index.html'), '<html><head></head></html>');
  const env = {...process.env, MAILUO_SERVICE_ROOT:storeRoot, MAILUO_SERVICE_SITE:site, MAILUO_SERVICE_PORT:'0'};
  delete env.MAILUO_SERVICE_TOKEN;
  let service = await startService(env);
  t.after(async () => service.close());
  env.MAILUO_SERVICE_URL = service.url;
  const client = new Client({name:'layer-edit-acceptance',version:'1.0.0'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:['tools/project-client/mcp.mjs'],cwd,env}));
  t.after(() => client.close());
  const call = (name, args) => client.callTool({name:'project_' + name,arguments:args});
  async function invoke(name, args) {
    const result = await call(name, args);
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }

  const {tools} = await client.listTools();
  const layoutTool = tools.find(tool=>tool.name==='project_layer_layout');
  assert.ok(layoutTool);
  assert.match(layoutTool.description,/requiresConfirmation/);
  assert.match(layoutTool.description,/confirmManualLayout/);
  assert.equal(layoutTool.inputSchema.properties.confirmManualLayout.type,'boolean');
  assert.equal(layoutTool.inputSchema.required?.includes('confirmManualLayout')??false,false);
  assert.ok(tools.some(tool=>tool.name==='project_layer_move'));
  const layerTool = tools.find(tool=>tool.name==='project_layer_edit');
  assert.match(layerTool.description,/project_layer_targets/);
  assert.match(layerTool.description,/requestId/);
  assert.match(layerTool.description,/不同共享对象/);
  assert.match(layerTool.description,/不要求存在普通关系/);
  assert.match(layerTool.description,/不能替代/);
  const operationsSchema = layerTool.inputSchema.properties.operations;
  assert.deepEqual(operationsSchema.items.anyOf.map(item=>item.properties.type.const),
    ['node-display.add','relation-display.add','layer-transition.add']);
  assert.match(operationsSchema.items.anyOf[1].properties.branches.items.properties.role.description,/roles/);
  const transitionSchema = operationsSchema.items.anyOf[2].properties;
  assert.match(transitionSchema.upperNodeDisplayId.description,/不同图层/);
  assert.match(transitionSchema.lowerNodeDisplayId.description,/可以是不同共享对象/);
  assert.match(transitionSchema.lowerNodeDisplayId.description,/只建立导航映射/);
  assert.doesNotMatch(JSON.stringify(layerTool),/同一共享对象|same record/);
  const [example] = operationsSchema.examples;
  assert.equal(example[2].branches[0].nodeDisplayId,example[0].id);
  assert.equal(example[3].lowerNodeDisplayId,example[1].id);
  assert.deepEqual((await cli(env,'layer_edit',undefined,['--help'])).properties.operations,operationsSchema);
  const layoutCli = await cli(env,'layer_layout',undefined,['--help']);
  assert.equal(layoutCli.properties.confirmManualLayout.type,'boolean');
  assert.equal(layoutCli.required?.includes('confirmManualLayout')??false,false);

  const input = new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的科学协作_沿着材料读.mlproj', import.meta.url);
  const inputBytes = await readFile(input);
  const document = await decodeProject(inputBytes);
  const {workspace}=document;
  const correspondence=workspace.records.find(record=>record.id==='r:letter1686');
  workspace.schema.recordTypes.find(type=>type.id===correspondence.typeId).fields.push(
    {id:'catalogue_title',dataType:'string'},{id:'reading_title',dataType:'string'},
    {id:'constructor',dataType:'string'},{id:'toString',dataType:'string'},{id:'title',dataType:'string'},
  );
  workspace.schema.presentation={fieldRoles:{label:'catalogue_title'}};
  correspondence.fields.catalogue_title='编目视图的书信标题';
  correspondence.fields.reading_title='阅读视图的书信标题';
  correspondence.fields.constructor='记录自身的编目标签';
  correspondence.fields.toString='记录自身的检索标签';
  const titledRecord=workspace.records.find(record=>record.id==='r:ms69');
  titledRecord.fields.title='手稿的封面题名';
  workspace.views.push({id:'view:reading',positions:{},presentation:{fieldRoles:{label:'reading_title'}}});
  for(const label of ['constructor','toString']){
    workspace.views.push({id:`view:${label}`,positions:{},presentation:{fieldRoles:{label}}});
  }
  const correspondenceRelation=workspace.relations.find(relation=>relation.id==='rel:letter1686');
  workspace.schema.relationTypes.find(type=>type.id===correspondenceRelation.typeId).fields.push({id:'alias',dataType:'string'});
  correspondenceRelation.fields.alias='画布上的通信别名';
  workspace.relations.find(relation=>relation.id==='rel:principia').fields.name='资料字段的印刷标题';
  const preservedDisplay = document.workspace.views[0].authoredDisplay;
  preservedDisplay['test:annotation'] = {text:'现有扩展',values:[0,null]};
  preservedDisplay.nodeDisplays[0].position['test:adjustment'] = {source:'原位置'};
  const attachment = Uint8Array.from([18,0,255,34,5]), attachmentPath = 'attachments/acceptance.bin';
  const attachmentDescriptor={kind:'attachment',path:attachmentPath,size:attachment.length,
    sha256:createHash('sha256').update(attachment).digest('hex')};
  document.resources.set(attachmentPath,attachment);
  document.manifest.resources.push(attachmentDescriptor);
  const fixture = await replaceProjectWorkspace(document,Buffer.from(JSON.stringify(document.workspace)));
  const inputFile = join(root,'input.mlproj');
  await writeFile(inputFile,await encodeProject(fixture));
  const opened = await cli(env,'open',undefined,['--file',inputFile]);
  const {sessionId} = opened;
  const connected = await invoke('connect',{sessionId});
  const mcpIdentity = {sessionId,clientId:connected.clientId}, cliIdentity = {sessionId,clientId:opened.clientId};
  const targets = await invoke('layer_targets',mcpIdentity);
  const original = await invoke('snapshot',mcpIdentity);
  assert.deepEqual(original.workspace,document.workspace);
  assert.equal(targets.revision,original.revision);
  assert.deepEqual(await cli(env,'layer_targets',cliIdentity),targets);
  assert.ok(!Object.hasOwn(targets,'workspace'));
  assert.equal(targets.records.find(record=>record.id===correspondence.id).name,'编目视图的书信标题');
  const readingTargets=await invoke('layer_targets',{...mcpIdentity,viewId:'view:reading'});
  assert.equal(readingTargets.records.find(record=>record.id===correspondence.id).name,'阅读视图的书信标题');
  assert.equal(readingTargets.revision,targets.revision);
  assert.deepEqual(readingTargets.views,targets.views);
  const namedRecords=[correspondence.id,titledRecord.id,'r:opticalletter'];
  const ownFieldTargets=await Promise.all(['constructor','toString'].map(label=>
    invoke('layer_targets',{...mcpIdentity,viewId:`view:${label}`}),
  ));
  assert.deepEqual(ownFieldTargets.map(result=>namedRecords.map(id=>result.records.find(record=>record.id===id).name)),[
    ['记录自身的编目标签','手稿的封面题名','未命名记录'],
    ['记录自身的检索标签','手稿的封面题名','未命名记录'],
  ]);
  assert.equal(targets.relations.find(relation=>relation.id===correspondenceRelation.id).name,'画布上的通信别名');
  const printing=targets.relations.find(relation=>relation.id==='rel:principia');
  assert.equal(printing.name,'《原理》的写作与付印');
  assert.equal(printing.storedName,'资料字段的印刷标题');
  const store = createNodeWorkspaceHistoryStore(join(storeRoot,sessionId,'history'));
  const state = async () => JSON.parse((await store.inspect()).record.serialized).state;
  const initial = await state();
  const [view] = targets.views;
  const overview='layer:overview', detail='layer:principia', recordId='r:letter1686', relationId='rel:letter1686';
  const shared = targets.relations.find(relation=>relation.id===relationId);
  assert.ok(view.layers.some(layer=>layer.id===overview));
  assert.ok(view.layers.some(layer=>layer.id===detail));
  assert.ok(targets.records.some(record=>record.id===recordId));
  assert.ok(!Object.hasOwn(view,'authoredDisplay'));
  assert.ok(!Object.hasOwn(view.nodeDisplays[0],'position'));
  assert.deepEqual(Object.keys(shared.roles),['writer','recipient','mentioned','subject','letter']);
  const overviewDisplay='test:letter:overview', detailDisplay='test:letter:detail';
  const additions = [
    {type:'node-display.add',id:overviewDisplay,layerId:overview,recordId,position:{x:60,y:0}},
    {type:'node-display.add',id:detailDisplay,layerId:detail,recordId},
  ];
  const displayRelation = (layerId, letterDisplay, roles) => ({
    type:'relation-display.add',id:'test:relation:' + layerId,layerId,relationId,
    branches:roles.map(role=>({
      id:'branch:' + role,role,nodeDisplayId:role==='letter'?letterDisplay:
        view.nodeDisplays.find(node=>node.layerId===layerId&&node.recordId===shared.roles[role][0]).id,
    })),
  });
  const overviewRelation = displayRelation(overview,overviewDisplay,['writer','recipient','subject','letter']);
  const detailRelation = displayRelation(detail,detailDisplay,Object.keys(shared.roles));
  const transition = {type:'layer-transition.add',id:'test:route',upperNodeDisplayId:overviewDisplay,lowerNodeDisplayId:detailDisplay};
  const earlierDetail = view.nodeDisplays.find(node=>node.layerId===detail&&node.recordId===recordId);
  const routeToExisting = {...transition,id:'test:route:existing',lowerNodeDisplayId:earlierDetail.id};
  const otherRecordDetail = view.nodeDisplays.find(node=>node.layerId===detail&&node.recordId!==recordId);
  assert.ok(otherRecordDetail,'the project has another record displayed on the detail layer');
  const routeToOtherRecord = {type:'layer-transition.add',id:'test:route:other-record',
    upperNodeDisplayId:overviewDisplay,lowerNodeDisplayId:otherRecordDetail.id};
  const operations = [...additions,overviewRelation,detailRelation,transition,routeToExisting,routeToOtherRecord];
  let change = {viewId:view.id,expectedRevision:original.revision,requestId:randomUUID(),operations};
  const preview = await invoke('layer_edit',{...mcpIdentity,...change,mode:'preview'});
  assert.equal(preview.revision,original.revision);
  assert.deepEqual(preview.changes,[{kind:'view',id:view.id}]);
  assert.deepEqual(await state(),initial);

  async function rejectOperations(operations, message) {
    const result = await call('layer_edit',{...mcpIdentity,...change,requestId:randomUUID(),operations,mode:'commit'});
    assert.ok(result.isError, JSON.stringify(result.content));
    assert.match(result.content[0].text,message);
    assert.deepEqual(await state(),initial);
  }
  await rejectOperations([{...additions[0],layerId:'layer:missing'}],/layer-missing/);
  await rejectOperations([{...additions[0],recordId:'record:missing'}],/record-missing/);
  await rejectOperations([additions[0],{...overviewRelation,relationId:'relation:missing'}],/relation-missing/);
  await rejectOperations([additions[0],{...overviewRelation,branches:[
    {...overviewRelation.branches[0],nodeDisplayId:overviewRelation.branches[1].nodeDisplayId},
  ]}],/participant-removed/);
  await rejectOperations([additions[0],{...overviewRelation,branches:[
    {...overviewRelation.branches[0],role:'role:missing'},
  ]}],/role-missing/);
  await rejectOperations([overviewRelation,...additions],/node display .*not found/);
  const otherRecordOverview = view.nodeDisplays.find(node=>node.layerId===overview&&node.recordId!==recordId);
  assert.ok(otherRecordOverview,'the project has another record displayed on the overview layer');
  await rejectOperations([...additions,{...transition,lowerNodeDisplayId:otherRecordOverview.id}],/different layers|transition-same-layer/);
  await rejectOperations([additions[0],{...transition,lowerNodeDisplayId:overviewDisplay}],/different layers|transition-same-layer/);
  await rejectOperations([...additions,transition,{...transition,id:'test:duplicate-route'}],/already exists|transition-duplicate/);
  await rejectOperations([...additions,transition,{...transition,id:'test:route',lowerNodeDisplayId:routeToExisting.lowerNodeDisplayId}],/already exists|duplicate/);
  const rawInvalid = await call('commit',{...mcpIdentity,expectedRevision:original.revision,requestId:randomUUID(),operations:[
    {type:'view.edit',viewId:view.id,operations:[additions[0],{...overviewRelation,branches:[
      {...overviewRelation.branches[0],participantId:recordId},
    ]}]},
  ]});
  assert.ok(rawInvalid.isError);
  assert.match(rawInvalid.content[0].text,/unsupported field/);
  assert.deepEqual(await state(),initial);

  const earlier = await cli(env,'layer_edit',{...cliIdentity,...change,requestId:randomUUID(),mode:'commit',
    operations:[{type:'node-display.add',id:'test:unrelated',layerId:'layer:optics',recordId}]});
  const intervening = await state();
  const stale = await call('layer_edit',{...mcpIdentity,...change,mode:'commit'});
  assert.ok(stale.isError);
  assert.match(stale.content[0].text,/stale|变化|revision/);
  assert.deepEqual(await state(),intervening);
  change = {...change,expectedRevision:earlier.revision,requestId:randomUUID()};
  await invoke('layer_edit',{...mcpIdentity,...change,mode:'preview'});
  const committed = await invoke('layer_edit',{...mcpIdentity,...change,mode:'commit'});
  const expected = structuredClone(intervening.workspace);
  const expectedConfig = expected.views[0].authoredDisplay;
  expectedConfig.nodeDisplays.push(
    {id:overviewDisplay,entityId:recordId,layerId:overview,position:{x:60,y:0},fixed:true},
    {id:detailDisplay,entityId:recordId,layerId:detail,position:{x:0,y:0},fixed:true},
  );
  for(const display of [overviewRelation,detailRelation])expectedConfig.relationDisplays.push({
    id:display.id,layerId:display.layerId,relationId,
    branches:display.branches.map(branch=>({...branch,participantId:shared.roles[branch.role][0]})),
  });
  (expectedConfig.transitions??=[]).push(
    {id:transition.id,upperNodeDisplayId:overviewDisplay,lowerNodeDisplayId:detailDisplay},
    {id:routeToExisting.id,upperNodeDisplayId:overviewDisplay,lowerNodeDisplayId:earlierDetail.id},
    {id:routeToOtherRecord.id,upperNodeDisplayId:overviewDisplay,lowerNodeDisplayId:otherRecordDetail.id},
  );
  assert.ok(!Object.hasOwn(committed,'workspace'));
  assert.deepEqual((await invoke('snapshot',mcpIdentity)).workspace,expected);
  const updatedTargets = await invoke('layer_targets',mcpIdentity);
  assert.deepEqual(updatedTargets.views[0].nodeDisplays.slice(-2),[
    {id:overviewDisplay,recordId,layerId:overview},{id:detailDisplay,recordId,layerId:detail},
  ]);
  assert.equal(committed.revision,earlier.revision + 1);
  assert.equal(committed.receipt.replayed,false);
  const published = await state();
  assert.equal(published.past.length,2);
  assert.equal(published.future.length,0);
  assert.deepEqual(published.past[1].before,intervening.workspace);
  assert.deepEqual(published.past[1].after,expected);
  assert.equal(published.receipts.length,2);
  const repeated = await invoke('layer_edit',{...mcpIdentity,...change,mode:'commit'});
  assert.equal(repeated.receipt.replayed,true);
  assert.deepEqual(await state(),published);
  const mismatch = await call('layer_edit',{...mcpIdentity,...change,mode:'commit',operations:[additions[0]]});
  assert.ok(mismatch.isError);
  assert.match(mismatch.content[0].text,/different|reused|相同|冲突/);
  assert.deepEqual(await state(),published);

  const undone = await cli(env,'undo',{...cliIdentity,expectedRevision:committed.revision,requestId:randomUUID()});
  assert.deepEqual(undone.workspace,intervening.workspace);
  const afterUndo = await state();
  assert.equal(afterUndo.past.length,1);
  assert.deepEqual(afterUndo.future,[published.past[1]]);
  await service.close();
  service = await startService(env);
  env.MAILUO_SERVICE_URL = service.url;
  const resumed = await cli(env,'connect',{sessionId});
  assert.equal(resumed.revision,undone.revision);
  const resumedIdentity = {sessionId,clientId:resumed.clientId};
  const replay = await cli(env,'layer_edit',{...resumedIdentity,...change,mode:'commit'});
  assert.equal(replay.receipt.replayed,true);
  assert.equal(replay.receipt.committedRevision,committed.revision);
  assert.deepEqual(await state(),afterUndo);
  const redone = await cli(env,'redo',{...resumedIdentity,expectedRevision:undone.revision,requestId:randomUUID()});
  assert.deepEqual(redone.workspace,expected);
  const output = join(root,'saved.mlproj');
  await cli(env,'export',{...resumedIdentity,expectedRevision:redone.revision},['--output',output]);
  const saved = await decodeProject(await readFile(output));
  assert.deepEqual(saved.workspace,expected);
  assert.deepEqual(saved.manifest.resources.find(resource=>resource.path===attachmentPath),attachmentDescriptor);
  assert.deepEqual(saved.resources.get(attachmentPath),attachment);
  const reopened = await cli(env,'open',undefined,['--file',output]);
  assert.notEqual(reopened.sessionId,sessionId);
  assert.deepEqual(reopened.workspace,expected);
  assert.deepEqual(await readFile(input),inputBytes);

  const positionRequest={...resumedIdentity,expectedRevision:redone.revision,requestId:randomUUID(),viewId:view.id,
    nodeDisplayIds:[overviewDisplay],delta:{x:5,y:0}};
  const positionPreview=await cli(env,'layer_move',{...positionRequest,mode:'preview'});
  assert.equal(updatedTargets.views[0].layers.find(layer=>layer.id===overview).layoutMode,'manual');
  assert.deepEqual(positionPreview.requiresConfirmation,[]);
  const positioned=await cli(env,'layer_move',{...positionRequest,mode:'commit',previewId:positionPreview.previewId});
  const moved=positioned.workspace.views[0].authoredDisplay;
  assert.equal(moved.layers.find(layer=>layer.id===overview).mailuoLayoutMode,
    expectedConfig.layers.find(layer=>layer.id===overview).mailuoLayoutMode);
  assert.deepEqual(moved.nodeDisplays.find(item=>item.id===overviewDisplay).position,{x:65,y:0});
  assert.deepEqual(moved.nodeDisplays.filter(item=>item.id!==overviewDisplay),
    expectedConfig.nodeDisplays.filter(item=>item.id!==overviewDisplay));
  const reversed=await cli(env,'undo',{...resumedIdentity,expectedRevision:positioned.revision,requestId:randomUUID()});
  assert.deepEqual(reversed.workspace,expected);
});
