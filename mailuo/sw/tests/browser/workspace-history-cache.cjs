'use strict';

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const fixture=require('../fixtures/authored-view-two-layers.json');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';

async function run(){
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext(),key=`workspace:history-test-${randomUUID()}`;
  let sample=structuredClone(fixture);sample.formatVersion='0.5.2';sample.exchange={format:'mailuo-exchange',version:1};
  sample.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'evidence'}]}];
  sample.citations=[{id:'citation:one',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:3},excerpt:'evi'},status:'unverified'}];
  sample.extension={opaque:[null,{keep:'value'}]};
  async function createPage(){
    const page=await context.newPage();
    await page.route('**/__history-cache-test__.html*',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>history cache</title>'}));
    await page.goto(new URL('/__history-cache-test__.html',base).href);
    await page.evaluate(async()=>{
      window.work=await import('/src/workspace.ts');
      window.cache=await import('/src/app-project-cache.ts');
      window.historyCache=await import('/src/workspace-history-cache.ts');
      window.historyStore=await import('/src/workspace-history-store.ts');
      window.project=await import('/src/project-file-adapter.ts');
    });
    return page;
  }
  try{
    const first=await createPage(),second=await createPage();
    sample=await first.evaluate(async raw=>{
      const old=await work.parseWorkspace(JSON.stringify(raw));
      return work.materializeWorkspace(await work.createV3WorkspaceCopy(old,old.id));
    },sample);
    assert.equal(sample.formatVersion,'0.5.3');
    const original=await first.evaluate(async({raw,key})=>{
      const workspace=await work.parseWorkspace(JSON.stringify(raw));
      const snapshot=cache.captureWorkspaceCache(workspace);
      await cache.createWorkspaceCache(snapshot,key,{name:'history test'});
      const record=await historyCache.createWorkspaceHistoryCache(key,snapshot,{revision:0,serialized:'initial'});
      return {snapshot,record};
    },{raw:sample,key});
    const secondRead=await second.evaluate(key=>historyCache.readWorkspaceHistoryCache(key),key);
    assert.deepEqual(secondRead,{workspace:original.snapshot,history:original.record});
    const candidate=async(page,name)=>page.evaluate(async({raw,name})=>{
      const copy=structuredClone(raw);copy.records[0].fields.name=name;copy.records[0].revision=1;
      return cache.captureWorkspaceCache(await work.parseWorkspace(JSON.stringify(copy)));
    },{raw:sample,name});
    const left=await candidate(first,'left'),right=await candidate(second,'right');
    const attempts=await Promise.allSettled([
      first.evaluate(({key,expected,next})=>historyCache.publishWorkspaceHistoryCache(key,expected,next,{revision:1,serialized:'left'}),
        {key,expected:original.record,next:left}),
      second.evaluate(({key,expected,next})=>historyCache.publishWorkspaceHistoryCache(key,expected,next,{revision:1,serialized:'right'}),
        {key,expected:original.record,next:right}),
    ]);
    assert.equal(attempts.filter(result=>result.status==='fulfilled').length,1,'only one transaction may publish');
    assert.equal(attempts.filter(result=>result.status==='rejected').length,1,'the stale transaction must fail');
    const winner=attempts[0].status==='fulfilled'?'left':'right';
    const actual=await first.evaluate(key=>historyCache.readWorkspaceHistoryCache(key),key);
    assert.deepEqual(actual.workspace,winner==='left'?left:right);
    assert.equal(actual.history.serialized,winner);assert.equal(actual.history.revision,1);
    assert.deepEqual(actual.history.workspace,actual.workspace,'history and cache must commit the same workspace');
    const materialized=await first.evaluate(async value=>work.materializeWorkspace(work.workspaceFromLocalSession(value)),actual.workspace);
    assert.equal(materialized.records[0].fields.name,winner);
    assert.deepEqual(materialized.relations,sample.relations);assert.deepEqual(materialized.citations,sample.citations);
    assert.deepEqual(materialized.sourceVersions,sample.sourceVersions);assert.deepEqual(materialized.extension,sample.extension);
    await first.close();
    const reopened=await createPage();
    assert.deepEqual(await reopened.evaluate(key=>historyCache.readWorkspaceHistoryCache(key),key),actual,
      'another page must recover the same committed cache and history');
    const changed=structuredClone(actual.workspace);changed.session.current.records[0].fields.name='external edit';
    await reopened.evaluate(({key,expected,next})=>cache.saveWorkspaceCache(next,key,expected),{key,expected:actual.workspace,next:changed});
    await assert.rejects(reopened.evaluate(({key,expected,next})=>historyCache.publishWorkspaceHistoryCache(key,expected,next,
      {revision:2,serialized:'must not publish'}),{key,expected:actual.history,next:actual.workspace}),/changed|conflict|变化|修改/i);
    const afterConflict=await reopened.evaluate(key=>historyCache.readWorkspaceHistoryCache(key),key);
    assert.deepEqual(afterConflict.workspace,changed,'the external edit must remain intact');
    assert.deepEqual(afterConflict.history,actual.history,'a failed CAS must not change history');

    const readonlyKey=`workspace:history-readonly-${randomUUID()}`;
    const readonly=await reopened.evaluate(async({raw,key})=>{
      const workspace=await work.parseWorkspace(JSON.stringify(raw));
      const snapshot=project.markProjectWorkspaceCache(cache.captureWorkspaceCache(workspace),true);
      await cache.createWorkspaceCache(snapshot,key,{name:'readonly'});
      return snapshot;
    },{raw:sample,key:readonlyKey});
    await assert.rejects(reopened.evaluate(({key,snapshot})=>historyCache.createWorkspaceHistoryCache(key,snapshot,
      {revision:0,serialized:'readonly'}),{key:readonlyKey,snapshot:readonly}),/readonly|read.only|只读/i);
    const readonlyAfter=await reopened.evaluate(key=>historyCache.readWorkspaceHistoryCache(key),readonlyKey);
    assert.deepEqual(readonlyAfter.workspace,readonly);assert.equal(readonlyAfter.history,undefined);
    const realKey=`workspace:history-ordered-${randomUUID()}`;
    const result=await reopened.evaluate(async({raw,key})=>{
      const workspace=await work.parseWorkspace(JSON.stringify(raw));
      const snapshot=cache.captureWorkspaceCache(workspace);
      await cache.createWorkspaceCache(snapshot,key,{name:'ordered history'});
      const publications=[];
      const store=historyStore.createBrowserWorkspaceHistoryStore({key,expectedWorkspace:()=>snapshot,
        onPublish:value=>publications.push(value)});
      const api=historyStore.createWorkspaceHistoryApi(store);
      let session=await api.startWorkspaceSession(raw.id,raw);
      const perform=async(requestId,action)=>{
        const request={workspaceId:raw.id,expectedRevision:session.revision,requestId,action};
        const plan=await api.prepareHistoryAction(session,request);
        session=(await api.commitHistoryAction(session,plan)).session;
      };
      const record=raw.records.find(item=>item.id==='person:a');
      await perform('rename',{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,
        value:{...record,fields:{...record.fields,name:'甲修订'}}}]});
      await perform('move',{kind:'edit',operations:[{type:'view.edit',viewId:'view:layers',operations:[{
        type:'node-displays.position',layerId:'layer:letters',items:[{id:'node:a:letters',position:{x:45,y:30}}]}]}]});
      await perform('undo-move',{kind:'undo'});const afterUndo=structuredClone(session);
      await perform('redo-move',{kind:'redo'});
      const stored=await historyCache.readWorkspaceHistoryCache(key);
      const materialized=await work.materializeWorkspace(work.workspaceFromLocalSession(stored.workspace));
      return {afterUndo,afterRedo:structuredClone(session),materialized,stored,publications:publications.length};
    },{raw:sample,key:realKey});
    const find=(state,id)=>state.workspace.views[0].authoredDisplay.nodeDisplays.find(item=>item.id===id);
    assert.equal(result.afterUndo.workspace.records[0].fields.name,'甲修订');
    assert.deepEqual(find(result.afterUndo,'node:a:letters').position,{x:10,y:20});
    assert.deepEqual(find(result.afterRedo,'node:a:letters').position,{x:45,y:30});
    assert.deepEqual(find(result.afterRedo,'node:a:people').position,{x:15,y:120});
    assert.deepEqual(result.afterRedo.workspace.relations,sample.relations);
    assert.deepEqual(result.afterRedo.workspace.citations,sample.citations);
    assert.deepEqual(result.materialized,result.afterRedo.workspace);
    assert.equal(result.stored.history.revision,4);assert.equal(result.publications,4);
    const recovered=await second.evaluate(async({key,id})=>{
      const api=historyStore.createWorkspaceHistoryApi(historyStore.createBrowserWorkspaceHistoryStore({key,expectedWorkspace:()=>undefined}));
      return api.loadWorkspaceSession(id);
    },{key:realKey,id:sample.id});
    assert.deepEqual(recovered,result.afterRedo,'another tab must reload the same operation sequence');
    console.log('PASS atomic browser history/cache publication, two-tab conflict, reopen and read-only guard');
  }finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
