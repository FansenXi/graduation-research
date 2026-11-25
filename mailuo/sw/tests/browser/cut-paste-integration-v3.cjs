'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const dir=process.env.MAILUO_BROWSER_EVIDENCE,base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';if(!dir)throw Error('MAILUO_BROWSER_EVIDENCE is required');fs.mkdirSync(dir,{recursive:true});
const button=(p,name)=>p.getByRole('button',{name,exact:true}),sha=x=>crypto.createHash('sha256').update(x).digest('hex');
async function chooseLettersDisplay(p){const result=p.getByRole('region',{name:'搜索结果'}).getByRole('button').filter({hasText:/通信（/});await result.waitFor();assert.equal(await result.count(),1);await result.click();}
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
fixture.formatVersion='0.5.3';fixture.exchange={format:'mailuo-exchange',version:1};fixture.views.pop();
fixture.schema.relationTypes.push({id:'fixture.binary',version:1,label:'二元关系',roles:{source:{min:1,max:1},target:{min:1,max:1}},fields:[{id:'alias',dataType:'string'}]});
fixture.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
fixture.relations[0].roles.recipient=['person:c'];fixture.relations[0].fields.alias='多角色通信';
fixture.relations.push({id:'relation:binary',typeId:'fixture.binary',schemaVersion:1,roles:{source:['person:a'],target:['person:b']},fields:{alias:'甲乙二元关系'}});
const view=fixture.views[0],config=view.authoredDisplay;config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:240,y:20}},{id:'node:c:people',entityId:'person:c',layerId:'layer:people',position:{x:240,y:120}});
for(const display of config.relationDisplays){const role=display.branches.find(branch=>branch.role==='recipient');role.participantId='person:c';role.nodeDisplayId=display.layerId==='layer:letters'?'node:c:letters':'node:c:people';}
for(const layer of ['letters','people'])config.relationDisplays.push({id:`display:binary:${layer}`,relationId:'relation:binary',layerId:`layer:${layer}`,branches:[{id:'source',role:'source',participantId:'person:a',nodeDisplayId:`node:a:${layer}`},{id:'target',role:'target',participantId:'person:b',nodeDisplayId:`node:b:${layer}`} ]});
config.relationDisplays.push({id:'display:partial',relationId:'relation:letter',layerId:'layer:letters',branches:[{id:'sender',role:'sender',participantId:'person:a',nodeDisplayId:'node:a:letters'}]});
config.transitions=[{id:'route:a',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},{id:'route:b',upperNodeDisplayId:'node:b:letters',lowerNodeDisplayId:'node:b:people'}];
view.authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#112233'}},{nodeDisplayId:'node:b:people',style:{fill:'#445566'}},{nodeDisplayId:'node:a:people',style:{fill:'#778899'}}]},edge:{displays:[{displayId:'display:letter:letters',branches:[{branchId:'sender',style:{color:'#aa0000'}},{branchId:'recipient',style:{color:'#00aa00'}}]},{displayId:'display:letter:people',branches:[{branchId:'sender',style:{color:'#0000aa'}}]},{displayId:'display:binary:people',branches:[{branchId:'target',style:{color:'#aaaa00'}}]},{displayId:'display:partial',style:{color:'#cc22aa'}}]}};
fixture.sourceVersions=[{sourceId:'source:letter',versionId:'version:one',label:'校订版',pages:[{pageId:'page:1',text:'甲乙通信记录'}]}];
fixture.citations=[{id:'citation:binary',target:{kind:'relation',id:'relation:binary'},locator:{sourceId:'source:letter',versionId:'version:one',pageId:'page:1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified'},{id:'citation:multi',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'version:one',pageId:'page:1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified'},{id:'citation:record',target:{kind:'record',id:'person:a'},locator:{sourceId:'source:letter',versionId:'version:one',pageId:'page:1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified'}];
async function prepare(){const codec=await import('../../dist/project-files/src/index.js'),bytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(fixture)),{name:'多选删除专项',sourceName:'fixture.json'}));fs.writeFileSync(path.join(dir,'input.mlproj'),bytes,{flag:'wx'});fs.writeFileSync(path.join(dir,'expected-input.json'),JSON.stringify(fixture,null,2),{flag:'wx'});console.log('INPUT SHA256',sha(bytes));return bytes;}
async function state(p){return p.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace'),h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache(key);return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace)),history:JSON.parse(x.history.serialized).state};});}
async function stateForKey(p,key){return p.evaluate(async key=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache('workspace:'+key);return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace)),history:JSON.parse(x.history.serialized).state};},key);}
async function capture(p,name){const value=await state(p);fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(value,null,2),{flag:'wx'});await p.screenshot({path:path.join(dir,name+'.png')});return value;}
async function waitFor(p,predicate,message){const end=Date.now()+20000;while(Date.now()<end){const v=await state(p);if(predicate(v))return v;await p.waitForTimeout(100);}throw Error(message);}
async function ready(p){await p.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await p.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot()?.animating);}
async function open(p,input){await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();await button(p,'项目文件').click();const chosen=p.waitForEvent('filechooser');await button(p,'打开项目').click();const warn=p.getByRole('dialog',{name:'未保存的修改'});if(await warn.isVisible())await button(warn,'切换并打开').click();await(await chosen).setFiles({name:'input.mlproj',mimeType:'application/zip',buffer:input});await p.getByText('多选删除专项',{exact:true}).waitFor();await button(p,'项目文件').click();await ready(p);}
async function pick(p,id,add=false){const rid=JSON.stringify(['node-display','view:layers',id]);await p.waitForFunction(value=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId===value&&node.screen.inFront&&node.frame?.weight>.99),rid);const pt=await p.evaluate(value=>window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===value).screen,rid),box=await p.locator('.spatial-canvas-host canvas').first().boundingBox();if(add)await p.keyboard.down('Control');await p.mouse.click(box.x+pt.x,box.y+pt.y);if(add)await p.keyboard.up('Control');await p.waitForTimeout(300);}
async function select(p,ids){for(const [index,id] of ids.entries())await pick(p,id,index>0);const group=p.getByRole('region',{name:'选中节点操作'});await group.getByText(`${ids.length} 处显示`,{exact:false}).waitFor();return group;}
async function undoRedo(p,before,after,prefix){await button(p,'撤销').click();await waitFor(p,s=>JSON.stringify(s.workspace)===JSON.stringify(before.workspace),'undo mismatch');await capture(p,prefix+'-undo');await button(p,'重做').click();await waitFor(p,s=>JSON.stringify(s.workspace)===JSON.stringify(after.workspace),'redo mismatch');await capture(p,prefix+'-redo');}
// Fixed sample for moving both letter displays: no layer transition is removed implicitly.
config.transitions=[];
fixture.views.push({...structuredClone(view),id:'view:second',label:'第二视图'});
async function runCase(p,input){
  await open(p,input);
  const before=await capture(p,'before');
  const selection=await select(p,['node:a:letters','node:b:letters']);
  await button(selection,'剪切选中显示').click();
  await p.getByRole('status').filter({hasText:'已标记剪切'}).waitFor();
  assert.deepEqual(await capture(p,'marked'),before);
  await button(p,'粘贴已剪切节点').click();
  const panel=p.getByRole('complementary',{name:'剪切并粘贴节点'});
  await panel.getByLabel('目标图层').selectOption('layer:people');
  for(let i=0;i<4;i++){
    await button(panel,'预览粘贴').click();
    await p.waitForFunction(()=>[...document.querySelectorAll('aside[aria-label="剪切并粘贴节点"] button')].some(b=>b.textContent==='预览粘贴'&&!b.disabled));
    if(await button(panel,'确认粘贴').isEnabled())break;
    assert.equal(await button(panel,'确认粘贴').isDisabled(),true);assert.deepEqual(await state(p),before);
    const choices=panel.locator('select').filter({hasText:'保留两次显示'});
    if(!await choices.count())throw Error('expected an explicit duplicate choice');
    for(let j=0;j<await choices.count();j++)await choices.nth(j).selectOption('keep-both');
  }
  await button(panel,'确认粘贴').waitFor();assert.equal(await button(panel,'确认粘贴').isEnabled(),true);
  assert.deepEqual(await capture(p,'preview'),before);
  await button(panel,'确认粘贴').click();
  const after=await waitFor(p,s=>s.workspace.views[0].authoredDisplay.nodeDisplays.filter(n=>['node:a:letters','node:b:letters'].includes(n.id)&&n.layerId==='layer:people').length===2,'move did not publish');
  assert.deepEqual(after.workspace.records,before.workspace.records);assert.deepEqual(after.workspace.relations,before.workspace.relations);
  assert.deepEqual(after.workspace.sources,before.workspace.sources);assert.deepEqual(after.workspace.sourceVersions,before.workspace.sourceVersions);
  assert.deepEqual(after.workspace.citations,before.workspace.citations);assert.equal(after.history.past.length,before.history.past.length+1);
  const expected=structuredClone(before.workspace);
  for(const node of expected.views[0].authoredDisplay.nodeDisplays)if(['node:a:letters','node:b:letters'].includes(node.id)){node.layerId='layer:people';node.fixed=true;}
  assert.deepEqual(after.workspace,expected);
  const beforeNodes=before.workspace.views[0].authoredDisplay.nodeDisplays,afterNodes=after.workspace.views[0].authoredDisplay.nodeDisplays;
  for(const old of beforeNodes)if(!['node:a:letters','node:b:letters'].includes(old.id))assert.deepEqual(afterNodes.find(n=>n.id===old.id),old);
  await capture(p,'after');await undoRedo(p,before,after,'move');
  await button(p,'项目文件').click();const download=p.waitForEvent('download');await button(p,'下载项目副本').click();
  const output=await download,target=path.join(dir,'cut-copy.mlproj');await output.saveAs(target);const bytes=fs.readFileSync(target);console.log('OUTPUT SHA256',sha(bytes));
  const other=await p.context().browser().newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  try{await other.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const q=await other.newPage();q.setDefaultTimeout(15000);await open(q,bytes);
    assert.deepEqual((await capture(q,'reopened')).workspace,after.workspace);
  }finally{await other.close();}
}
async function cancellationAndKeys(p,input){
  await open(p,input);await pick(p,'node:a:letters');
  const before=await capture(p,'keys-before');
  const canvas=p.locator('.spatial-canvas-host canvas').first();await canvas.dispatchEvent('compositionstart');await p.keyboard.press('Control+x');
  assert.equal(await button(p,'粘贴已剪切节点').count(),0);assert.deepEqual(await state(p),before);await canvas.dispatchEvent('compositionend');
  await p.keyboard.press('Control+x');await p.getByRole('status').filter({hasText:'已标记剪切'}).waitFor();
  assert.deepEqual(await state(p),before);
  await p.keyboard.press('Control+v');const panel=p.getByRole('complementary',{name:'剪切并粘贴节点'});await panel.waitFor();
  await button(panel,'预览粘贴').click();await panel.getByRole('alert').filter({hasText:'位置没有变化'}).waitFor();assert.deepEqual(await state(p),before);
  await panel.getByLabel('水平位移').fill('');assert.equal(await button(panel,'预览粘贴').isDisabled(),true);assert.deepEqual(await state(p),before);
  await panel.getByLabel('水平位移').fill('20');await button(panel,'预览粘贴').click();
  await p.waitForFunction(()=>[...document.querySelectorAll('aside[aria-label="剪切并粘贴节点"] button')].some(b=>b.textContent==='确认粘贴'&&!b.disabled));
  assert.deepEqual(await capture(p,'same-layer-preview'),before);
  await button(panel,'确认粘贴').click();const after=await waitFor(p,s=>s.workspace.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').position.x===30,'same-layer move did not publish');
  assert.equal(after.history.past.length,before.history.past.length+1);await button(p,'撤销').click();
  const undone=await waitFor(p,s=>JSON.stringify(s.workspace)===JSON.stringify(before.workspace)&&s.history.future.length===1,'undo did not retain redo');
  await pick(p,'node:a:letters');await button(p.getByRole('region',{name:'选中节点操作'}),'剪切此显示').click();await button(p,'粘贴已剪切节点').click();
  await button(panel,'预览粘贴').click();await panel.getByRole('alert').filter({hasText:'位置没有变化'}).waitFor();assert.deepEqual(await state(p),undone);
  await button(panel,'取消').click();await button(p,'取消剪切').click();assert.deepEqual(await capture(p,'cancel-redo'),undone);
  await button(p,'重做').click();const redone=await waitFor(p,s=>JSON.stringify(s.workspace)===JSON.stringify(after.workspace),'redo lost after cancellation');
  assert.deepEqual(redone.workspace,after.workspace);
}
async function staleSelection(p,input){
  await open(p,input);await pick(p,'node:a:letters');const before=await state(p);
  await button(p.getByRole('region',{name:'选中节点操作'}),'剪切此显示').click();await button(p,'粘贴已剪切节点').click();
  const panel=p.getByRole('complementary',{name:'剪切并粘贴节点'});await panel.getByLabel('水平位移').fill('15');await button(panel,'预览粘贴').click();
  await p.waitForFunction(()=>[...document.querySelectorAll('aside[aria-label="剪切并粘贴节点"] button')].some(b=>b.textContent==='确认粘贴'&&!b.disabled));
  await pick(p,'node:c:letters');await button(panel,'确认粘贴').click();await panel.getByRole('alert').filter({hasText:'选择已变化'}).waitFor();
  assert.deepEqual(await capture(p,'selection-stale'),before);
}
async function staleTab(p,input){
  await open(p,input);await pick(p,'node:a:letters');await button(p.getByRole('region',{name:'选中节点操作'}),'剪切此显示').click();
  await button(p,'粘贴已剪切节点').click();const panel=p.getByRole('complementary',{name:'剪切并粘贴节点'});
  await panel.getByLabel('水平位移').fill('15');await button(panel,'预览粘贴').click();
  await p.waitForFunction(()=>[...document.querySelectorAll('aside[aria-label="剪切并粘贴节点"] button')].some(b=>b.textContent==='确认粘贴'&&!b.disabled));
  const other=await p.context().newPage();other.setDefaultTimeout(15000);
  try{await other.goto(p.url());await ready(other);await other.getByLabel('搜索知识对象').fill('丙');await chooseLettersDisplay(other);
    await button(other.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();await other.locator('#field-name').fill('丙修订');
    const changed=await waitFor(other,s=>s.workspace.records.find(x=>x.id==='person:c').fields.name==='丙修订','other tab did not update');
    await button(panel,'确认粘贴').click();await panel.getByRole('alert').waitFor();assert.deepEqual(await capture(p,'tab-stale'),changed);
  }finally{await other.close();}
}
async function asyncPreview(p,input){
  await open(p,input);await pick(p,'node:a:letters');const before=await state(p);
  await button(p.getByRole('region',{name:'选中节点操作'}),'剪切此显示').click();await button(p,'粘贴已剪切节点').click();
  const panel=p.getByRole('complementary',{name:'剪切并粘贴节点'});await panel.getByLabel('水平位移').fill('15');
  await p.evaluate(()=>{const subtle=crypto.subtle,original=subtle.digest.bind(subtle);window.__cutHold=true;
    Object.defineProperty(subtle,'digest',{configurable:true,value:async(...args)=>{if(window.__cutHold){window.__cutWaiting=true;await new Promise(resolve=>window.__cutRelease=resolve);}return original(...args);}});});
  await button(panel,'预览粘贴').click();await p.waitForFunction(()=>window.__cutWaiting===true);
  assert.equal(await panel.getByLabel('目标图层').isDisabled(),true);assert.equal(await panel.getByLabel('水平位移').isDisabled(),true);
  assert.equal(await panel.getByRole('button',{name:'关闭粘贴面板'}).isDisabled(),true);
  await pick(p,'node:c:letters');await p.evaluate(()=>{window.__cutHold=false;window.__cutRelease();});
  await panel.getByRole('alert').filter({hasText:'选择已变化'}).waitFor();assert.deepEqual(await capture(p,'async-stale'),before);
}
async function publicationFault(p,input,afterPublish){
  await open(p,input);await pick(p,'node:a:letters');const before=await state(p);
  await button(p.getByRole('region',{name:'选中节点操作'}),'剪切此显示').click();await button(p,'粘贴已剪切节点').click();
  const panel=p.getByRole('complementary',{name:'剪切并粘贴节点'});await panel.getByLabel('水平位移').fill('15');await button(panel,'预览粘贴').click();
  await p.waitForFunction(()=>[...document.querySelectorAll('aside[aria-label="剪切并粘贴节点"] button')].some(b=>b.textContent==='确认粘贴'&&!b.disabled));
  await p.evaluate(after=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');window.__injected=false;
    if(after){const original=Map.prototype.set;Map.prototype.set=function(k,v){if(!window.__injected&&k===key&&v?.session&&v?.viewSession){window.__injected=true;throw Error('injected notification failure');}return original.call(this,k,v);};}
    else{const original=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(v,k){if(!window.__injected&&k===key&&v?.session&&v?.viewSession){window.__injected=true;throw Error('injected publication failure');}return original.call(this,v,k);};}
  },afterPublish);
  await button(panel,'确认粘贴').click();
  if(!afterPublish){await panel.getByRole('alert').filter({hasText:'粘贴未完成'}).waitFor();assert.deepEqual(await capture(p,'fault-before'),before);
    assert.equal(await panel.getByLabel('水平位移').inputValue(),'15');await button(panel,'确认粘贴').click();}
  const after=await waitFor(p,s=>s.workspace.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').position.x===25,'fault recovery did not publish');
  assert.equal(await p.evaluate(()=>window.__injected),true);assert.equal(after.history.past.length,before.history.past.length+1);
  assert.equal(after.history.receipts.length,before.history.receipts.length+1);assert.equal(await button(p,'粘贴已剪切节点').count(),0);
  await capture(p,afterPublish?'fault-after-notification':'fault-before-retry');
}
async function syncFailure(p,input){
  await open(p,input);await pick(p,'node:a:letters');const before=await state(p);
  await button(p.getByRole('region',{name:'选中节点操作'}),'剪切此显示').click();await button(p,'粘贴已剪切节点').click();
  const panel=p.getByRole('complementary',{name:'剪切并粘贴节点'});await panel.getByLabel('水平位移').fill('15');await button(panel,'预览粘贴').click();
  await p.waitForFunction(()=>[...document.querySelectorAll('aside[aria-label="剪切并粘贴节点"] button')].some(b=>b.textContent==='确认粘贴'&&!b.disabled));
  await p.evaluate(()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace'),put=Map.prototype.set,get=IDBObjectStore.prototype.get;
    window.__syncFailed=false;Map.prototype.set=function(k,v){if(!window.__syncFailed&&k===key&&v?.session&&v?.viewSession){window.__syncFailed=true;throw Error('injected notification failure');}return put.call(this,k,v);};
    IDBObjectStore.prototype.get=function(k){if(window.__syncFailed&&k===key)throw Error('injected cache read failure');return get.call(this,k);};
  });
  await button(panel,'确认粘贴').click();await panel.getByRole('alert').filter({hasText:'粘贴已提交，但界面尚未同步'}).waitFor();
  assert.equal(await button(panel,'确认粘贴').isDisabled(),true);assert.equal(await button(panel,'预览粘贴').isDisabled(),true);
  await p.evaluate(()=>{window.__syncFailed=false;});const committed=await state(p);
  assert.equal(committed.workspace.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').position.x,25);
  assert.equal(committed.history.receipts.length,before.history.receipts.length+1);await capture(p,'sync-failure');
}
async function textKeys(p,input){
  await open(p,input);await p.getByLabel('搜索知识对象').fill('甲');await chooseLettersDisplay(p);
  await button(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();const field=p.locator('#field-name');
  await field.fill('甲乙');await waitFor(p,s=>s.workspace.records.find(x=>x.id==='person:a').fields.name==='甲乙','record did not update');
  await field.press('Control+a');await field.press('Control+x');assert.equal(await field.inputValue(),'');
  assert.equal(await button(p,'粘贴已剪切节点').count(),0);await field.press('Control+v');assert.equal(await field.inputValue(),'甲乙');
  assert.equal(await button(p,'粘贴已剪切节点').count(),0);await capture(p,'text-keys');
}
async function sessionIsolation(p,input){
  await open(p,input);await rename(p,'丙','丙一');await rename(p,'丙一','丙二');await button(p,'撤销').click();
  await waitFor(p,s=>s.workspace.records.find(x=>x.id==='person:c').fields.name==='丙一'&&s.history.future.length===1,'existing history not ready');
  await pick(p,'node:a:letters');const before=await state(p),oldKey=new URL(p.url()).searchParams.get('workspace');
  assert.equal(before.history.past.length,1);assert.equal(before.history.future.length,1);
  await button(p.getByRole('region',{name:'选中节点操作'}),'剪切此显示').click();
  const cutNotice=p.locator('.toast').filter({hasText:'已标记剪切'});await cutNotice.waitFor();await button(p,'粘贴已剪切节点').waitFor();assert.deepEqual(await state(p),before);
  await p.getByLabel('当前视图',{exact:true}).selectOption('view:second');await button(p,'粘贴已剪切节点').click();
  await p.getByRole('complementary',{name:'剪切并粘贴节点'}).waitFor();assert.deepEqual(await state(p),before);await button(p,'取消').click();
  await p.getByLabel('当前视图',{exact:true}).selectOption('view:layers');await button(p,'粘贴已剪切节点').click();
  await p.getByRole('complementary',{name:'剪切并粘贴节点'}).waitFor();await button(p,'取消').click();
  await button(p,'项目文件').click();const filePanel=p.getByRole('region',{name:'项目文件'}),warn=p.getByRole('dialog',{name:'未保存的修改'});
  await button(filePanel,'打开项目').click();await warn.waitFor();await button(warn,'取消').click();assert.equal(await cutNotice.isVisible(),true);assert.equal(await button(p,'粘贴已剪切节点').isVisible(),true);assert.deepEqual(await state(p),before);
  let chosen=p.waitForEvent('filechooser');await button(filePanel,'打开项目').click();await warn.waitFor();await button(warn,'切换并打开').click();await(await chosen).setFiles({name:'bad.mlproj',mimeType:'application/zip',buffer:Buffer.from('invalid project')});
  await filePanel.getByRole('alert').waitFor();assert.equal(new URL(p.url()).searchParams.get('workspace'),oldKey);assert.equal(await cutNotice.isVisible(),true);assert.equal(await button(p,'粘贴已剪切节点').isVisible(),true);assert.deepEqual(await capture(p,'session-open-failed'),before);
  const other=structuredClone(fixture);other.records.find(x=>x.id==='person:a').fields.name='另一项目甲';const codec=await import('../../dist/project-files/src/index.js');
  const otherBytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(other)),{name:'另一项目',sourceName:'other.json'}));fs.writeFileSync(path.join(dir,'same-id-other.mlproj'),otherBytes,{flag:'wx'});console.log('OTHER INPUT SHA256',sha(otherBytes));
  chosen=p.waitForEvent('filechooser');await button(filePanel,'打开项目').click();await warn.waitFor();await button(warn,'切换并打开').click();await(await chosen).setFiles({name:'other.mlproj',mimeType:'application/zip',buffer:otherBytes});
  await p.waitForFunction(key=>new URL(location.href).searchParams.get('workspace')!==key,oldKey);await filePanel.locator('strong').getByText('另一项目',{exact:true}).waitFor();
  const otherState=await waitFor(p,s=>s.workspace.records.find(x=>x.id==='person:a')?.fields.name==='另一项目甲','other project did not open');await ready(p);await p.waitForTimeout(2100);
  const expectedOther=structuredClone(before.workspace);expectedOther.records.find(x=>x.id==='person:a').fields.name='另一项目甲';const originalC=expectedOther.records.find(x=>x.id==='person:c');originalC.fields.name='丙';delete originalC.revision;
  assert.deepEqual(otherState.workspace,expectedOther);assert.deepEqual(otherState.history.past,[]);assert.deepEqual(otherState.history.future,[]);
  assert.equal(await cutNotice.count(),0);assert.equal(await button(p,'粘贴已剪切节点').count(),0);assert.deepEqual(await stateForKey(p,oldKey),before);await capture(p,'other-session');
  await button(p,'项目文件').click();await pick(p,'node:a:letters');await button(p.getByRole('region',{name:'选中节点操作'}),'剪切此显示').click();await cutNotice.waitFor();assert.deepEqual(await state(p),otherState);
  await button(p,'项目文件').click();const otherKey=new URL(p.url()).searchParams.get('workspace');chosen=p.waitForEvent('filechooser');await button(filePanel,'打开项目').click();if(await warn.isVisible())await button(warn,'切换并打开').click();await(await chosen).setFiles({name:'original.mlproj',mimeType:'application/zip',buffer:input});
  await p.waitForFunction(key=>new URL(location.href).searchParams.get('workspace')!==key,otherKey);await filePanel.locator('strong').getByText('多选删除专项',{exact:true}).waitFor();await waitFor(p,s=>s.workspace.records.find(x=>x.id==='person:a')?.fields.name==='甲','original file did not reopen');await ready(p);
  const expectedOriginal=structuredClone(expectedOther);expectedOriginal.records.find(x=>x.id==='person:a').fields.name='甲';assert.deepEqual((await state(p)).workspace,expectedOriginal);
  assert.equal(await cutNotice.count(),0);assert.equal(await button(p,'粘贴已剪切节点').count(),0);assert.deepEqual(await stateForKey(p,oldKey),before);await capture(p,'original-reopened');
  await button(p,'项目文件').click();await rename(p,'丙','丙修改');await button(p,'撤销').click();await p.locator('.toast').getByText('已撤销',{exact:true}).waitFor();await button(p,'项目文件').click();
  const currentKey=new URL(p.url()).searchParams.get('workspace');chosen=p.waitForEvent('filechooser');await button(filePanel,'打开项目').click();if(await warn.isVisible())await button(warn,'切换并打开').click();await(await chosen).setFiles({name:'other.mlproj',mimeType:'application/zip',buffer:otherBytes});
  await p.waitForFunction(key=>new URL(location.href).searchParams.get('workspace')!==key,currentKey);await filePanel.locator('strong').getByText('另一项目',{exact:true}).waitFor();await waitFor(p,s=>s.workspace.records.find(x=>x.id==='person:a')?.fields.name==='另一项目甲','other project did not reopen');await ready(p);
  assert.equal(await p.locator('.toast').getByText('已撤销',{exact:true}).count(),0);await capture(p,'other-after-undo-notice');console.log('PASS session cut/undo notices, cancel, failed open, same-id projects and cached history');
}
async function rename(p,from,to){
  const search=p.getByLabel('搜索知识对象');await search.fill(from);await chooseLettersDisplay(p);
  await button(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();await p.locator('#field-name').fill(to);
  await waitFor(p,s=>s.workspace.records.some(r=>r.fields.name===to),'record edit did not publish');
  await p.getByRole('button',{name:'关闭编辑面板'}).click();await search.fill('');await search.press('Escape');await ready(p);
}
async function interleaved(p,input){
  await open(p,input);const initial=await capture(p,'abc-initial');await rename(p,'丙','丙甲');const a=await capture(p,'abc-a');
  await pick(p,'node:c:letters');await button(p.getByRole('region',{name:'选中节点操作'}),'剪切此显示').click();await button(p,'粘贴已剪切节点').click();
  const panel=p.getByRole('complementary',{name:'剪切并粘贴节点'});await panel.getByLabel('水平位移').fill('20');await button(panel,'预览粘贴').click();
  await p.waitForFunction(()=>[...document.querySelectorAll('aside[aria-label="剪切并粘贴节点"] button')].some(b=>b.textContent==='确认粘贴'&&!b.disabled));
  await button(panel,'确认粘贴').click();const b=await waitFor(p,s=>s.workspace.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:c:letters').position.x===260,'interleaved paste did not publish');await capture(p,'abc-b');
  await rename(p,'丙甲','丙乙');const c=await capture(p,'abc-c');assert.equal(c.history.past.length,initial.history.past.length+3);
  for(const [name,expected] of [['undo-c',b],['undo-b',a],['undo-a',initial]]){await button(p,'撤销').click();await waitFor(p,s=>JSON.stringify(s.workspace)===JSON.stringify(expected.workspace),name);await capture(p,'abc-'+name);}
  for(const [name,expected] of [['redo-a',a],['redo-b',b],['redo-c',c]]){await button(p,'重做').click();await waitFor(p,s=>JSON.stringify(s.workspace)===JSON.stringify(expected.workspace),name);await capture(p,'abc-'+name);}
}
async function run(){
  const input=await prepare(),browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  console.log('BROWSER',browser.version(),'headless Edge --use-angle=swiftshader --enable-unsafe-swiftshader');
  try{for(const [name,fn] of [['cross-layer',runCase],['keys-cancel',cancellationAndKeys],['selection-stale',staleSelection],['tab-stale',staleTab],['async',asyncPreview],['fault-before',(p,input)=>publicationFault(p,input,false)],['fault-after',(p,input)=>publicationFault(p,input,true)],['sync-failure',syncFailure],['text-keys',textKeys],['session',sessionIsolation],['interleaved',interleaved]]){
    if(process.env.CUT_CASE&&process.env.CUT_CASE!==name)continue;
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
    await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    const p=await context.newPage();p.setDefaultTimeout(15000);p.on('console',msg=>{if(msg.type()==='error')console.error('BROWSER CONSOLE',msg.text());});
    try{await fn(p,input);console.log('PASS browser',name);}catch(error){console.error('FAIL browser',name,error.stack);await p.screenshot({path:path.join(dir,name+'-failure.png')});fs.writeFileSync(path.join(dir,name+'-body.txt'),await p.locator('body').innerText(),{flag:'wx'});process.exitCode=1;}finally{await context.close();}
  }}finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
