'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const options={viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true};
async function read(page){
  return page.evaluate(async()=>{
    const key='workspace:'+new URL(location.href).searchParams.get('workspace');
    const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');
    const pair=await h.readWorkspaceHistoryCache(key);
    return {raw:await w.materializeWorkspace(w.workspaceFromLocalSession(pair.workspace)),history:pair.history,marker:pair.workspace.localProjectCache};
  });
}
async function select(page,name){
  const search=page.getByRole('textbox',{name:'搜索知识对象'});
  await search.fill(name);await button(page,name).click();
}
async function preview(page,name){
  await select(page,name);
  if(!await button(page.getByRole('region',{name:'选中节点操作'}),'删除共享记录').isVisible())await page.getByRole('button',{name:/^共享记录 · \d+ 处$/}).click();await button(page.getByRole('region',{name:'选中节点操作'}),'删除共享记录').click();
  const panel=page.getByRole('region',{name:'删除确认'});await panel.waitFor();return panel;
}
async function screenshot(page,name){
  if(!process.env.MAILUO_BROWSER_EVIDENCE)return;
  fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
  await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,name)});
}
async function main(){
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext(options);
  await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  const page=await context.newPage();page.setDefaultTimeout(15000);
  try{
    await page.goto(base);await button(page,'新建工作区').click();
    await page.waitForURL(url=>url.searchParams.has('workspace'));
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'画布建点').click();
    const canvas=page.locator('.spatial-canvas-host canvas').first();await canvas.waitFor();
    await page.waitForFunction(()=>window.__spatialDebug?.ready);
    const bounds=await canvas.boundingBox();
    let created=0;
    for(const [name,x,y] of [['甲',.42,.39],['乙',.57,.39],['丙',.70,.56]]){
      console.log(`creating ${name}`);
      if(created){
        const current=(await read(page)).raw,layer=current.views[0].authoredDisplay.layers[0].id;
        await page.waitForFunction(({count,layer})=>window.__spatialDebug?.diagnose()?.nodes.filter(n=>n.kind==='record'&&n.layerId===layer).length===count,{count:created,layer});
      }
      await page.mouse.click(bounds.x+bounds.width*x,bounds.y+bounds.height*y);
      const input=page.getByRole('textbox',{name:'节点名称'});await input.fill(name);await input.press('Enter');
      await input.waitFor({state:'hidden'});await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
      created++;
    }
    await button(page,'画布建点').click();
    const nodes=(await read(page)).raw.records;
    const ids=Object.fromEntries(nodes.map(n=>[n.fields.name,n.id]));
    async function pick(id){
      await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.some(n=>n.entityId===id&&n.frame?.visible),id);
      const point=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.entityId===id).screen,id);
      const rect=await canvas.boundingBox();await page.mouse.click(rect.x+point.x,rect.y+point.y);
    }
    await button(page,'连线').click();
    for(const name of ['乙','丙']){
      await pick(ids['甲']);await page.getByRole('status').filter({hasText:'请选择同一图层中的终点'}).waitFor();
      await pick(ids[name]);await page.getByRole('status').filter({hasText:'已建立关系'}).waitFor();
    }
    await button(page,'连线').click();
    await button(page,'来源').click();await page.getByLabel('来源标题').fill('保留来源');
    await page.getByLabel('链接或档案定位').fill('https://example.org/source');
    await button(page,'保存来源').click();await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    await button(page,'关闭编辑面板').click();
    const before=await read(page),raw=before.raw;
    assert.equal(raw.formatVersion,'0.5.3');assert.equal(raw.records.length,3);assert.equal(raw.relations.length,2);assert.equal(raw.sources.length,1);
    const ab=raw.relations.find(r=>Object.values(r.roles).flat().includes(ids['乙']));
    const ac=raw.relations.find(r=>Object.values(r.roles).flat().includes(ids['丙']));
    assert.ok(ab&&ac&&ab.id!==ac.id);
    let panel=await preview(page,'乙');
    await screenshot(page,'ordinary-preview.png');
    await panel.getByText('将删除 1 条二元关系',{exact:true}).waitFor();
    await panel.getByText('1 个相关节点保留',{exact:true}).waitFor();
    await panel.getByText('甲',{exact:false}).first().waitFor();
    await panel.getByText('图层0',{exact:false}).first().waitFor();
    await button(panel,'取消').click();assert.deepEqual(await read(page),before);
    panel=await preview(page,'乙');await button(panel,'确认删除').click();
    await page.getByRole('status').filter({hasText:'已删除「乙」'}).waitFor();
    const after=(await read(page)).raw;
    assert.deepEqual(after.records,raw.records.filter(r=>r.id!==ids['乙']));
    assert.deepEqual(after.relations,raw.relations.filter(r=>r.id!==ab.id));
    assert.deepEqual(after.sources,raw.sources);
    const oldView=raw.views[0].authoredDisplay,newView=after.views[0].authoredDisplay;
    assert.deepEqual(newView.nodeDisplays,oldView.nodeDisplays.filter(n=>n.entityId!==ids['乙']));
    assert.deepEqual(newView.relationDisplays,oldView.relationDisplays.filter(d=>d.relationId!==ab.id));
    await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.deepEqual((await read(page)).raw,raw);
    await button(page,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.deepEqual((await read(page)).raw,after);
    await button(page,'项目文件').click();await button(page,'创建项目副本').click();
    await page.getByLabel('项目名称').fill('删除结果');
    const pending=page.waitForEvent('download');await button(page,'下载新项目副本').click();
    const file=await pending;assert.match(file.suggestedFilename(),/\.mlproj$/i);const bytes=fs.readFileSync(await file.path());
    const reopenContext=await browser.newContext(options);
    await reopenContext.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    try{
      const reopened=await reopenContext.newPage();reopened.setDefaultTimeout(15000);
      await reopened.goto(new URL('?renderer=3d',base).href);await button(reopened,'项目文件').click();
      await button(reopened,'打开项目').click();const choose=reopened.waitForEvent('filechooser');
      const confirm=reopened.getByRole('dialog',{name:'未保存的修改'});
      if(await confirm.isVisible())await button(confirm,'切换并打开').click();
      await (await choose).setFiles({name:'删除结果.mlproj',mimeType:'application/zip',buffer:bytes});
      await reopened.getByText('删除结果',{exact:true}).waitFor();
      const opened=(await read(reopened)).raw;
      for(const key of ['records','relations','sources','views'])assert.deepEqual(opened[key],after[key]);
      await screenshot(reopened,'ordinary-reopened.png');
    }finally{await reopenContext.close();}
    console.log('PASS ordinary binary deletion, cancel, undo/redo and new-context project reopen');

    const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
    fixture.formatVersion='0.5.3';fixture.exchange={format:'mailuo-exchange',version:1};
    fixture.schema.relationTypes[0].roles.recipient={min:1,max:1};
    fixture.schema.recordTypes[0].fields.push({id:'linked_person',label:'关联人物',dataType:'record-reference',required:false});
    fixture.records[0].fields.linked_person='person:b';
    fixture.citations=[
      {id:'cite:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'12'}},
      {id:'cite:person-b',target:{kind:'record',id:'person:b'},locator:{sourceId:'source:letter',page:'34'}},
    ];
    const multi=await context.newPage();multi.setDefaultTimeout(15000);await multi.goto(base);
    const chooser=multi.waitForEvent('filechooser');await button(multi,'导入工作区').click();
    await (await chooser).setFiles({name:'两层三角色.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});
    await button(multi.getByRole('dialog',{name:'导入工作区副本'}),'导入副本').click();
    await multi.waitForURL(url=>url.searchParams.has('workspace'));
    await multi.getByRole('group',{name:'当前视图图层'}).waitFor();
    const multiSnapshot=await read(multi),multiBefore=multiSnapshot.raw;
    assert.deepEqual(multiSnapshot.marker,{format:'mailuo-project-cache',version:1,readOnly:false});
    assert.equal(multiBefore.formatVersion,'0.5.3');assert.equal(multiBefore.relations[0].id,'relation:letter');
    panel=await preview(multi,'乙');await screenshot(multi,'multi-preview.png');
    await panel.getByText('将保留并更新 1 条多角色关系',{exact:true}).waitFor();
    await panel.getByText(/收件人/).first().waitFor();await panel.getByText(/甲/).first().waitFor();
    await panel.getByText(/需要补全/).first().waitFor();
    await panel.getByText(/通信/).first().waitFor();await panel.getByText(/人物/).first().waitFor();
    await panel.getByText('将移除 1 条直接引文，来源保留：',{exact:true}).waitFor();
    await panel.getByText('将清空 1 处可选引用：',{exact:true}).waitFor();
    const visible=await panel.innerText();
    for(const text of ['通信来源','乙','第 34 页','甲','关联人物'])assert.ok(visible.includes(text),`preview must show ${text}`);
    for(const id of ['person:a','person:b','source:letter','cite:person-b','linked_person','{"sourceId"'])
      assert.ok(!visible.includes(id),`preview must not expose ${id} before expanding technical details`);
    await button(panel,'确认删除').click();await multi.getByRole('status').filter({hasText:'已删除「乙」'}).waitFor();
    const multiAfter=(await read(multi)).raw,relation=multiAfter.relations.find(r=>r.id==='relation:letter');
    assert.deepEqual(multiAfter.records.map(r=>r.id),['person:a']);
    assert.deepEqual(relation.roles,{sender:['person:a'],recipient:[],author:['person:a']});
    assert.deepEqual(relation.fields,multiBefore.relations[0].fields);
    assert.deepEqual(relation.mailuoRelationCompletion,{format:'mailuo-relation-completion',version:1,status:'incomplete',missing:[{role:'recipient',minimum:1,actual:0}]});
    assert.equal(Object.hasOwn(multiAfter.records[0].fields,'linked_person'),false);
    assert.deepEqual(multiAfter.sources,multiBefore.sources);
    assert.deepEqual(multiAfter.citations,[{id:'cite:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'12'}}]);
    const display=multiAfter.views[0].authoredDisplay;
    assert.equal(display.nodeDisplays.some(n=>n.entityId==='person:b'),false);
    assert.deepEqual(display.relationDisplays.map(d=>[d.layerId,d.branches.map(b=>[b.role,b.participantId])]),[
      ['layer:letters',[['sender','person:a'],['author','person:a']]],['layer:people',[['sender','person:a'],['author','person:a']]]]);
    await button(multi,'撤销').click();await multi.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.deepEqual((await read(multi)).raw,multiBefore);
    const multiReopened=await context.newPage();multiReopened.setDefaultTimeout(15000);await multiReopened.goto(multi.url());
    try{await multiReopened.getByRole('group',{name:'当前视图图层'}).waitFor();}
    catch(error){await screenshot(multiReopened,'multi-reopen-failed.png');throw error;}
    await select(multiReopened,'乙');await button(multiReopened.getByRole('region',{name:'选中节点操作'}),'编辑记录').waitFor();
    const reopenedMulti=await read(multiReopened);
    assert.deepEqual(reopenedMulti.raw,multiBefore);assert.deepEqual(reopenedMulti.marker,multiSnapshot.marker);
    await screenshot(multiReopened,'multi-reopened.png');
    await select(multiReopened,'甲');await button(multiReopened,'记录').click();await button(multiReopened,'载入当前节点').click();
    await multiReopened.locator('#field-name').fill('甲重开后');await button(multiReopened,'更新当前记录').click();
    await multiReopened.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    const continued=await read(multiReopened);
    assert.equal(continued.raw.records.find(r=>r.id==='person:a').fields.name,'甲重开后');
    assert.deepEqual(continued.raw.records.find(r=>r.id==='person:b'),multiBefore.records.find(r=>r.id==='person:b'));
    for(const key of ['relations','sources','citations','views'])assert.deepEqual(continued.raw[key],multiBefore[key]);
    assert.deepEqual(continued.marker,multiSnapshot.marker);
    console.log('PASS two-layer multi-role deletion, evidence, undo, reopened cache and continued edit');

    await button(page,'项目文件').click();
    const staleBefore=(await read(page)).raw;
    const other=await context.newPage();other.setDefaultTimeout(15000);await other.goto(page.url());
    try{await other.getByRole('group',{name:'当前视图图层'}).waitFor();}
    catch(error){await screenshot(other,'second-tab-failure.png');throw error;}
    panel=await preview(page,'丙');
    await select(other,'甲');await button(other,'记录').click();await button(other,'载入当前节点').click();
    await other.locator('#field-name').fill('甲已修改');await button(other,'更新当前记录').click();
    await other.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    const changed=await read(other);await button(panel,'确认删除').click();
    await panel.getByRole('alert').filter({hasText:/工作区.*变化|重新预览/}).waitFor();
    await screenshot(page,'stale-preview.png');
    assert.deepEqual(await read(other),changed);
    assert.deepEqual(changed.raw.records.map(r=>r.fields.name).sort(),['丙','甲已修改']);
    assert.deepEqual(changed.raw.relations,staleBefore.relations);
    assert.deepEqual(changed.raw.views,staleBefore.views);
    console.log('PASS stale preview preserves the other tab edit and all nodes');
  }catch(error){await screenshot(page,'failure.png');throw error;}
  finally{await context.close();await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
