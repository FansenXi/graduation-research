'use strict';

// Independent App acceptance, including a real session written by the previous candidate.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:19281/';
const old=process.env.MAILUO_OLD_URL||'http://127.0.0.1:19282/';
const out=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE||'../../../mailuo/docs/acceptance/independent-canvas-3d406a9');
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const results=[];
const explicit={format:'mailuo-workspace',formatVersion:'0.5.1',id:'qa:explicit-empty',
  schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],sources:[{id:'qa:source',title:'既有来源'}],
  views:[{id:'qa:explicit-view',label:'原有空视图',positions:{},vendor:{keep:['opaque',null]}}]};

async function main(){
  fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'explicit-empty.json'),JSON.stringify(explicit,null,2));
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  async function archive(page){
    const download=page.waitForEvent('download');await button(page,'导出 ZIP').click();
    const files=decodeZip(fs.readFileSync(await(await download).path()));
    if(files['workspace.json']){const raw=JSON.parse(files['workspace.json']);
      for(const key of ['records','relations','sources','schema','views'])files[key+'.json']=JSON.stringify(raw[key]);}
    return Object.fromEntries(['records','relations','sources','schema','views'].map(k=>[k,JSON.parse(files[k+'.json'])]));
  }
  async function setup(renderer){
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
    const page=await context.newPage();page.setDefaultTimeout(7000);
    await page.goto(new URL(`?renderer=${renderer}`,base).href);return {context,page};
  }
  async function create(page,renderer,name){
    const toolbar=page.getByRole('navigation',{name:'工作模式'});await button(toolbar,'画布建点').click();
    await page.getByText('点击图层空白处建点 · Esc 退出').waitFor();
    const c=page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();await c.waitFor();
    const b=await c.boundingBox(),p={x:b.x+b.width*.60,y:b.y+b.height*.43};
    const hit=await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.tagName,p);assert.equal(hit,'CANVAS');
    await page.mouse.click(p.x,p.y);const textbox=page.getByRole('textbox',{name:'节点名称'});await textbox.fill(name);await textbox.press('Enter');
    await textbox.waitFor({state:'hidden'});await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
    return p;
  }
  async function run(name,renderer,fn){
    if(process.env.MAILUO_CASE&&process.env.MAILUO_CASE!==name)return;
    const {context,page}=await setup(renderer),r={case:name,renderer};
    try{r.details=await fn(page);r.status='PASS';}catch(e){r.status='FAIL';r.error=String(e.stack||e);}
    await page.screenshot({path:path.join(out,`${name}-${renderer}-${r.status}.png`)}).catch(()=>{});
    await context.close();results.push(r);fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({browser:browser.version(),base,old,results},null,2));
    console.log(`${r.status} ${name} ${renderer}`,r.status==='FAIL'?r.error.split('\n')[0]:JSON.stringify(r.details));
  }
  for(const renderer of ['2d','3d'])for(const kind of ['implicit','explicit']){
    await run(kind,renderer,async page=>{
      if(kind==='implicit'){
        await button(page,'新建工作区').click();await page.getByRole('heading',{name:'空工作区'}).waitFor();
      }else{
        await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'explicit-empty.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(explicit))});
        await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
      }
      const before=await archive(page);
      assert.deepEqual(before.views,kind==='implicit'?[]:explicit.views);
      assert.deepEqual(before.sources,kind==='implicit'?[]:explicit.sources);
      assert.deepEqual(before.records,[]);assert.deepEqual(before.relations,[]);assert.deepEqual(before.schema,{recordTypes:[],relationTypes:[]});
      const point=await create(page,renderer,`${kind} 首点`),created=await archive(page);
      assert.equal(created.records.length,1);const record=created.records[0],config=created.views[0].authoredDisplay;
      const display=config.nodeDisplays.find(n=>n.entityId===record.id);assert.ok(display);assert.equal(config.layers[0].name,'图层0');
      assert.equal(created.schema.recordTypes.find(t=>t.id===record.typeId).label,'默认空类型');
      const toolbar=page.getByRole('navigation',{name:'工作模式'});
      await button(toolbar,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();const undone=await archive(page);
      await page.reload();await page.getByRole('heading',{name:'空工作区'}).waitFor();const reopened=await archive(page);
      await button(toolbar,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();const redone=await archive(page);
      fs.writeFileSync(path.join(out,`${kind}-${renderer}-snapshots.json`),JSON.stringify({before,created,undone,reopened,redone},null,2));
      assert.deepEqual(undone,before,'undo restores records, relations, sources, schema and views');
      assert.deepEqual(reopened,before,'reloading an undone workspace preserves its original export');
      assert.deepEqual(redone,created,'redo after reload restores the entire created export');
      return {point,recordId:record.id,displayId:display.id,layerId:display.layerId,beforeViews:before.views,undoAfterReloadExact:true,redoAfterReloadExact:true};
    });
  }
  // Old product really writes this isolated IndexedDB session; copy it to the new origin without changing its fields.
  await run('legacy-session','2d',async page=>{
    const context=page.context(),previous=await context.newPage();await previous.goto(new URL('?renderer=2d',old).href);
    await button(previous,'新建工作区').click();await previous.getByRole('heading',{name:'空工作区'}).waitFor();
    const before=await archive(previous);assert.deepEqual(before.views,[]);
    await create(previous,'2d','旧会话首点');const created=await archive(previous),oldUrl=previous.url();
    const entries=await previous.evaluate(async()=>{
      const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('mailuo-v05-workspace',1);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
      const read=method=>new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readonly'),q=tx.objectStore('workspaces')[method]();q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
      const keys=await read('getAllKeys'),values=await read('getAll');db.close();return keys.map((key,i)=>({key,value:values[i]}));
    });
    const session=entries.find(item=>item.value?.coordinatedLayerHistory?.length&&item.value?.session?.current?.records?.length);
    assert.ok(session,`old persisted session not found among ${entries.map(e=>String(e.key))}`);
    const history=session.value.coordinatedLayerHistory.at(-1);
    assert.equal(Object.hasOwn(history,'beforeImplicitView'),false);assert.equal(Object.hasOwn(history,'afterImplicitView'),false);
    fs.writeFileSync(path.join(out,'legacy-session-data.json'),JSON.stringify(session,null,2));
    await page.evaluate(async entry=>{
      const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('mailuo-v05-workspace',1);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
      await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').put(entry.value,entry.key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
    },session);
    const next=new URL(oldUrl);const origin=new URL(base);next.protocol=origin.protocol;next.host=origin.host;
    await page.goto(next.href);await page.getByRole('group',{name:'当前视图图层'}).waitFor();const restored=await archive(page);
    assert.deepEqual(restored,created,'new candidate restores actual old session');
    const toolbar=page.getByRole('navigation',{name:'工作模式'});await button(toolbar,'撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();const undone=await archive(page);
    await page.reload();await page.getByRole('heading',{name:'空工作区'}).waitFor();const reopened=await archive(page);
    await button(toolbar,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();const redone=await archive(page);
    fs.writeFileSync(path.join(out,'legacy-session-snapshots.json'),JSON.stringify({before,created,restored,undone,reopened,redone},null,2));
    assert.deepEqual({...undone,views:before.views},before,'legacy undo differs only by the retained default view');
    assert.deepEqual(undone.views,[{id:'default',positions:{}}]);assert.deepEqual(reopened,undone);assert.deepEqual(redone,created);
    await previous.close();
    return {oldUrl,storageKey:session.key,historyMetadata:'absent',beforeViews:before.views,undoViews:undone.views,
      afterReloadViews:reopened.views,redoRestored:true};
  });
  await browser.close();if(results.some(r=>r.status==='FAIL'))process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
