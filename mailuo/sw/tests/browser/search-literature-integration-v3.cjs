'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const dir=process.env.MAILUO_BROWSER_EVIDENCE,base=process.env.MAILUO_BASE_URL;
if(!dir||!base)throw Error('evidence and server required');fs.mkdirSync(dir,{recursive:true});
const sha=value=>crypto.createHash('sha256').update(value).digest('hex'),button=(p,name)=>p.getByRole('button',{name,exact:true});
const raw=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
raw.id='integration:search-literature';raw.formatVersion='0.5.3';raw.exchange={format:'mailuo-exchange',version:1};
raw.schema.recordTypes[0].fields[0].label='名称';raw.schema.recordTypes[0].fields.push({id:'refs',label:'文献列表',dataType:'source-reference-list'});
raw.records[0].fields.refs=['source:letter'];raw.records[1].fields.refs=['source:other'];
raw.sources[0].title='共同文献';raw.sources.push({id:'source:other',title:'共同文献'},{id:'source:backup',title:'备用文献'});
raw.sourceVersions=[{sourceId:'source:letter',versionId:'version:one',pages:[{pageId:'page:one',text:'甲乙来信'}]}];
raw.citations=[{id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'version:one',pageId:'page:one',range:{start:0,end:4},excerpt:'甲乙来信'},status:'verified'}];
raw.views[0].authoredDisplay.layers[1].visible=false;
raw.views[1]={id:'view:other',label:'另一视图',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,layers:[{id:'other:layer',name:'另一层',visible:true}],nodeDisplays:[{id:'other:a',entityId:'person:a',layerId:'other:layer',position:{x:0,y:0}},{id:'other:b',entityId:'person:b',layerId:'other:layer',position:{x:160,y:0}}],relationDisplays:[]}};
const attachment=Buffer.from('合成附件内容\n');
async function state(p){return p.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace'),h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),pair=await h.readWorkspaceHistoryCache(key);return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(pair.workspace)),history:pair.history?JSON.parse(pair.history.serialized).state:null};});}
async function until(p,fn){for(let i=0;i<250;i++){const s=await state(p);if(fn(s))return s;await p.waitForTimeout(100);}throw Error('workspace did not reach expected state');}
async function capture(p,name){const s=await state(p);fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(s,null,2));await p.screenshot({path:path.join(dir,name+'.png')});return s;}
async function ready(p){await p.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await p.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot()?.animating);}
async function open(p,bytes){await p.goto(base);const chooser=p.waitForEvent('filechooser');await button(p,'打开项目').click();await(await chooser).setFiles({name:'input.mlproj',mimeType:'application/zip',buffer:bytes});await ready(p);}
const record=(s,id)=>s.workspace.records.find(r=>r.id===id),historyEntry=e=>{const result=structuredClone(e);delete result.displacedFuture;return result;};
async function draftFlow(browser,bytes){
 const c=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});await c.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const p=await c.newPage();p.setDefaultTimeout(20000);
 try{
  await open(p,bytes);const before=await capture(p,'draft-before');const search=p.getByLabel('搜索知识对象');await search.fill('共同文献');const results=p.getByRole('region',{name:'搜索结果'}),boxes=results.getByRole('checkbox');await boxes.nth(0).check();await boxes.nth(2).check();
  await button(p.getByRole('region',{name:'选中节点操作'}),'移动选中节点').click();const x=p.getByRole('region',{name:'批量移动节点'}).getByLabel('水平位移');await x.fill('-');await p.getByText(/位移尚未生效/).waitFor();assert.deepEqual(await state(p),before);
  await results.getByRole('button').filter({hasText:'通信'}).first().click();await button(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();const lit=p.getByRole('region',{name:'文献列表的依据文献'});await button(lit,'关联文献').click();const title=lit.getByLabel('为文献列表新建文献标题');await title.fill('未提交书名');
  const view=p.getByLabel('当前视图',{exact:true});await view.selectOption('view:other');const dialog=p.getByRole('dialog',{name:'未应用的编辑'});await dialog.waitFor();await button(dialog,'继续编辑').click();assert.equal(await title.inputValue(),'未提交书名');assert.equal(await view.inputValue(),'view:layers');assert.deepEqual(await state(p),before);
  await view.selectOption('view:other');await button(dialog,'放弃并切换').click();await p.waitForFunction(()=>document.querySelector('[aria-label="当前视图"]')?.value==='view:other');await ready(p);assert.deepEqual(await state(p),before);
  await view.selectOption('view:layers');await ready(p);await boxes.nth(0).check();await boxes.nth(2).check();assert.equal(await x.inputValue(),'-');assert.equal(await x.getAttribute('aria-invalid'),'true');assert.deepEqual(await state(p),before);await capture(p,'draft-restored');console.log('PASS literature draft decision preserves unrelated invalid position draft and history');
 }catch(e){await p.screenshot({path:path.join(dir,'draft-failure.png')}).catch(()=>{});fs.writeFileSync(path.join(dir,'draft-failure.txt'),await p.locator('body').innerText().catch(()=>''));throw e;}finally{await c.close();}
}
(async()=>{
 const codec=await import('../../dist/project-files/src/index.js'),json=Buffer.from(JSON.stringify(raw));
 const manifest={format:'mailuo-project',formatVersion:1,projectId:raw.id,name:'搜索文献集成',resources:[{kind:'workspace',path:'workspace.json',size:json.length,sha256:sha(json)},{kind:'attachment',path:'attachments/proof.txt',size:attachment.length,sha256:sha(attachment)}]};
 const bytes=Buffer.from(await codec.encodeProject({manifest,resources:new Map([['workspace.json',json],['attachments/proof.txt',attachment]])}));
 fs.writeFileSync(path.join(dir,'input.mlproj'),bytes);fs.writeFileSync(path.join(dir,'input.json'),json);console.log('INPUT',sha(bytes),'WORKSPACE',sha(json),'ATTACHMENT',sha(attachment));
 const browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});console.log('EDGE',browser.version());
 const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
 await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const p=await context.newPage();p.setDefaultTimeout(20000);
 try{
  await open(p,bytes);const search=p.getByLabel('搜索知识对象');
  await search.fill('乙');await p.getByRole('region',{name:'搜索结果'}).getByRole('button').filter({hasText:'通信'}).first().click();await button(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
  await p.locator('#field-name').fill('乙一');await p.locator('#field-name').blur();await until(p,s=>record(s,'person:b').fields.name==='乙一');
  await p.locator('#field-name').fill('乙二');await p.locator('#field-name').blur();await until(p,s=>record(s,'person:b').fields.name==='乙二');await button(p,'撤销').click();
  await until(p,s=>record(s,'person:b').fields.name==='乙一');await button(p,'关闭编辑面板').click();const states=[await capture(p,'00-initial')];assert.equal(states[0].history.past.length,1);assert.equal(states[0].history.future.length,1);
  await search.fill('共同文献');const matches=p.getByRole('region',{name:'搜索结果',exact:true});await matches.getByRole('checkbox').nth(0).check();await matches.getByRole('checkbox').nth(2).check();assert.deepEqual(await state(p),states[0]);
  const batch=p.getByRole('region',{name:'批量字段编辑'});await batch.getByLabel(/人物 · 文献列表/).check();await batch.getByLabel('添加文献列表').selectOption('source:backup');
  states.push(await until(p,s=>['person:a','person:b'].every(id=>record(s,id).fields.refs.includes('source:backup'))));
  assert.deepEqual(record(states[1],'person:a').fields.refs,['source:letter','source:backup']);assert.deepEqual(record(states[1],'person:b').fields.refs,['source:other','source:backup']);
  await capture(p,'01-list-add');assert.equal(states[1].history.future.length,0);await button(p,'撤销').click();const undone=await until(p,s=>JSON.stringify(s.workspace)===JSON.stringify(states[0].workspace));assert.equal(undone.history.future.length,1);await button(p,'重做').click();await until(p,s=>JSON.stringify(s.workspace)===JSON.stringify(states[1].workspace));
  await matches.getByRole('button').filter({hasText:'通信'}).first().click();await button(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
  const literature=p.getByRole('region',{name:'文献列表的依据文献'});await button(literature,'关联文献').click();await literature.getByLabel('为文献列表选择已有文献').selectOption('source:other');
  states.push(await until(p,s=>record(s,'person:a').mailuoFieldSources?.fields.some(x=>x.fieldId==='refs'&&x.sourceIds.includes('source:other'))));
  assert.deepEqual(record(states[2],'person:a').fields.refs,record(states[1],'person:a').fields.refs);await capture(p,'02-literature');
  await literature.getByLabel('为文献列表新建文献标题').fill('仅书名的新文献');await button(literature,'新建并关联').click();
  states.push(await until(p,s=>s.workspace.sources.some(x=>x.title==='仅书名的新文献')));const created=states[3].workspace.sources.find(x=>x.title==='仅书名的新文献').id;
  assert.deepEqual(record(states[3],'person:a').mailuoFieldSources.fields.find(x=>x.fieldId==='refs').sourceIds,['source:other',created]);await capture(p,'03-new-literature');
  await p.locator('#field-name').fill('甲改名');await p.locator('#field-name').blur();states.push(await until(p,s=>record(s,'person:a').fields.name==='甲改名'));await capture(p,'04-rename');
  await button(p,'关闭编辑面板').click();await search.fill('共同文献');const boxes=matches.getByRole('checkbox');await boxes.nth(0).check();await boxes.nth(2).check();
  await batch.getByLabel(/人物 · 文献列表/).check();await batch.getByLabel('添加文献列表').selectOption('source:backup');
  await p.waitForTimeout(500);assert.deepEqual((await state(p)).history,states[4].history);
  await batch.getByRole('button',{name:/从选中对象移除备用文献/}).click();states.push(await until(p,s=>['person:a','person:b'].every(id=>!record(s,id).fields.refs.includes('source:backup'))));
  assert.deepEqual(record(states[5],'person:a').mailuoFieldSources,record(states[4],'person:a').mailuoFieldSources);await capture(p,'05-list-remove');
  await button(p.getByRole('region',{name:'选中节点操作'}),'移动选中节点').click();const move=p.getByRole('region',{name:'批量移动节点'}),x=move.getByLabel('水平位移'),y=move.getByLabel('垂直位移');
  await x.fill('2');await x.fill('25');await x.press('Enter');await x.blur();const position=(s,id)=>s.workspace.views[0].authoredDisplay.nodeDisplays.find(n=>n.id===id).position;
  states.push(await until(p,s=>position(s,'node:a:letters').x===position(states[5],'node:a:letters').x+25));await capture(p,'06-x');
  await y.fill('8');await y.press('Enter');await y.blur();states.push(await until(p,s=>position(s,'node:a:letters').y===position(states[6],'node:a:letters').y+8));await capture(p,'07-y');
  for(const s of states){assert.deepEqual(s.workspace.relations,states[0].workspace.relations);assert.deepEqual(s.workspace.citations,states[0].workspace.citations);assert.deepEqual(s.workspace.sourceVersions,states[0].workspace.sourceVersions);}
  const final=states.at(-1),basePast=states[0].history.past.length;assert.equal(final.history.past.length,basePast+states.length-1);const expected=final.history.past.map(historyEntry);
  for(let i=states.length-2;i>=0;i--){await button(p,'撤销').click();const s=await until(p,v=>JSON.stringify(v.workspace)===JSON.stringify(states[i].workspace)),count=basePast+i;assert.deepEqual(s.history.past.map(historyEntry),expected.slice(0,count));assert.deepEqual(s.history.future.map(historyEntry),expected.slice(count).reverse());await capture(p,`undo-${i}`);}
  for(let i=1;i<states.length;i++){await button(p,'重做').click();const s=await until(p,v=>JSON.stringify(v.workspace)===JSON.stringify(states[i].workspace)),count=basePast+i;assert.deepEqual(s.history.past.map(historyEntry),expected.slice(0,count));assert.deepEqual(s.history.future.map(historyEntry),expected.slice(count).reverse());await capture(p,`redo-${i}`);}
  await button(p,'项目文件').click();const download=p.waitForEvent('download');await button(p,'下载项目副本').click();const saved=await fs.promises.readFile(await(await download).path());fs.writeFileSync(path.join(dir,'output.mlproj'),saved);const decoded=await codec.decodeProject(saved);assert.deepEqual(Buffer.from(decoded.resources.get('attachments/proof.txt')),attachment);
  const fresh=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});await fresh.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const reopened=await fresh.newPage();reopened.setDefaultTimeout(20000);await open(reopened,saved);assert.deepEqual((await state(reopened)).workspace,final.workspace);await capture(reopened,'reopened');await fresh.close();console.log('PASS combined fields, literature, rename, position, complete history and attachment reopen',sha(saved));await draftFlow(browser,bytes);
 }catch(e){console.error('FAIL',e.stack);await p.screenshot({path:path.join(dir,'failure.png')}).catch(()=>{});fs.writeFileSync(path.join(dir,'failure.txt'),await p.locator('body').innerText().catch(()=>''));process.exitCode=1;}finally{await context.close();await browser.close();}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
