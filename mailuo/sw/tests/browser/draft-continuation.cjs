'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const root=process.cwd(),evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const fixture=path.resolve(root,'../evidence/agentic-newton-reading-repair-20261203/牛顿致哈雷勘误.mlproj');
const recordId='r:newton-halley-1686-10-18';
const overview='display:overview:errata-letter-1686',principia='display:principia:errata-letter-1686';
const originalName='牛顿致哈雷：传递《原理》勘误';
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
async function prepareSession(tag){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),`mailuo-draft-${tag}-`));
  const {LocalProjectAuthority}=await import(pathToFileURL(root+'/tools/local-project-authority.mjs').href);
  const authority=new LocalProjectAuthority(dir),opened=await authority.open(await fs.readFile(fixture));
  const {sessionId,clientId}=opened;
  const publish=(revision,action)=>authority.commit(sessionId,clientId,{expectedRevision:revision,requestId:crypto.randomUUID(),action});
  const positioned=await publish(0,{kind:'edit',operations:[{type:'view.edit',viewId:'view:network',operations:[{type:'node-displays.position',layerId:'layer:overview',items:[{id:overview,position:{x:35,y:0}}]}]}]});
  const record=positioned.workspace.records.find(item=>item.id===recordId);
  await publish(1,{kind:'edit',operations:[{type:'record.upsert',expectedRevision:record.revision??0,value:{...record,fields:{...record.fields,name:originalName+'（临时修改）'}}}]});
  await publish(2,{kind:'undo'});
  return {dir,sessionId};
}
async function readState(dir,sessionId){
  const {createNodeWorkspaceHistoryStore}=await import(pathToFileURL(root+'/tools/workspace-history-node-store.mjs').href);
  const store=createNodeWorkspaceHistoryStore(path.join(dir,sessionId,'history'));
  const {record,inspection}=await store.inspect(),state=JSON.parse(record.serialized).state;
  const rec=state.workspace.records.find(item=>item.id===recordId);
  const view=state.workspace.views.find(item=>item.id==='view:network');
  const displays=view?.authoredDisplay?.nodeDisplays??[];
  return {revision:inspection.revision,past:state.past?.length??-1,future:state.future?.length??-1,name:rec?.fields?.name,revisionId:rec?.revision,
    overview:displays.find(item=>item.id===overview)?.position??null,principia:displays.find(item=>item.id===principia)?.position??null};
}
async function clickNode(page,layerId){
  const box=await page.locator('.spatial-canvas-host canvas').boundingBox();
  const {width,height}=box;
  await page.waitForFunction(({recordId,layerId,width,height})=>window.__spatialDebug?.diagnose()?.nodes.some(n=>n.entityId===recordId&&n.layerId===layerId&&n.frame?.visible&&n.screen?.inFront&&n.screen.x>40&&n.screen.x<width-40&&n.screen.y>140&&n.screen.y<height-40),{recordId,layerId,width,height});
  const node=await page.evaluate(({recordId,layerId,width,height})=>window.__spatialDebug.diagnose().nodes.find(n=>n.entityId===recordId&&n.layerId===layerId&&n.frame?.visible&&n.screen?.inFront&&n.screen.x>40&&n.screen.x<width-40&&n.screen.y>140&&n.screen.y<height-40),{recordId,layerId,width,height});
  await page.mouse.click(box.x+node.screen.x,box.y+node.screen.y);
}
async function selectFromLayer(page,layerName){
  const region=await openLayer(page,layerName);
  await region.getByRole('button',{name:/牛顿致哈雷：传递《原理》勘误/}).first().click();
  await page.waitForTimeout(800);
}
async function openLayer(page,name){
  const toggle=page.getByRole('button',{name:new RegExp(`^(查看|收起)「${name}」的节点和关系$`)});
  if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
  const region=page.getByRole('region',{name:`「${name}」的节点和关系`});
  await region.waitFor();
  return region;
}
async function boot(browser,tag){
  const {dir:directory,sessionId}=await prepareSession(tag);
  const {createProjectServer}=await import(pathToFileURL(root+'/tools/local-project-server.mjs').href);
  const server=await createProjectServer({root:directory,site:path.join(root,'apps/web-react/dist'),token:crypto.randomBytes(32).toString('hex')});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=`http://127.0.0.1:${server.address().port}/`;
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  const page=await context.newPage();
  page.setDefaultTimeout(25000);
  await page.goto(address+`?project-session=${sessionId}`);
  await page.locator('.spatial-canvas-host canvas').waitFor();
  await page.waitForTimeout(3500);
  return {directory,sessionId,server,context,page};
}
async function closeBoot(booted){
  await booted.context.close();booted.server.closeAllConnections();await new Promise(resolve=>booted.server.close(resolve));
}
async function nameScenario(browser){
  const run=await boot(browser,'name'),{page,directory,sessionId}=run;
  try{
    await selectFromLayer(page,'开卷导览');
    const initial=await readState(directory,sessionId);
    assert.equal(initial.revision,3);assert.equal(initial.past,1);assert.equal(initial.future,1);assert.equal(initial.name,originalName);
    await button(page,'编辑记录').click();
    const nameInput=page.locator('label.field').filter({hasText:'名称'}).locator('input').first();
    await nameInput.waitFor();
    assert.equal(await nameInput.inputValue(),originalName);
    await nameInput.fill('   ');
    await page.getByText('有尚未生效的输入').waitFor();
    const blank=await readState(directory,sessionId);
    assert.deepEqual(blank,initial,'invalid required name does not reach the service');
    await button(page,'选择「《原理》：写作与付印」').click();
    await page.waitForTimeout(900);
    assert.equal(await page.getByRole('dialog').count(),0,'layer switch in record mode must not ask to discard');
    await button(page,'选择「开卷导览」').click();
    await page.waitForTimeout(900);
    if(!await nameInput.isVisible().catch(()=>false))await button(page,'编辑记录').click();
    await nameInput.waitFor();
    assert.equal(await nameInput.inputValue(),'   ','unsaved required-field text survives the layer round trip');
    await page.getByText('有尚未生效的输入').waitFor();
    const returned=await readState(directory,sessionId);
    assert.deepEqual(returned,initial,'the round trip neither commits nor discards the draft');
    if(evidence)await page.screenshot({path:path.join(evidence,'draft-name-spaces-1440.png')});
    await nameInput.fill('牛顿致哈雷：传递《原理》勘误（续）');
    const deadline=Date.now()+30000;
    let committed;
    while(Date.now()<deadline){
      committed=await readState(directory,sessionId);
      if(committed.revision===4)break;
      await page.waitForTimeout(200);
    }
    if(committed.revision!==4)console.log('DRAFT_STATUS',JSON.stringify(await page.locator('[role=status]').allInnerTexts()),'INPUT',await nameInput.inputValue());
    assert.equal(committed.revision,4,'valid required name commits exactly once');
    assert.equal(committed.name,'牛顿致哈雷：传递《原理》勘误（续）');
    assert.equal(committed.past,2);assert.equal(committed.future,0);
    assert.equal(committed.overview?committed.overview.x:35,35);
    if(evidence)await page.screenshot({path:path.join(evidence,'draft-name-continued-1440.png')});
    console.log('PASS required-name draft survives layer round trip and commits once',JSON.stringify({initial,blank,returned,committed}));
    return {initial,blank,returned,committed};
  }finally{await closeBoot(run);}
}
async function positionScenario(browser){
  const run=await boot(browser,'position'),{page,directory,sessionId}=run;
  try{
    await button(page,'选择「开卷导览」').click();
    await page.waitForTimeout(1500);
    await clickNode(page,'layer:overview');
    await page.getByRole('region',{name:'记录内容'}).waitFor();
    const initial=await readState(directory,sessionId);
    assert.equal(initial.revision,3);assert.equal(initial.past,1);assert.equal(initial.future,1);
    assert.deepEqual(initial.overview,{x:35,y:0});
    assert.equal(initial.principia,null);
    await button(page,'移动此节点显示').click();
    const x=page.locator('label.field').filter({hasText:'横坐标'}).locator('input').first();
    const y=page.locator('label.field').filter({hasText:'纵坐标'}).locator('input').first();
    await x.waitFor();
    assert.equal(await x.inputValue(),'35');
    await x.fill('');await y.fill('73');
    await page.getByText('当前输入尚未生效').waitFor();
    await page.waitForTimeout(900);
    const incomplete=await readState(directory,sessionId);
    assert.deepEqual(incomplete,initial,'incomplete coordinate pair stays local');

    await button(page,'选择「《原理》：写作与付印」').click();
    await page.waitForTimeout(1500);
    await clickNode(page,'layer:principia');
    await button(page,'移动此节点显示').click();
    await page.getByText(/自动布局/).waitFor();
    assert.equal(await x.inputValue(),'');
    assert.equal(await y.inputValue(),'');
    const atTarget=await readState(directory,sessionId);
    assert.deepEqual(atTarget,initial,'visiting the destination display does not publish or change coordinates');

    await button(page,'选择「开卷导览」').click();
    await page.waitForTimeout(700);
    await page.getByRole('button',{name:'查看输入'}).first().click();
    await page.getByText('当前视图中的位置').waitFor();
    await page.getByText(/已固定/).waitFor();
    assert.equal(await x.inputValue(),'');
    assert.equal(await y.inputValue(),'73');
    const back=await readState(directory,sessionId);
    assert.deepEqual(back,initial,'return restores the incomplete draft without publishing');
    assert.equal(await x.isVisible(),true,'restored x input is visible');
    assert.equal(await y.isVisible(),true,'restored y input is visible');
    await x.scrollIntoViewIfNeeded();
    if(evidence)await page.screenshot({path:path.join(evidence,'draft-position-return-1440.png')});
    await x.fill('12');
    const deadline=Date.now()+30000;
    let published;
    while(Date.now()<deadline){
      published=await readState(directory,sessionId);
      if(published.revision===4)break;
      await page.waitForTimeout(200);
    }
    assert.equal(published.revision,4,'completing the pair publishes once');
    assert.deepEqual(published.overview,{x:12,y:73});
    assert.equal(published.principia,null,'the destination display keeps its own coordinates');
    assert.equal(published.past,2);assert.equal(published.future,0);
    if(evidence)await page.screenshot({path:path.join(evidence,'draft-position-continued-1440.png')});
    console.log('PASS incomplete coordinate draft survives display switch and publishes once',JSON.stringify({initial,incomplete,atTarget,back,published}));
    return {initial,incomplete,atTarget,back,published};
  }finally{await closeBoot(run);}
}
async function main(){
  if(evidence)await fs.mkdir(evidence,{recursive:true});
  const browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader'],...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const name=await nameScenario(browser);
    const position=await positionScenario(browser);
    console.log('RESULT '+JSON.stringify({name,position}));
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
