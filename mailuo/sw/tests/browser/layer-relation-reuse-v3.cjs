'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright-core');
const root=process.cwd(),evidence=process.env.MAILUO_BROWSER_EVIDENCE,baseline=process.env.REUSE_BASELINE==='1';
if(!evidence)throw Error('MAILUO_BROWSER_EVIDENCE required');
async function run(){
 await fs.mkdir(evidence,{recursive:true});
 const {LocalProjectAuthority}=await import(pathToFileURL(root+'/tools/local-project-authority.mjs').href);
 const {createProjectServer}=await import(pathToFileURL(root+'/tools/local-project-server.mjs').href);
 const codec=await import(pathToFileURL(root+'/dist/project-files/src/index.js').href);
 const base=JSON.parse(await fs.readFile('tests/fixtures/authored-view-two-layers.json','utf8'));
 base.formatVersion='0.5.3';base.exchange={format:'mailuo-exchange',version:1};base.views.pop();
 // Second layer has both participants, with a third role for the first participant.
 const variant=structuredClone(base),config=variant.views[0].authoredDisplay;
 config.relationDisplays=config.relationDisplays.filter(d=>d.layerId!=='layer:people');
 const ambiguous=structuredClone(variant),ac=ambiguous.views[0].authoredDisplay;
 ac.nodeDisplays.push({...ac.nodeDisplays.find(n=>n.id==='node:a:people'),id:'node:a:duplicate'});
 ac.nodeDisplays=ac.nodeDisplays.filter(n=>n.id!=='node:b:people');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mailuo-reuse-')),authority=new LocalProjectAuthority(dir);
 async function makeSession(raw){const bytes=await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(raw)),{name:'关系复用测试',sourceName:'reuse.json'});return authority.open(Buffer.from(bytes));}
 const semanticBytes=await fs.readFile('../evidence/semantic-editor/semantic-demo.mlproj'),form=structuredClone((await codec.decodeProject(semanticBytes)).workspace),fc=form.views[0].authoredDisplay;
 fc.relationDisplays=fc.relationDisplays.filter(d=>d.layerId!=='layer:people');fc.nodeDisplays.push({...fc.nodeDisplays.find(n=>n.id==='node:a:people'),id:'node:a:duplicate'});fc.nodeDisplays=fc.nodeDisplays.filter(n=>n.id!=='node:b:people');
 const sessions={unique:await makeSession(variant),ambiguous:await makeSession(ambiguous),semantic:await authority.open(semanticBytes),form:await makeSession(form)};
 const server=await createProjectServer({root:dir,site:process.env.MAILUO_SERVICE_SITE||path.join(root,'apps/web-react/dist'),token:crypto.randomBytes(32).toString('hex')});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE||'/usr/bin/chromium',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 async function enter(name){const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});page.setDefaultTimeout(20000);await page.goto(`http://127.0.0.1:${server.address().port}/?project-session=${sessions[name].sessionId}`);await page.locator('.spatial-canvas-host canvas').waitFor();await page.getByRole('button',{name:'编辑图层',exact:true}).click();const panel=page.getByRole('complementary',{name:'图层编辑器'});await panel.getByLabel('正在编辑的图层').selectOption('layer:people');await panel.getByLabel('引用已有关系',{exact:true}).selectOption('relation:letter');await panel.getByRole('button',{name:'添加连线',exact:true}).scrollIntoViewIfNeeded();return {page,panel};}
 async function snapshot(session){return (await authority.snapshot(session.sessionId,session.clientId)).workspace;}
 // Each fixture has zero or one line on the selected layer. The service may
 // have committed before the response reaches the browser. Observe the row
 // changing first, then independently check the stored branches.
 async function afterLineChange(panel,session,present){
  await panel.getByRole('button',{name:'移除显示',exact:true}).waitFor({state:present?'visible':'detached'});
  return snapshot(session);
 }
 try{
  const {page,panel}=await enter('unique');const submit=panel.getByRole('button',{name:'添加连线',exact:true});await page.screenshot({path:path.join(evidence,baseline?'baseline-unique.png':'fixed-unique.png')});
  if(baseline){assert.equal(await submit.isDisabled(),true);assert.equal(await panel.getByLabel('发件人 · 甲').inputValue(),'');console.log('PASS baseline: existing nodes left blank and action disabled');await page.close();return;}
  assert.equal(await panel.getByLabel('发件人 · 甲').inputValue(),'node:a:people');assert.equal(await panel.getByLabel('收件人 · 乙').inputValue(),'node:b:people');assert.equal(await panel.getByLabel('作者 · 甲').inputValue(),'node:a:people');assert.equal(await submit.isEnabled(),true);
  await panel.getByLabel('发件人 · 甲').selectOption('');assert.equal(await panel.getByLabel('发件人 · 甲').inputValue(),'');await panel.getByLabel('收件人 · 乙').selectOption('');await panel.getByLabel('作者 · 甲').selectOption('');assert.equal(await submit.isDisabled(),true);await panel.getByText('请至少选择一个角色的节点显示。').waitFor();await panel.getByLabel('发件人 · 甲').selectOption('node:a:people');await panel.getByLabel('收件人 · 乙').selectOption('node:b:people');await panel.getByLabel('作者 · 甲').selectOption('node:a:people');
  const before=await snapshot(sessions.unique);await submit.click();
  const after=await afterLineChange(panel,sessions.unique,true);
  const added=after.views[0].authoredDisplay.relationDisplays.find(d=>!before.views[0].authoredDisplay.relationDisplays.some(x=>x.id===d.id));assert.ok(added);assert.deepEqual(added.branches.map(b=>[b.role,b.nodeDisplayId]),[['sender','node:a:people'],['recipient','node:b:people'],['author','node:a:people']]);assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.records,before.records);await page.screenshot({path:path.join(evidence,'fixed-added.png')});await page.close();
  const a=await enter('ambiguous'),p=a.panel,button=p.getByRole('button',{name:'添加连线',exact:true});assert.equal(await button.isDisabled(),true);const missing=p.getByRole('group',{name:'收件人 · 乙',exact:true});
  for(const name of ['发件人 · 甲','作者 · 甲']){
    const options=p.getByLabel(name).locator('option:enabled');assert.equal(await options.count(),3);
    assert.match(await p.getByLabel(name).locator('option:checked').innerText(),/请选择/);
  }
  await missing.getByRole('button',{name:'引用到本层',exact:true}).waitFor();await a.page.screenshot({path:path.join(evidence,'fixed-unresolved.png')});
  await p.getByLabel('发件人 · 甲').selectOption('node:a:duplicate');await missing.getByRole('button',{name:'暂不显示',exact:true}).click();assert.equal(await button.isDisabled(),true);await p.getByLabel('作者 · 甲').selectOption('');assert.equal(await button.isEnabled(),true);await p.getByLabel('引用已有记录',{exact:true}).selectOption('person:b');await p.getByRole('button',{name:'添加节点',exact:true}).click();await p.getByLabel('收件人 · 乙').locator('option').filter({hasText:'人物 · 乙'}).waitFor({state:'attached'});assert.equal(await p.getByLabel('收件人 · 乙').inputValue(),'','explicit omission survives a new unique match');const beforePartial=await snapshot(sessions.ambiguous);await button.click();
  const partial=await afterLineChange(p,sessions.ambiguous,true);
  const branch=partial.views[0].authoredDisplay.relationDisplays.find(d=>!beforePartial.views[0].authoredDisplay.relationDisplays.some(x=>x.id===d.id));assert.deepEqual(branch.branches.map(b=>[b.role,b.nodeDisplayId]),[['sender','node:a:duplicate']]);assert.deepEqual(partial.relations,beforePartial.relations);await a.page.screenshot({path:path.join(evidence,'fixed-partial.png')});await a.page.close();
  const sem=await enter('semantic'),sp=sem.panel,s0=await snapshot(sessions.semantic);
  await sp.getByRole('button',{name:'移除显示',exact:true}).click();
  const removed=await afterLineChange(sp,sessions.semantic,false);
  assert.equal(removed.views[0].authoredDisplay.relationDisplays.length,s0.views[0].authoredDisplay.relationDisplays.length-1);
  const semanticSubmit=sp.getByRole('button',{name:'添加连线',exact:true});
  assert.equal(await semanticSubmit.isEnabled(),true);
  await semanticSubmit.click();
  const restored=await afterLineChange(sp,sessions.semantic,true);
  const sd=restored.views[0].authoredDisplay.relationDisplays.find(d=>!removed.views[0].authoredDisplay.relationDisplays.some(x=>x.id===d.id));
  assert.equal(sd.branches.length,6);
  assert.equal(new Set(sd.branches.map(b=>b.semanticId)).size,3);
  assert.deepEqual(restored.relations,s0.relations);
  assert.equal(sd.mailuoVisibleSemanticIds,undefined,'default follows all future judgments');
  await sp.getByRole('button',{name:'移除显示',exact:true}).click();
  const beforePinned=await afterLineChange(sp,sessions.semantic,false);
  await sp.getByLabel('引用已有关系',{exact:true}).selectOption('relation:letter');
  await sp.getByRole('button',{name:'选择本处显示的判断'}).click();
  const chooser=sem.page.getByRole('dialog',{name:'选择本处显示的判断'});
  const checks=chooser.getByRole('checkbox');assert.equal(await checks.count(),3);
  await checks.nth(1).uncheck();await checks.nth(2).uncheck();
  await chooser.getByRole('button',{name:'应用',exact:true}).click();
  await sp.getByText('仅所选 1 / 3').waitFor();
  await semanticSubmit.click();
  const pinned=await afterLineChange(sp,sessions.semantic,true);
  const pd=pinned.views[0].authoredDisplay.relationDisplays.find(d=>!beforePinned.views[0].authoredDisplay.relationDisplays.some(x=>x.id===d.id));
  assert.deepEqual(pd.mailuoVisibleSemanticIds,[s0.relations.find(r=>r.id===pd.relationId).mailuoSemantics.items[0].id]);
  assert.deepEqual(pinned.relations,s0.relations);assert.deepEqual(pinned.sources,s0.sources);assert.deepEqual(pinned.citations,s0.citations);
  assert.deepEqual(pinned.views[0].authoredDisplay.relationDisplays.filter(d=>d.id!==pd.id),beforePinned.views[0].authoredDisplay.relationDisplays);
  await sem.page.screenshot({path:path.join(evidence,'fixed-multi-semantic.png')});
  await sem.page.close();
  const fp=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});fp.setDefaultTimeout(20000);await fp.goto(`http://127.0.0.1:${server.address().port}/?project-session=${sessions.form.sessionId}`);await fp.locator('.spatial-canvas-host canvas').waitFor();const {chooseCommand}=await import('./authoring/menus.mjs');
  await chooseCommand(name=>fp.getByRole('button',{name,exact:true}),'关系','新建关系');
  const f=fp.getByRole('complementary',{name:'研究编辑器'});await f.getByLabel('新内容所属图层').selectOption('layer:people');await f.getByLabel('关系类型').selectOption('fixture.correspondence');await f.getByLabel('选择发信人记录').selectOption('person:a');await f.getByLabel('选择收信人记录').selectOption('person:b');await f.getByRole('button',{name:'建立关系',exact:true}).click();const choice=fp.getByRole('dialog',{name:'选择关系'});await choice.waitFor();await choice.getByText('收信人「陈冬」不在目标图层，请先添加显示。').waitFor();const ref=choice.getByRole('button',{name:'引用已有关系',exact:true});assert.equal(await ref.isDisabled(),true);await choice.getByLabel('发信人「叶宁」的显示位置').selectOption('node:a:duplicate');assert.equal(await ref.isDisabled(),true);await fp.screenshot({path:path.join(evidence,'fixed-form-unresolved.png')});await fp.close();
  console.log('PASS unique matches, ambiguous and missing roles, explicit omissions, multi-role, multi-semantic, form readiness and unchanged relation data');
 }finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
run().catch(e=>{console.error(e);process.exitCode=1});
