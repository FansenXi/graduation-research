// From the home screen: rename one semantic without changing a shared type or displays.
// Run after npm run build:project. Set MAILUO_EDGE for Chromium.
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {chromium} from 'playwright-core';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {decodeProject,encodeProject} from '../../dist/project-files/src/index.js';
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const workspace=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
workspace.formatVersion='0.5.3';workspace.exchange={format:'mailuo-exchange',version:1};
workspace.views=workspace.views.slice(0,1);
workspace.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'书信证据'}]}];
const locator={sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'书信'};
workspace.citations=[{id:'citation:first',target:{kind:'relation',id:'relation:letter',semanticId:'semantic:first'},locator,originalLocator:structuredClone(locator),history:[],status:'verified'}];
const base=workspace.schema.relationTypes[0];
base.roles={sender:{min:1,max:1,label:'发信人'},recipient:{min:1,max:1,label:'收信人'}};
base.fields[0].label='简述';base.fields[1].label='来源';
workspace.schema.relationTypes.push({...structuredClone(base),id:'fixture.other',label:'其他语义'});
const first=workspace.relations[0];delete first.roles.author;first.fields.alias='';
first.mailuoSemantics={format:'mailuo-relation-semantics',version:1,sourceRelationIds:[first.id],fusionSeed:0,items:[{id:'semantic:first',relationTypeId:base.id,schemaVersion:1,roles:structuredClone(first.roles),fields:structuredClone(first.fields),sourceIds:['source:letter'],extension:{note:'保留语义扩展'}}]};
first.extension={note:'保留关系扩展'};
workspace.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
const other=structuredClone(first);other.id='relation:other';other.roles.recipient=['person:c'];
other.mailuoSemantics.sourceRelationIds=['relation:other'];other.mailuoSemantics.items[0].id='semantic:other';other.mailuoSemantics.items[0].roles.recipient=['person:c'];workspace.relations.push(other);
for(const display of workspace.views[0].authoredDisplay.relationDisplays){
  display.branches=display.branches.filter(branch=>branch.role!=='author');
  for(const branch of display.branches)branch.semanticId='semantic:first';
}
const raw=Buffer.from(JSON.stringify(workspace));
const manifest={format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'语义名称测试',resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:createHash('sha256').update(raw).digest('hex')}]};
const input=Buffer.from(await encodeProject({manifest,resources:new Map([['workspace.json',raw]])}));
const root=await mkdtemp(join(tmpdir(),'semantic-rename-'));
const server=await createProjectServer({root,site:fileURLToPath(new URL('../../apps/web-react/dist/',import.meta.url)),token:randomUUID()});
let browser,page,baseline;
async function open(bytes){
  await page.goto('http://127.0.0.1:'+server.address().port);
  const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
  await (await chooser).setFiles({name:'测试.mlproj',mimeType:'application/zip',buffer:bytes});
  await button(page,'下载副本').waitFor();
}
async function inspect(){
  await page.getByRole('tab',{name:'搜索'}).click();await button(page,'查找可见关系').click();
  const list=page.getByRole('list',{name:'可见关系与分支'});await list.getByRole('button').first().click();
  const panel=page.getByRole('region',{name:'关系详情'});await panel.waitFor();
  await button(page,'关闭可见关系查找').click();return panel;
}
async function download(){const event=page.waitForEvent('download');await button(page,'下载副本').click();const bytes=await readFile(await (await event).path());if(await button(page,'关闭项目文件').isVisible())await button(page,'关闭项目文件').click();return bytes;}
async function snapshot(){return (await decodeProject(await download())).workspace;}
function verify(w,label,checkDisplays=true){
  const relation=w.relations.find(r=>r.id==='relation:letter');const other=w.relations.find(r=>r.id==='relation:other');
  assert.deepEqual(other,baseline.relations.find(r=>r.id==='relation:other'));
  assert.deepEqual(w.citations,baseline.citations);assert.deepEqual(w.sourceVersions,baseline.sourceVersions);
  const oldRelation=baseline.relations.find(r=>r.id==='relation:letter');
  assert.equal(relation.id,oldRelation.id);assert.deepEqual(relation.roles,oldRelation.roles);assert.deepEqual(relation.fields,oldRelation.fields);
  const withoutClassification=({typeId,schemaVersion,revision,mailuoSemantics,...rest})=>rest;
  assert.deepEqual(withoutClassification(relation),withoutClassification(oldRelation));
  if(checkDisplays)assert.deepEqual(w.views[0].authoredDisplay,baseline.views[0].authoredDisplay);
  const item=relation.mailuoSemantics.items.find(i=>i.id==='semantic:first');
  const type=w.schema.relationTypes.find(t=>t.id===item.relationTypeId);assert.equal(type.label,label);
  const original=baseline.relations.find(r=>r.id==='relation:letter').mailuoSemantics.items[0];
  assert.deepEqual({...item,relationTypeId:original.relationTypeId,schemaVersion:original.schemaVersion},original);
  assert.equal(w.schema.relationTypes.find(t=>t.id===base.id).label,'通信');
  assert.equal(w.schema.relationTypes.filter(t=>t.label==='共同整理').length,label==='共同整理'?1:0);
}
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  page=await context.newPage();page.setDefaultTimeout(12000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await open(input);baseline=await snapshot();let panel=await inspect();
  await panel.getByRole('button',{name:'改名：通信'}).click();
  let edit=page.getByRole('dialog',{name:'改名'});const name=edit.getByLabel('语义名称');assert.equal(await name.inputValue(),'通信');assert.equal(await name.evaluate(el=>document.activeElement===el),true);
  await name.fill('共同整理');await button(edit,'取消').click();await button(edit,'继续编辑').click();assert.equal(await name.inputValue(),'共同整理');
  await button(edit,'保存更改').dblclick();await edit.waitFor({state:'hidden'});await panel.getByText('共同整理',{exact:true}).waitFor();
  await page.locator('[data-relation-caption]').filter({hasText:'共同整理'}).first().waitFor();
  verify(await snapshot(),'共同整理');
  await button(page,'撤销').click();await page.locator('.toast',{hasText:'已撤销'}).waitFor();verify(await snapshot(),'通信');
  await button(page,'重做').click();await page.locator('.toast',{hasText:'已重做'}).waitFor();const renamedBytes=await download();verify((await decodeProject(renamedBytes)).workspace,'共同整理');
  await open(renamedBytes);panel=await inspect();await panel.getByText('共同整理',{exact:true}).waitFor();
  await button(panel,'再加一种关系').click();const add=page.getByRole('dialog',{name:'再加一种关系'});await add.getByLabel('语义类型').selectOption('fixture.other');await add.getByLabel('角色分配').selectOption('0');await button(add,'保存语义').click();await add.waitFor({state:'hidden'});
  const multiBefore=await snapshot();
  const second=panel.getByRole('button',{name:'改名：其他语义'});assert.equal(await second.isVisible(),true);await second.click();edit=page.getByRole('dialog',{name:'改名'});await edit.getByLabel('语义名称').fill('通信');await button(edit,'保存更改').click();await edit.waitFor({state:'hidden'});
  const w=await snapshot();verify(w,'共同整理',false);const secondBefore=multiBefore.relations.find(r=>r.id==='relation:letter').mailuoSemantics.items[1];
  const secondAfter=w.relations.find(r=>r.id==='relation:letter').mailuoSemantics.items[1];
  assert.equal(secondAfter.relationTypeId,base.id);assert.deepEqual({...secondAfter,relationTypeId:secondBefore.relationTypeId,schemaVersion:secondBefore.schemaVersion},secondBefore);
  assert.deepEqual(w.views[0].authoredDisplay,multiBefore.views[0].authoredDisplay);
  assert.deepEqual(errors,[]);console.log('PASS semantic rename: home entry, shared type isolation, two displays, cancel, undo, redo, reopen, multi-semantic reuse');
}catch(e){if(page)console.error(await page.locator('body').innerText());throw e;}finally{await browser?.close();if(server.listening)await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
