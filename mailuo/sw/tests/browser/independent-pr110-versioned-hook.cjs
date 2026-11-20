'use strict';

// Browser-only versioned hook/cache/snapshot contract; this is not the App UI.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const product=path.resolve(process.env.MAILUO_PRODUCT_SW||'../../../_qa_pr110_5fe/mailuo/sw');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:19286/';
const out=path.resolve(process.env.MAILUO_EVIDENCE||'../../../mailuo/docs/acceptance/independent-pr110-5fe499a/browser');
const input=path.resolve(process.env.MAILUO_PENDING_FIXTURE||'../../../mailuo/docs/acceptance/independent-pr110-5fe499a/run-2/pending-before.json');
const pending=JSON.parse(fs.readFileSync(input,'utf8'));

async function main(){
  fs.mkdirSync(out,{recursive:true});
  const browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext(),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(String(e)));
  const workspaceId='qa-v3-'+randomUUID(),harness='/@fs/'+path.join(product,'tests/browser/authored-v3-harness.tsx').replaceAll('\\','/');
  const target=new URL('/__qa-pr110-hook__.html?workspace='+workspaceId,base).href;
  try{
    await page.route('**/__qa-pr110-hook__.html*',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>V3 hook acceptance</title>'}));
    await page.goto(target);page.setDefaultTimeout(10000);
    const modules=async()=>page.evaluate(async harness=>{
      window.work=await import('/src/workspace.ts');window.snap=await import('/src/local-snapshots.ts');
      window.cite=await import('/src/citation-workspace.ts');window.harness=await import(harness);
    },harness);
    await modules();
    const first=await page.evaluate(async raw=>{
      window.ws=await work.parseWorkspace(JSON.stringify(raw));
      ws=work.stageNewWorkspaceLayer(ws,work.planNewWorkspaceLayer(ws,{id:'layer:browser',name:'浏览器新层',visible:true}));
      ws=await cite.stageWorkspaceCitationEdit(ws,{type:'citation.set',value:{id:'citation:browser',target:{kind:'relation',id:'relation:letter'},
        locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'},status:'unverified'}});
      await work.saveLocal(ws,work.localWorkspaceKey,'独立 V3');window.named=await snap.createLocalSnapshot(ws,'独立快照');
      harness.renderProjection(ws,1);
      return {workspace:await work.materializeWorkspace(ws),snapshot:JSON.parse(await snap.exportLocalSnapshot(named.id,'json'))};
    },pending);
    await page.waitForFunction(()=>document.querySelector('#versioned-projection')?.dataset.depths==='[["layer:letters",0,1],["layer:people",-5.5,1],["layer:browser",-11,1]]');
    const firstDepths=JSON.parse(await page.locator('#versioned-projection').getAttribute('data-depths'));
    assert.equal(first.workspace.formatVersion,'0.5.3');assert.deepEqual(first.workspace.records,pending.records);
    assert.deepEqual(first.workspace.relations,pending.relations);assert.deepEqual(first.workspace.sources,pending.sources);
    assert.deepEqual(first.workspace.sourceVersions,pending.sourceVersions);assert.deepEqual(first.workspace.citations.slice(0,pending.citations.length),pending.citations);
    assert.equal(first.workspace.citations.at(-1).id,'citation:browser');assert.equal(first.workspace.citations.at(-1).target.id,'relation:letter');
    assert.equal(first.workspace.views[0].authoredDisplay.layers.find(l=>l.id==='layer:browser').mailuoLayerDepth.depth,-11);
    assert.deepEqual(first.snapshot.relations,pending.relations);assert.deepEqual(first.snapshot.sources,pending.sources);
    assert.deepEqual(first.snapshot.citations,first.workspace.citations);
    await page.reload();await modules();
    const reopened=await page.evaluate(async()=>{window.ws=await work.restoreLocal();harness.renderProjection(ws,2);return await work.materializeWorkspace(ws);});
    await page.waitForFunction(()=>document.querySelector('#versioned-projection')?.dataset.depths==='[["layer:letters",0,1],["layer:people",-5.5,1],["layer:browser",-11,1]]');
    const reopenedDepths=JSON.parse(await page.locator('#versioned-projection').getAttribute('data-depths'));
    assert.deepEqual(reopened,first.workspace);assert.deepEqual(reopenedDepths,firstDepths);assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(out,'observed.json'),JSON.stringify({firstDepths,reopenedDepths,first,reopened},null,2));
    await page.screenshot({path:path.join(out,'versioned-hook.png')});
    console.log(JSON.stringify({status:'PASS',workspaceId,depths:firstDepths,recordCount:reopened.records.length,
      relationId:'relation:letter',completion:reopened.relations.find(r=>r.id==='relation:letter').mailuoRelationCompletion.status,
      citations:reopened.citations.map(c=>c.id),cacheReloadExact:true,snapshotPreserved:true}));
  }catch(error){
    fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({error:String(error.stack||error),errors},null,2));
    await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});throw error;
  }finally{await context.close();await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
