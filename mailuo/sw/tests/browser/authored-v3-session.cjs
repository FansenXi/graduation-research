'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {resolve}=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const fixture=require('../fixtures/authored-view-two-layers.json');
const origin=process.env.MAILUO_BASE_URL||'http://127.0.0.1:19381/';

async function main(){
  const {migrateWorkspaceV2ToV3}=await import('../../dist/package-io/src/index.js');
  const {prepareAnyWorkspaceBatch}=await import('../../tools/workspace-batch.mjs');
  const old={...structuredClone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},
    sourceVersions:[{sourceId:'source:letter',versionId:'old',pages:[{pageId:'p1',text:'甲乙'}]}],
    citations:[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'old',pageId:'p1',excerpt:'甲',range:{start:0,end:1}},status:'unverified'}],
    vendor:{keep:[null,'opaque']}};
  old.schema.relationTypes[0].roles.recipient={min:1,max:1};old.schema.relationTypes[0].roles.carrier={min:1,max:1};
  old.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});old.relations[0].roles.carrier=['person:c'];
  old.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:220,y:20}});
  old.views[0].authoredDisplay.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  const v3=await migrateWorkspaceV2ToV3(old);
  const pending=(await prepareAnyWorkspaceBatch(v3,[{type:'record.delete-linked',id:'person:b',expectedRevision:0}])).workspace;
  const browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext(),id='v3-'+randomUUID();
  async function page(){
    const p=await context.newPage();
    await p.route('**/__v3-depth-contract__.html*',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>V3</title>'}));
    await p.goto(new URL('/__v3-depth-contract__.html?workspace='+id,origin).href);
    const harness='/@fs/'+resolve('tests/browser/authored-v3-harness.tsx').replaceAll('\\','/');
    await p.evaluate(async path=>{window.work=await import('/src/workspace.ts');window.snap=await import('/src/local-snapshots.ts');
      window.cite=await import('/src/citation-workspace.ts');window.harness=await import(path);},harness);
    return p;
  }
  try{
    const a=await page();
    await a.evaluate(async raw=>{
      window.ws=await work.parseWorkspace(JSON.stringify(raw));
      ws=work.stageWorkspaceViewEdit(ws,{type:'layer.depth.set',id:'layer:people',depth:-8});
      ws=work.stageWorkspaceViewEdit(ws,work.planNewWorkspaceLayer(ws,{id:'layer:new',name:'新层',visible:true}));
      ws=await cite.stageWorkspaceCitationEdit(ws,{type:'citation.set',value:{id:'citation:2',target:{kind:'relation',id:'relation:letter'},
        locator:{sourceId:'source:letter',versionId:'old',pageId:'p1',excerpt:'甲',range:{start:0,end:1}},status:'unverified'}});
      await work.saveLocal(ws,work.localWorkspaceKey,'V3 保存');
      window.named=await snap.createLocalSnapshot(ws,'V3 快照');
      harness.renderProjection(ws,1);
    },pending);
    await a.waitForFunction(()=>document.querySelector('#versioned-projection')?.dataset.depths?.includes('-13.5'));
    const result=await a.evaluate(async()=>({depths:JSON.parse(document.querySelector('#versioned-projection').dataset.depths),
      snapshot:JSON.parse(await snap.exportLocalSnapshot(named.id,'json')),archive:Array.from(await snap.exportLocalSnapshot(named.id,'archive'))}));
    assert.deepEqual(result.depths,[['layer:letters',0,1],['layer:people',-8,1],['layer:new',-13.5,1]]);
    assert.equal(result.snapshot.formatVersion,'0.5.3');assert.equal(result.snapshot.relations[0].mailuoRelationCompletion.status,'incomplete');
    assert.equal(result.snapshot.citations.length,2);assert.deepEqual(result.snapshot.vendor,old.vendor);
    await a.close();
    const b=await page();
    const restored=await b.evaluate(async({snapshot,archive})=>{
      window.ws=await work.restoreLocal();const input=JSON.stringify(snapshot);
      const fromJson=await snap.importLocalSnapshot(input),fromArchive=await snap.importLocalSnapshot(Uint8Array.from(archive));
      const exported=await work.materializeWorkspace(ws);harness.renderProjection(ws,2);
      return {version:exported.formatVersion,relations:exported.relations,citations:exported.citations,sourceVersions:exported.sourceVersions,
        depth:exported.views[0].authoredDisplay.layers[1].mailuoLayerDepth.depth,vendor:exported.vendor,fromJson,fromArchive};
    },result);
    assert.equal(restored.version,'0.5.3');assert.equal(restored.depth,-8);assert.equal(restored.citations.length,2);
    assert.equal(restored.relations[0].mailuoRelationCompletion.status,'incomplete');
    assert.deepEqual(restored.sourceVersions,old.sourceVersions);assert.deepEqual(restored.vendor,old.vendor);
    await b.waitForFunction(()=>document.querySelector('#versioned-projection')?.dataset.depths?.includes('-13.5'));
    const legacy=structuredClone(old);legacy.views[0].authoredDisplay.layers[1].mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:-8};
    await b.evaluate(async raw=>{window.legacy=await work.parseWorkspace(JSON.stringify(raw));harness.renderProjection(legacy,3);},legacy);
    await b.waitForFunction(()=>document.querySelector('#versioned-projection')?.dataset.depths==='[["layer:letters",0,1],["layer:people",0,1]]');
    console.log('PASS V3 browser cache, pending relation, citation edit, snapshots and versioned spatial hook');
  }finally{await context.close();await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
