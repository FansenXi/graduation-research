'use strict';
const fs=require('fs'), path=require('path'), assert=require('assert/strict'), crypto=require('crypto');
const {chromium}=require('C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core');
const root='D:/Grad/mailuo/_work/qa-delete-cache-d5ff68f', sw=root+'/mailuo/sw', out=root+'/evidence';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const btn=(page,name)=>page.getByRole('button',{name,exact:true});
async function read(page){return page.evaluate(async()=>{
  const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');
  const pair=await h.readWorkspaceHistoryCache(key);
  return {body:await w.materializeWorkspace(w.workspaceFromLocalSession(pair.workspace)),marker:pair.workspace.localProjectCache,history:pair.history};
});}
async function pick(page,name){await page.getByRole('textbox',{name:'搜索知识对象'}).fill(name);await btn(page,name).click();}
async function rename(page,from,to){await pick(page,from);await btn(page,'记录').click();await btn(page,'载入当前节点').click();await page.locator('#field-name').fill(to);await btn(page,'更新当前记录').click();await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();await btn(page,'关闭编辑面板').click();}
async function preview(page,name){await pick(page,name);await btn(page.getByRole('region',{name:'选中节点操作'}),'删除共享记录').click();const p=page.getByRole('region',{name:'删除确认'});await btn(p,'确认删除').waitFor();return p;}
(async()=>{
  const fixture=JSON.parse(fs.readFileSync(sw+'/tests/fixtures/authored-view-two-layers.json'));
  fixture.formatVersion='0.5.3';fixture.exchange={format:'mailuo-exchange',version:1};
  fixture.schema.relationTypes[0].roles.recipient={min:1,max:1};
  fixture.schema.recordTypes[0].fields.push({id:'qa_peer',label:'联系对象',dataType:'record-reference',required:false});
  fixture.records[0].fields.qa_peer='person:b';
  fixture.citations=[{id:'qa-rel-citation',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'8'}},{id:'qa-node-citation',target:{kind:'record',id:'person:b'},locator:{sourceId:'source:letter',page:'26'}}];
  const source=out+'/qa-independent-input.json';fs.writeFileSync(source,JSON.stringify(fixture),{flag:'wx'});const digest=hash(fs.readFileSync(source));
  const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  let page=await ctx.newPage();page.setDefaultTimeout(20000);
  try{
    await page.goto('http://127.0.0.1:5189/');let chooser=page.waitForEvent('filechooser');await btn(page,'导入工作区').click();await (await chooser).setFiles(source);await btn(page.getByRole('dialog',{name:'导入工作区副本'}),'导入副本').click();await page.waitForURL(u=>u.searchParams.has('workspace'));await page.getByRole('group',{name:'当前视图图层'}).waitFor();
    const start=await read(page);assert.equal(start.body.records.length,2);assert.equal(start.body.views[0].authoredDisplay.layers.length,2);assert.equal(start.body.citations.length,2);
    let panel=await preview(page,'乙');let text=await panel.innerText();for(const value of ['将保留并更新 1 条多角色关系','收件人','甲','需要补全','通信','人物','第 26 页','联系对象','通信来源'])assert.ok(text.includes(value),value);for(const id of ['person:b','qa_peer','qa-node-citation'])assert.ok(!text.includes(id),id);
    await page.screenshot({path:out+'/independent-preview.png'});await btn(panel,'取消').click();assert.deepEqual(await read(page),start);
    panel=await preview(page,'乙');await btn(panel,'确认删除').click();await page.getByRole('status').filter({hasText:'已删除「乙」'}).waitFor();
    const after=(await read(page)).body, rel=after.relations.find(r=>r.id==='relation:letter');
    assert.deepEqual(after.records.map(r=>r.id),['person:a']);assert.deepEqual(rel.roles,{sender:['person:a'],recipient:[],author:['person:a']});assert.equal(rel.mailuoRelationCompletion.status,'incomplete');assert.deepEqual(rel.mailuoRelationCompletion.missing,[{role:'recipient',minimum:1,actual:0}]);
    assert.ok(!Object.hasOwn(after.records[0].fields,'qa_peer'));assert.deepEqual(after.sources,start.body.sources);assert.deepEqual(after.citations.map(c=>c.id),['qa-rel-citation']);
    assert.equal(after.views[0].authoredDisplay.nodeDisplays.filter(d=>d.entityId==='person:b').length,0);for(const d of after.views[0].authoredDisplay.relationDisplays)assert.deepEqual(d.branches.map(b=>[b.role,b.participantId]),[['sender','person:a'],['author','person:a']]);
    await page.screenshot({path:out+'/independent-after.png'});await btn(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();assert.deepEqual((await read(page)).body,start.body);
    let tab=await ctx.newPage();tab.setDefaultTimeout(20000);await tab.goto(page.url());await tab.getByRole('group',{name:'当前视图图层'}).waitFor();let reopened=await read(tab);assert.deepEqual(reopened.body,start.body);assert.deepEqual(reopened.marker,{format:'mailuo-project-cache',version:1,readOnly:false});await pick(tab,'乙');await btn(tab.getByRole('region',{name:'选中节点操作'}),'编辑记录').waitFor();await tab.screenshot({path:out+'/independent-reopen.png'});
    panel=await preview(page,'乙');await rename(tab,'甲','甲新名');const changed=await read(tab);await btn(panel,'确认删除').click();await panel.getByRole('alert').filter({hasText:/变化|重新预览/}).waitFor();assert.deepEqual(await read(tab),changed);assert.equal(changed.body.records.find(r=>r.id==='person:a').fields.name,'甲新名');assert.ok(changed.body.records.find(r=>r.id==='person:b'));assert.deepEqual(changed.body.relations,start.body.relations);await page.screenshot({path:out+'/independent-stale.png'});
    await tab.reload();await tab.getByRole('group',{name:'当前视图图层'}).waitFor();assert.deepEqual((await read(tab)).body,changed.body);await rename(tab,'乙','乙新名');assert.equal((await read(tab)).body.records.find(r=>r.id==='person:b').fields.name,'乙新名');assert.equal(hash(fs.readFileSync(source)),digest);
    console.log('PASS independent imported two-layer preview/cancel/delete/undo/reopen, stale preview and continued edit; sha256='+digest);
  }catch(e){await page.screenshot({path:out+'/independent-failure.png'});throw e;}finally{await ctx.close();await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
