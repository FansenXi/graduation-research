'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const root=process.cwd(),evidence=process.env.MAILUO_BROWSER_EVIDENCE,baseProject=path.resolve(root,'..');
const letterPath=path.join(baseProject,'evidence/agentic-newton-reading-repair-20261203/牛顿致哈雷勘误.mlproj');
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
const principia='《原理》：写作与付印',principiaId='layer:principia';
function recordByName(workspace,name){return workspace.records.find(record=>record.fields?.name===name);}
function displayFor(workspace,recordId){return workspace.views[0].authoredDisplay.nodeDisplays.find(display=>display.entityId===recordId);}
function layerVisible(workspace,layerId){return workspace.views[0].authoredDisplay.layers.find(layer=>layer.id===layerId)?.visible;}
async function waitForSnapshot(authority,sessionId,clientId,predicate,label){
  const deadline=Date.now()+15000;let current;
  while(Date.now()<deadline){
    current=await authority.snapshot(sessionId,clientId);
    if(predicate(current))return current;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error(`${label}: ${JSON.stringify({revision:current?.revision,canUndo:current?.canUndo,names:current?.workspace.records.map(record=>record.fields?.name)})}`);
}
async function pick(page,entityId){
  await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.entityId===id&&node.screen.inFront&&node.frame?.visible),entityId);
  const node=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(node=>node.entityId===id&&node.screen.inFront&&node.frame?.visible),entityId);
  const box=await page.locator('.spatial-canvas-host canvas').boundingBox();
  await page.mouse.click(box.x+node.screen.x,box.y+node.screen.y);
}
async function blankPoint(page){
  const box=await page.locator('.spatial-canvas-host canvas').boundingBox();
  for(let y=40;y<box.height-40;y+=18){
    for(let x=40;x<box.width-40;x+=18){
      const hit=await page.evaluate(({x,y})=>window.__spatialDebug.hitAt?.(x,y),{x,y});
      if(hit&&!hit.renderId&&!hit.blocked&&hit.lines.length===0)return {x,y};
    }
  }
  return null;
}
async function main(){
  const {LocalProjectAuthority}=await import(pathToFileURL(root+'/tools/local-project-authority.mjs').href);
  const {createProjectServer}=await import(pathToFileURL(root+'/tools/local-project-server.mjs').href);
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'mailuo-layer-create-')),authority=new LocalProjectAuthority(directory);
  const opened=await authority.open(await fs.readFile(letterPath));
  const {sessionId,clientId}=opened;
  const server=await createProjectServer({root:directory,site:path.join(root,'apps/web-react/dist'),token:crypto.randomBytes(32).toString('hex')});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=`http://127.0.0.1:${server.address().port}/`;
  const browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader'],...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    if(evidence)await fs.mkdir(evidence,{recursive:true});
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'}),page=await context.newPage();
    page.setDefaultTimeout(25000);
    const logs=[];page.on('console',message=>logs.push(message.text()));
    try{
      const before=await authority.snapshot(sessionId,clientId);
      assert.equal(layerVisible(before.workspace,principiaId),false,'principia starts persistently hidden');
      await page.goto(address+`?project-session=${sessionId}`);
      await page.locator('.spatial-canvas-host canvas').waitFor();
      await page.waitForTimeout(3500);
      await pick(page,'r:newton-halley-1686-10-18');
      await page.getByRole('region',{name:'记录内容'}).waitFor();
      await page.getByRole('group',{name:'层间导航'}).getByRole('button',{name:/^前往 《原理》/}).click();
      await page.waitForFunction(()=>document.body.innerText.includes('显示所在图层：《原理》：写作与付印'));
      await page.waitForTimeout(900);
      const revealedLayer=await authority.snapshot(sessionId,clientId);
      assert.equal(layerVisible(revealedLayer.workspace,principiaId),false,'navigation reveal does not write visibility');

      const cardButton=page.getByRole('button',{name:`在「${principia}」新建对象`});
      assert.equal(await cardButton.isEnabled(),true,'card create is enabled on the temporarily revealed layer');
      await cardButton.click();
      const nameBox=page.locator('#field-name');
      await nameBox.waitFor();
      const commitButton=button(page,'创建新记录');
      assert.equal(await commitButton.isEnabled(),true,'record commit is enabled on the temporarily revealed layer');
      const cardName='临时显示层卡片新建';
      await nameBox.fill(cardName);
      await commitButton.click();
      const afterCard=await waitForSnapshot(authority,sessionId,clientId,state=>!!recordByName(state.workspace,cardName),'card create');
      assert.equal(afterCard.revision,before.revision+1,'card create adds one history revision');
      const cardRecord=recordByName(afterCard.workspace,cardName),cardDisplay=displayFor(afterCard.workspace,cardRecord.id);
      assert.equal(cardDisplay.layerId,principiaId,'card-created display belongs to the revealed layer');
      assert.equal(layerVisible(afterCard.workspace,principiaId),false,'card create keeps the layer persistently hidden');
      assert.equal(afterCard.canUndo,true);
      if(evidence)await page.screenshot({path:path.join(evidence,'card-create-1440.png')});
      await button(page,'撤销').click();
      const cardUndone=await waitForSnapshot(authority,sessionId,clientId,state=>!recordByName(state.workspace,cardName),'card undo');
      assert.equal(cardUndone.revision,afterCard.revision+1,'card create is undone by one history step');
      assert.equal(layerVisible(cardUndone.workspace,principiaId),false,'undo does not change visibility');

      await button(page,'画布建点').click();
      await page.locator('.canvas-create-hint').waitFor();
      const blank=await blankPoint(page);
      assert.ok(blank,'found a truly blank point on the revealed layer');
      const box=await page.locator('.spatial-canvas-host canvas').boundingBox();
      await page.mouse.click(box.x+blank.x,box.y+blank.y);
      const editor=page.locator('.canvas-node-name-editor');
      await editor.waitFor();
      const canvasName='临时显示层画布新建';
      await editor.getByRole('textbox',{name:'节点名称'}).fill(canvasName);
      await editor.getByRole('button',{name:'创建'}).click();
      await editor.waitFor({state:'hidden'});
      const afterCanvas=await waitForSnapshot(authority,sessionId,clientId,state=>!!recordByName(state.workspace,canvasName),'canvas create');
      assert.equal(afterCanvas.revision,cardUndone.revision+1,'canvas create adds one history revision');
      const canvasRecord=recordByName(afterCanvas.workspace,canvasName),canvasDisplay=displayFor(afterCanvas.workspace,canvasRecord.id);
      assert.equal(canvasDisplay.layerId,principiaId,'canvas-created display belongs to the revealed layer');
      assert.equal(layerVisible(afterCanvas.workspace,principiaId),false,'canvas create keeps the layer persistently hidden');
      assert.equal(afterCanvas.canUndo,true);
      if(evidence)await page.screenshot({path:path.join(evidence,'canvas-create-1440.png')});
      await button(page,'撤销').click();
      const canvasUndone=await waitForSnapshot(authority,sessionId,clientId,state=>!recordByName(state.workspace,canvasName),'canvas undo');
      assert.equal(canvasUndone.revision,afterCanvas.revision+1,'canvas create is undone by one history step');
      assert.equal(layerVisible(canvasUndone.workspace,principiaId),false,'undo keeps the layer hidden');
      console.log('PASS layer-create-revealed',JSON.stringify({before:before.revision,afterCard:afterCard.revision,cardUndone:cardUndone.revision,afterCanvas:afterCanvas.revision,canvasUndone:canvasUndone.revision}));
    }catch(error){
      if(evidence)await page.screenshot({path:path.join(evidence,'failure-1440.png')}).catch(()=>{});
      throw new Error(`${error.message}\nLOGS ${JSON.stringify(logs.slice(-12))}`);
    }
  }finally{
    await browser.close().catch(()=>{});
    await new Promise(resolve=>server.close(resolve));
    await fs.rm(directory,{recursive:true,force:true}).catch(()=>{});
  }
}
main().catch(error=>{console.error(error);process.exit(1);});
