'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const dir=process.env.MAILUO_BROWSER_EVIDENCE,base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
if(!dir)throw Error('MAILUO_BROWSER_EVIDENCE required');fs.mkdirSync(dir,{recursive:true});
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
fixture.formatVersion='0.5.2';fixture.exchange={format:'mailuo-exchange',version:1};
fixture.schema.recordTypes[0].fields.push({id:'marker',label:'身份标记',dataType:'string'});
for(let i=1;i<=16;i++){
  const n=String(i).padStart(2,'0'),id=`search:duplicate:${n}`;
  fixture.records.push({id,typeId:'fixture.person',schemaVersion:1,fields:{name:'同名对象',marker:`身份${n}`}});
  fixture.views[0].authoredDisplay.nodeDisplays.push({id:`display:duplicate:${n}`,entityId:id,layerId:'layer:letters',position:{x:i*25,y:i*20}});
}
for(let i=1;i<=25;i++)fixture.records.push({id:`search:other:${i}`,typeId:'fixture.person',schemaVersion:1,fields:{name:`其他对象${i}`}});
const button=(root,name)=>root.getByRole('button',{name,exact:true});
async function state(page){return page.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace'),h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache(key);return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace)),history:x.history?JSON.parse(x.history.serialized).state:null};});}
async function capture(page,name){const x=await state(page);fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(x,null,2));await page.screenshot({path:path.join(dir,name+'.png')});return x;}
async function main(){
  const codec=await import('../../dist/project-files/src/index.js'),input=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(fixture)),{name:'搜索结果专项',sourceName:'fixture.json'}));
  fs.writeFileSync(path.join(dir,'input.mlproj'),input);console.log('INPUT SHA256',crypto.createHash('sha256').update(input).digest('hex'));
  const browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  const p=await context.newPage();p.setDefaultTimeout(15000);
  try{
    await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();await button(p,'项目文件').click();
    const chooser=p.waitForEvent('filechooser');await button(p,'打开项目').click();const dialog=p.getByRole('dialog',{name:'未保存的修改'});if(await dialog.isVisible())await button(dialog,'切换并打开').click();
    await(await chooser).setFiles({name:'input.mlproj',mimeType:'application/zip',buffer:input});await p.getByText('搜索结果专项',{exact:true}).waitFor();await button(p,'项目文件').click();
    await p.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await p.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot()?.animating);
    const before=await capture(p,'before'),q=p.getByLabel('搜索知识对象');await q.fill('同名对象');
    const items=p.locator('.search-results button');await items.first().waitFor();console.log('duplicate count',await items.count());
    fs.writeFileSync(path.join(dir,'results.txt'),(await items.allTextContents()).join('\n'));await p.screenshot({path:path.join(dir,'results.png')});
    if(process.env.SEARCH_BASELINE){assert.equal(await items.count(),12);console.log('BASELINE truncated at 12');return;}
    assert.equal(await items.count(),16);await q.press('Enter');assert.equal(await p.getByRole('region',{name:'选中节点操作'}).count(),0);
    const target=items.filter({hasText:'身份16'});await target.scrollIntoViewIfNeeded();await target.click();
    await p.getByRole('region',{name:'选中节点操作'}).waitFor();await button(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
    assert.equal(await p.locator('#field-marker').inputValue(),'身份16');await button(p,'关闭编辑面板').click();
    await q.fill('乙');await q.press('Enter');await p.getByRole('region',{name:'选中节点操作'}).getByText('乙',{exact:true}).waitFor();
    await q.fill('没有匹配结果');assert.equal(await p.locator('.search-results button').count(),0);
    await q.fill('同名对象');await q.fill('甲');await q.press('Enter');await p.getByRole('region',{name:'选中节点操作'}).getByText('甲',{exact:true}).waitFor();
    await q.fill('其他对象');assert.equal(await p.locator('.search-results button').count(),25);
    const unavailable=p.locator('.search-results button').filter({hasText:'其他对象25'});await unavailable.scrollIntoViewIfNeeded();assert.equal(await unavailable.isDisabled(),true);
    await q.fill('乙');await q.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));await q.press('Enter');
    await p.getByRole('region',{name:'选中节点操作'}).getByText('甲',{exact:true}).waitFor();
    await q.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'乙'})));await q.press('Enter');
    await p.getByRole('region',{name:'选中节点操作'}).getByText('乙',{exact:true}).waitFor();
    const after=await capture(p,'after');assert.deepEqual(after,before);console.log('PASS search identities, Enter, changed query and state/history');
    await q.fill('甲');await q.press('Enter');await p.getByRole('region',{name:'选中节点操作'}).getByText('甲',{exact:true}).waitFor();
    await button(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
    await p.evaluate(async()=>{const {openLocalWorkspaceDb}=await import('/src/workspace.ts');const db=await openLocalWorkspaceDb(),tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces');window.__searchHold=true;window.__searchRelease=()=>{window.__searchHold=false;};function keep(){if(!window.__searchHold)return;const req=store.get('__search_test_lock__');req.onsuccess=keep;}keep();tx.oncomplete=()=>db.close();});
    await p.locator('#field-name').fill('甲等待');await q.fill('乙');await q.press('Enter');await q.fill('没有匹配结果');await p.evaluate(()=>window.__searchRelease());
    await p.waitForFunction(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace'),h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache(key),raw=await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace));return raw.records.find(r=>r.id==='person:a').fields.name==='甲等待';});
    await p.waitForTimeout(800);assert.equal(await p.locator('#field-name').inputValue(),'甲等待');assert.equal(await q.inputValue(),'没有匹配结果');await capture(p,'query-during-publish');console.log('PASS changed query cancels waiting selection');
    const readonlyId=crypto.randomUUID();await p.evaluate(async id=>{
      const key='workspace:'+new URL(location.href).searchParams.get('workspace'),history=await import('/src/workspace-history-cache.ts'),adapter=await import('/src/project-file-adapter.ts'),work=await import('/src/workspace.ts');
      const saved=await history.readWorkspaceHistoryCache(key),raw=await work.materializeWorkspace(work.workspaceFromLocalSession(saved.workspace));
      await adapter.prepareProjectOpenCache({currentWorkspace:null,currentWorkspaceRevision:0,nextWorkspace:saved.workspace,details:{sessionId:crypto.randomUUID(),projectId:raw.id,name:'只读搜索',readOnly:true,canSave:false,originalSha256:'0'.repeat(64),workspaceCacheKey:'workspace:'+id}});
    },readonlyId);
    await p.goto(new URL('?workspace='+readonlyId,base).href);await p.locator('.spatial-canvas-host canvas').first().waitFor();
    await p.getByText(/只读/).first().waitFor();const readonlyBefore=await capture(p,'readonly-before');
    await p.getByLabel('搜索知识对象').fill('同名对象');const readonlyResults=p.locator('.search-results button');assert.equal(await readonlyResults.count(),16);
    await readonlyResults.filter({hasText:'身份16'}).click();await p.getByRole('region',{name:'选中节点操作'}).waitFor();
    const readonlyAfter=await capture(p,'readonly-after');assert.deepEqual(readonlyAfter,readonlyBefore);console.log('PASS read-only search and unchanged state/history');
  }catch(e){await p.screenshot({path:path.join(dir,'failure.png')});fs.writeFileSync(path.join(dir,'failure-body.txt'),await p.locator('body').innerText());throw e;}
  finally{await context.close();await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
