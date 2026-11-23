'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const button=(root,name)=>root.getByRole('button',{name,exact:true});
async function snapshot(page){return page.evaluate(async()=>{
  const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');
  const saved=await h.readWorkspaceHistoryCache(key);
  return w.materializeWorkspace(w.workspaceFromLocalSession(saved.workspace));
});}
async function screenshot(page,name){if(evidence)await page.screenshot({path:path.join(evidence,name)});}
async function run(){
  const codec=await import('../../dist/project-files/src/index.js');
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../../tests/fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.formatVersion='0.5.2';fixture.exchange={format:'mailuo-exchange',version:1};fixture.views=fixture.views.slice(0,1);
  fixture.schema.relationTypes[0].roles={sender:{min:1,max:1,label:'发件人'},recipient:{min:1,max:1,label:'收件人'},author:{min:0,max:1,label:'作者'}};
  fixture.schema.relationTypes[0].fields.push({id:'description',label:'说明',dataType:'string'});
  fixture.relations[0].roles={sender:['person:a'],recipient:['person:b'],author:['person:a']};
  fixture.relations.push({id:'relation:other',typeId:'fixture.correspondence',schemaVersion:1,roles:{sender:['person:a'],recipient:['person:b']},fields:{alias:'独立关系'}});
  fixture.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  const view=fixture.views[0],config=view.authoredDisplay;
  for(const layer of ['letters','people'])config.nodeDisplays.push({id:`node:c:${layer}`,entityId:'person:c',layerId:`layer:${layer}`,position:{x:250,y:layer==='letters'?20:120},fixed:true});
  view.authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[{displayId:'display:letter:letters',style:{color:'#aa3311'},branches:[{branchId:'author',style:{color:'#bb2200'}},{branchId:'recipient',style:{widthPx:4}}]},{displayId:'display:letter:people',style:{color:'#147acd'},branches:[{branchId:'author',style:{color:'#007788'}},{branchId:'recipient',style:{widthPx:6}}]}]}};
  fixture.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙来信'}]}];
  fixture.citations=[{id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:4},excerpt:'甲乙来信'},status:'unverified'}];
  const ambiguous=structuredClone(fixture),ambiguousConfig=ambiguous.views[0].authoredDisplay;
  ambiguousConfig.nodeDisplays=ambiguousConfig.nodeDisplays.filter(n=>n.id!=='node:c:letters');
  ambiguousConfig.nodeDisplays.push({id:'node:c:people:second',entityId:'person:c',layerId:'layer:people',position:{x:350,y:180},fixed:true});
  const bytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(fixture)),{name:'参与者改接测试',sourceName:'输入.json'}));
  const ambiguousBytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(ambiguous)),{name:'参与者选择测试',sourceName:'输入.json'}));
  const digest=createHash('sha256').update(bytes).digest('hex');console.log('input sha256='+digest);
  console.log('ambiguous input sha256='+createHash('sha256').update(ambiguousBytes).digest('hex'));
  if(evidence){fs.mkdirSync(evidence,{recursive:true});fs.writeFileSync(path.join(evidence,'input.mlproj'),bytes,{flag:'wx'});fs.writeFileSync(path.join(evidence,'ambiguous-input.mlproj'),ambiguousBytes,{flag:'wx'});}
  const browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',acceptDownloads:true});
  await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  const page=await context.newPage();page.setDefaultTimeout(12000);
  try{
    await page.goto(new URL('?renderer=3d',base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'项目文件').click();const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
    await(await chooser).setFiles({name:'input.mlproj',mimeType:'application/zip',buffer:bytes});await page.getByText('参与者改接测试',{exact:true}).waitFor();
    await button(page,'项目文件').click();const before=await snapshot(page);
    assert.equal(before.views[0].authoredDisplay.relationDisplays.length,2);
    await button(page,'关系').click();const form=page.getByRole('complementary',{name:'研究编辑器'});
    await form.getByLabel('现有关系',{exact:true}).selectOption('relation:letter');
    await form.getByRole('button',{name:'移除收件人「乙」'}).click();await form.getByLabel('选择收件人记录').selectOption('person:c');
    await button(form,'保存关系').click();
    try{await page.getByRole('status').filter({hasText:'已保存关系'}).waitFor({timeout:6000});}
    catch(error){await screenshot(page,'baseline-or-failure.png');const status=await page.getByRole('status').allTextContents();console.log('save status='+JSON.stringify(status));throw error;}
    const after=await snapshot(page),old=before.views[0].authoredDisplay,now=after.views[0].authoredDisplay;
    assert.deepEqual(after.relations.find(r=>r.id==='relation:letter').roles.recipient,['person:c']);
    for(const layer of ['letters','people']){
      const id=`display:letter:${layer}`,previous=old.relationDisplays.find(d=>d.id===id),current=now.relationDisplays.find(d=>d.id===id);
      assert.equal(current.relationId,'relation:letter');
      assert.deepEqual(current.branches.find(b=>b.id==='recipient'),{...previous.branches.find(b=>b.id==='recipient'),participantId:'person:c',nodeDisplayId:`node:c:${layer}`});
    }
    assert.deepEqual(now.nodeDisplays,old.nodeDisplays);assert.deepEqual(after.views[0].authoredStyles,before.views[0].authoredStyles);
    assert.deepEqual(after.relations.find(r=>r.id==='relation:other'),before.relations.find(r=>r.id==='relation:other'));
    assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);assert.deepEqual(after.citations,before.citations);
    await screenshot(page,'deterministic-reconnected.png');console.log('PASS deterministic two-layer reconnection');
    await button(page,'关闭编辑面板').click();await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.deepEqual(await snapshot(page),before,'one undo restores relation and both views');
    await button(page,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.deepEqual(await snapshot(page),after,'one redo restores relation and both views');
    await button(page,'项目文件').click();const download=page.waitForEvent('download');await button(page,'下载项目副本').click();
    const downloaded=await download,downloadPath=await downloaded.path(),output=fs.readFileSync(downloadPath); fs.writeFileSync(path.join(evidence,'downloaded.mlproj'),output,{flag:'wx'}); console.log('output sha256='+createHash('sha256').update(output).digest('hex'));
    const reopenedContext=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await reopenedContext.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    const reopened=await reopenedContext.newPage();reopened.setDefaultTimeout(12000);
    try{
      await reopened.goto(new URL('?renderer=3d',base).href);await reopened.getByRole('heading',{name:'空工作区'}).waitFor();
      await button(reopened,'项目文件').click();const picker=reopened.waitForEvent('filechooser');await button(reopened,'打开项目').click();
      const prompt=reopened.getByRole('dialog',{name:'未保存的修改'});if(await prompt.isVisible())await button(prompt,'切换并打开').click();
      await(await picker).setFiles({name:'output.mlproj',mimeType:'application/zip',buffer:output});await reopened.getByText('参与者改接测试',{exact:true}).waitFor();
      const restored=await snapshot(reopened);assert.deepEqual(restored.relations,after.relations);assert.deepEqual(restored.views,after.views);
      assert.deepEqual(restored.sources,after.sources);assert.deepEqual(restored.sourceVersions,after.sourceVersions);assert.deepEqual(restored.citations,after.citations);await screenshot(reopened,'reopened.png');
      await button(reopened,'项目文件').click();const layers=reopened.getByRole('group',{name:'当前视图图层'});
      await button(layers,'隐藏「人物」').click();await button(layers,'选择「通信」').click();await button(reopened,'总体').click();
      await reopened.getByText('查找可见关系',{exact:true}).click();
      await reopened.getByLabel('按名称查找可见关系').fill('通信别名 通信 收件人');
      await reopened.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();
      await reopened.getByRole('region',{name:'选中关系'}).getByRole('button',{name:'丙',exact:true}).waitFor();
      await button(layers,'显示「人物」').click();await button(layers,'隐藏「通信」').click();await button(layers,'选择「人物」').click();await button(reopened,'总体').click();
      await reopened.getByLabel('按名称查找可见关系').fill('通信别名 人物 收件人');
      await reopened.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();
      await reopened.getByRole('region',{name:'选中关系'}).getByRole('button',{name:'丙',exact:true}).waitFor();
    }finally{await reopenedContext.close();}
    await button(page,'项目文件').click();await button(page,'关系').click();await form.getByLabel('现有关系',{exact:true}).selectOption('relation:letter');
    await form.getByRole('button',{name:'移除作者「甲」'}).click();await button(form,'保存关系').click();
    const removal=page.getByRole('dialog',{name:'关系参与者影响'});await removal.waitFor();
    await removal.getByText('作者',{exact:false}).first().waitFor();await screenshot(page,'independent-removal-preview.png');await button(removal,'确认修改').click();
    await page.getByRole('status').filter({hasText:'已保存关系'}).waitFor();
    const removed=await snapshot(page); const expectedRemoved=structuredClone(after); expectedRemoved.relations.find(r=>r.id==='relation:letter').roles.author=[]; expectedRemoved.relations.find(r=>r.id==='relation:letter').revision+=1; for(const d of expectedRemoved.views[0].authoredDisplay.relationDisplays)d.branches=d.branches.filter(b=>b.role!=='author'); for(const st of expectedRemoved.views[0].authoredStyles.edge.displays)st.branches=st.branches.filter(b=>b.branchId!=='author'); assert.deepEqual(removed,expectedRemoved,'only optional role and its branch styles removed'); assert.deepEqual(removed.relations.find(r=>r.id==='relation:letter').roles.author,[]);
    for(const display of removed.views[0].authoredDisplay.relationDisplays)assert.equal(display.branches.some(b=>b.role==='author'),false);
    for(const style of removed.views[0].authoredStyles.edge.displays){assert.equal(style.branches.some(b=>b.branchId==='author'),false);assert.ok(style.branches.some(b=>b.branchId==='recipient'));}
    assert.deepEqual(removed.sources,before.sources);assert.deepEqual(removed.citations,before.citations);
    await button(page,'关闭编辑面板').click();await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.deepEqual(await snapshot(page),after,'undo restores optional role and all views');
    console.log('PASS undo/redo, reopen, optional-role removal and undo');
    const choicesContext=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await choicesContext.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    const choicesPage=await choicesContext.newPage();choicesPage.setDefaultTimeout(12000);
    try{
      await choicesPage.goto(new URL('?renderer=3d',base).href);await choicesPage.getByRole('heading',{name:'空工作区'}).waitFor();
      await button(choicesPage,'项目文件').click();const picker=choicesPage.waitForEvent('filechooser');await button(choicesPage,'打开项目').click();
      const prompt=choicesPage.getByRole('dialog',{name:'未保存的修改'});if(await prompt.isVisible())await button(prompt,'切换并打开').click();
      await(await picker).setFiles({name:'ambiguous.mlproj',mimeType:'application/zip',buffer:ambiguousBytes});await choicesPage.getByText('参与者选择测试',{exact:true}).waitFor();
      await button(choicesPage,'项目文件').click();const initial=await snapshot(choicesPage);
      await button(choicesPage,'关系').click();const f=choicesPage.getByRole('complementary',{name:'研究编辑器'});
      await f.getByLabel('现有关系',{exact:true}).selectOption('relation:letter');await f.locator('#field-description').fill('保留草稿');
      await f.getByRole('button',{name:'移除收件人「乙」'}).click();await f.getByLabel('选择收件人记录').selectOption('person:c');
      await button(f,'保存关系').click();const review=choicesPage.getByRole('dialog',{name:'关系参与者影响'});await review.waitFor();
      await review.getByText('通信',{exact:false}).first().waitFor();await review.getByText('人物',{exact:false}).first().waitFor();
      await screenshot(choicesPage,'independent-impact-choices.png'); await button(review,'取消').click();assert.equal(await f.getByLabel('选择收件人记录').inputValue(),'person:c'); assert.equal(await f.locator('#field-description').inputValue(),'保留草稿');assert.deepEqual(await snapshot(choicesPage),initial);
      await button(f,'保存关系').click();await review.waitFor();
      await review.getByLabel('通信 · 收件人 · 乙').selectOption('__hide__');
      await review.getByLabel('人物 · 收件人 · 乙').selectOption('node:c:people:second');
      await button(review,'确认修改').click();await choicesPage.getByRole('status').filter({hasText:'已保存关系'}).waitFor();
      const selected=await snapshot(choicesPage),ds=selected.views[0].authoredDisplay.relationDisplays; assert.deepEqual(selected.views[0].authoredDisplay.nodeDisplays,initial.views[0].authoredDisplay.nodeDisplays); const expected=structuredClone(initial); expected.relations.find(r=>r.id==='relation:letter').roles.recipient=['person:c']; expected.relations.find(r=>r.id==='relation:letter').revision=(expected.relations.find(r=>r.id==='relation:letter').revision??0)+1; expected.relations.find(r=>r.id==='relation:letter').fields.description='保留草稿'; const eview=expected.views[0]; eview.authoredDisplay.relationDisplays.find(d=>d.id==='display:letter:letters').branches=eview.authoredDisplay.relationDisplays.find(d=>d.id==='display:letter:letters').branches.filter(b=>b.id!=='recipient'); Object.assign(eview.authoredDisplay.relationDisplays.find(d=>d.id==='display:letter:people').branches.find(b=>b.id==='recipient'),{participantId:'person:c',nodeDisplayId:'node:c:people:second'}); eview.authoredStyles.edge.displays.find(d=>d.displayId==='display:letter:letters').branches=eview.authoredStyles.edge.displays.find(d=>d.displayId==='display:letter:letters').branches.filter(b=>b.branchId!=='recipient'); assert.deepEqual(selected,expected,'only selected changes');
      assert.equal(ds.find(d=>d.id==='display:letter:letters').branches.some(b=>b.id==='recipient'),false);
      assert.equal(ds.find(d=>d.id==='display:letter:people').branches.find(b=>b.id==='recipient').nodeDisplayId,'node:c:people:second');
      assert.equal(selected.views[0].authoredStyles.edge.displays.find(d=>d.displayId==='display:letter:letters').branches.some(b=>b.branchId==='recipient'),false);
      assert.equal(selected.views[0].authoredStyles.edge.displays.find(d=>d.displayId==='display:letter:people').branches.find(b=>b.branchId==='recipient').style.widthPx,6);
      assert.deepEqual(selected.sources,initial.sources);assert.deepEqual(selected.sourceVersions,initial.sourceVersions);assert.deepEqual(selected.citations,initial.citations);
      await button(choicesPage,'关闭编辑面板').click();await button(choicesPage,'撤销').click();await choicesPage.getByRole('status').filter({hasText:'已撤销'}).waitFor();
      assert.deepEqual(await snapshot(choicesPage),initial);console.log('PASS missing/multiple display choice, cancel and undo');
      await button(choicesPage,'关系').click();await f.getByLabel('现有关系',{exact:true}).selectOption('relation:letter');
      await f.locator('#field-description').fill('过期预览保留');await f.getByRole('button',{name:'移除收件人「乙」'}).click();
      await f.getByLabel('选择收件人记录').selectOption('person:c');await button(f,'保存关系').click();await review.waitFor();
      await review.getByLabel('通信 · 收件人 · 乙').selectOption('__hide__');
      await review.getByLabel('人物 · 收件人 · 乙').selectOption('node:c:people:second');
      const other=await choicesContext.newPage();other.setDefaultTimeout(12000);await other.goto(choicesPage.url());
      await other.getByRole('group',{name:'当前视图图层'}).waitFor();await other.getByLabel('搜索知识对象').fill('丙');await button(other,'丙').click();
      await button(other,'记录').click();await button(other,'载入当前节点').click();await other.locator('#field-name').fill('丙的另页修改');
      await button(other,'更新当前记录').click();await other.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
      const concurrent=await snapshot(other);await button(review,'确认修改').click();
      await review.getByRole('alert').filter({hasText:'工作区已变化'}).waitFor();assert.equal(await f.locator('#field-description').inputValue(),'过期预览保留');
      assert.deepEqual(await snapshot(other),concurrent);await screenshot(choicesPage,'stale-preview.png');await other.close();
      console.log('PASS stale preview rejected without overwriting other tab');
    }finally{await choicesContext.close();}
  }catch(error){await screenshot(page,'failure.png');throw error;}finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
