'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const root=process.cwd(),evidence=process.env.MAILUO_BROWSER_EVIDENCE,baseProject=path.resolve(root,'..');
const letterPath=path.join(baseProject,'evidence/agentic-newton-letter-20261203/牛顿项目_盲编验收副本.mlproj');
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
async function pick(page,id){
  await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.some(n=>n.entityId===id&&n.screen.inFront&&n.frame?.visible),id);
  const node=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.entityId===id&&n.screen.inFront&&n.frame?.visible),id);
  const box=await page.locator('.spatial-canvas-host canvas').boundingBox();
  await page.mouse.click(box.x+node.screen.x,box.y+node.screen.y);
}
async function probe(page,accept){
  const box=await page.locator('.spatial-canvas-host canvas').boundingBox();
  for(let y=40;y<box.height-40;y+=18){
    for(let x=40;x<box.width-40;x+=18){
      const hit=await page.evaluate(({x,y})=>window.__spatialDebug.hitAt?.(x,y),{x,y});
      if(hit&&accept(hit))return {x,y,hit};
    }
  }
  return null;
}
async function main(){
  const {LocalProjectAuthority}=await import(pathToFileURL(root+'/tools/local-project-authority.mjs').href);
  const {createProjectServer}=await import(pathToFileURL(root+'/tools/local-project-server.mjs').href);
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'mailuo-focus-round2-')),authority=new LocalProjectAuthority(directory);
  const letter=await authority.open(await fs.readFile(letterPath));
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
      await page.goto(address+`?project-session=${letter.sessionId}`);
      await page.locator('.spatial-canvas-host canvas').waitFor();
      await page.waitForTimeout(3500);
      const principia='《原理》：写作与付印',principiaId='layer:principia';
      // The layer is persisted hidden; the route must reveal it without writing visibility.
      assert.equal(await page.getByRole('button',{name:`显示「${principia}」`}).count(),1,'principia starts hidden');
      await pick(page,'r:newton-halley-1687');
      await page.getByRole('region',{name:'记录内容'}).waitFor();
      const farLabels=await page.locator('[data-authored-edge-label]').count();
      assert.ok(farLabels<20,`far view keeps only the selected branch role labels, got ${farLabels}`);
      if(evidence)await page.screenshot({path:path.join(evidence,'round2-before-1440.png')});

      const route=page.getByRole('group',{name:'层间导航'}).getByRole('button',{name:/^前往 《原理》/});
      await route.waitFor();
      await route.click();
      await page.waitForFunction(()=>document.body.innerText.includes('显示所在图层：《原理》：写作与付印'));
      await page.waitForTimeout(900);
      assert.equal(await button(page,`选择「${principia}」`).getAttribute('aria-pressed'),'true');
      const createButton=page.getByRole('button',{name:`在「${principia}」新建对象`});
      assert.equal(await createButton.isEnabled(),true,'a temporarily revealed focus layer can create records');
      const weights=Object.fromEntries((await page.evaluate(()=>window.__spatialDebug.diagnose())).layerWeights);
      assert.ok((weights[principiaId]??0)>0.95,'revealed focus layer becomes the main layer');
      assert.ok(Object.entries(weights).some(([id,value])=>id!==principiaId&&value>0.2&&value<0.4),'other visible layers stay dimmed');
      if(evidence)await page.screenshot({path:path.join(evidence,'round2-focus-1440.png')});

      // Fit all layers into one view so the dimmed background is actually on screen.
      await page.evaluate(()=>window.__spatialDebug.actions.fitMacro());
      await page.waitForTimeout(900);
      if(evidence)await page.screenshot({path:path.join(evidence,'round2-mixed-1440.png')});
      // A background primitive under the pointer must be inert and must not fall through to creation.
      const dim=await page.evaluate(focus=>{
        const d=window.__spatialDebug.diagnose();
        return d.nodes.find(n=>n.layerId!==focus&&n.frame?.visible&&n.screen.inFront&&!n.frame?.relationEndpoint&&n.screen.x>40&&n.screen.y>40);
      },principiaId);
      if(!dim){
        const debug=await page.evaluate(()=>{const d=window.__spatialDebug.diagnose();return {weights:d.layerWeights,nodes:d.nodes.filter(n=>n.frame?.visible).map(n=>({layerId:n.layerId,screen:n.screen,label:n.labelVisible}))};});
        throw new Error('no dimmed background node: '+JSON.stringify(debug));
      }
      const box=await page.locator('.spatial-canvas-host canvas').boundingBox();
      const beforeNodes=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.map(n=>n.renderId));
      const nodesBefore=beforeNodes.length;
      await button(page,'画布建点').click();
      await page.locator('.canvas-create-hint').waitFor();
      await page.mouse.click(box.x+dim.screen.x,box.y+dim.screen.y);
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.canvas-node-name-editor').count(),0,'background node click does not create');
      assert.equal(await page.locator('.canvas-create-hint').count(),1,'background node click keeps blank creation armed');

      const onLine=await probe(page,hit=>hit.lines.length>0&&hit.focusedLines.length===0&&!hit.renderId);
      assert.ok(onLine,'found a background relation-line point');
      await page.mouse.click(box.x+onLine.x,box.y+onLine.y);
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.canvas-node-name-editor').count(),0,'background line click does not fall through');
      assert.equal(await page.locator('.canvas-create-hint').count(),1,'background line click keeps blank creation armed');

      const blank=await probe(page,hit=>!hit.renderId&&!hit.blocked&&hit.lines.length===0);
      assert.ok(blank,'found a truly blank canvas point');
      await page.mouse.click(box.x+blank.x,box.y+blank.y);
      const editor=page.locator('.canvas-node-name-editor');
      await editor.waitFor();
      await editor.getByRole('textbox',{name:'节点名称'}).fill('焦点层空白建点');
      await editor.getByRole('button',{name:'创建'}).click();
      await page.waitForTimeout(2000);
      if(await editor.count()){
        console.log('EDITOR_STATE',JSON.stringify(await editor.innerText()),'STATUS',JSON.stringify((await page.locator('[role=status]').allInnerTexts()).slice(-3)));
      }
      await editor.waitFor({state:'hidden'});
      await page.waitForTimeout(1200);
      const afterCreate=await page.evaluate(()=>window.__spatialDebug.diagnose());
      assert.equal(afterCreate.nodes.length,nodesBefore+1,'a truly blank point creates one node');
      const created=await page.evaluate(before=>{
        const d=window.__spatialDebug.diagnose();
        const known=new Set(before);
        return d.nodes.find(node=>!known.has(node.renderId));
      },beforeNodes);
      assert.equal(created.layerId,principiaId,'the blank-created node lands on the revealed focus layer');
      if(evidence)await page.screenshot({path:path.join(evidence,'round2-created-1440.png')});
      await page.keyboard.press('Escape');

      await page.getByRole('button',{name:'返回上一视点'}).click();
      await page.waitForFunction(()=>document.body.innerText.includes('显示所在图层：开卷导览'));
      await page.waitForTimeout(700);
      const returnWeights=Object.fromEntries((await page.evaluate(()=>window.__spatialDebug.diagnose())).layerWeights);
      assert.ok((returnWeights['layer:overview']??0)>0.95,'return restores the overview focus');
      assert.equal(await page.getByRole('button',{name:`显示「${principia}」`}).count(),1,'return does not persist the temporary reveal');
      await page.evaluate(()=>window.__spatialDebug.actions.zoomTo(1.1));
      await page.waitForTimeout(600);
      const nearLabels=await page.locator('[data-authored-edge-label]').count();
      assert.ok(nearLabels>farLabels,`near view restores more role labels (${farLabels} -> ${nearLabels})`);
      if(evidence)await page.screenshot({path:path.join(evidence,'round2-near-1440.png')});

      // A canvas naming draft on the visible overview must survive a refused search into a hidden layer.
      await page.keyboard.press('Escape');
      await button(page,'画布建点').click();
      await page.locator('.canvas-create-hint').waitFor();
      const draftPoint=await probe(page,hit=>!hit.renderId&&!hit.blocked&&hit.lines.length===0);
      assert.ok(draftPoint,'found a blank point for the naming draft');
      await page.mouse.click(box.x+draftPoint.x,box.y+draftPoint.y);
      const nameEditor=page.locator('.canvas-node-name-editor');
      await nameEditor.waitFor();
      const nameInput=nameEditor.getByRole('textbox',{name:'节点名称'});
      await nameInput.fill('A层命名草稿');
      const searchInput=page.getByRole('textbox',{name:'搜索知识对象'});
      await searchInput.fill('沃利斯');
      const hiddenResult=page.locator('[role=region][aria-label=搜索结果] button').filter({hasText:'沃利斯'}).first();
      await hiddenResult.waitFor();
      assert.match(await hiddenResult.getAttribute('aria-label'),/已隐藏/);
      assert.match(await hiddenResult.innerText(),/临时查看/);
      const layerBeforeSearch=Object.fromEntries((await page.evaluate(()=>window.__spatialDebug.diagnose())).layerWeights);
      await hiddenResult.click();
      await page.waitForTimeout(600);
      const layerAfterSearch=Object.fromEntries((await page.evaluate(()=>window.__spatialDebug.diagnose())).layerWeights);
      assert.ok((layerAfterSearch['layer:overview']??0)>0.95,'a hidden search target is refused while a canvas naming draft is open');
      assert.equal(await nameInput.inputValue(),'A层命名草稿','the canvas naming draft survives the refused search');
      assert.match(await page.locator('[role=status]').allInnerTexts().then(items=>items.join(' ')),/请先完成当前的画布建点命名/,'the refusal is explained');
      await page.keyboard.press('Escape');
      await searchInput.fill('');
      const beforeDraft=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.map(n=>n.renderId));
      await nameInput.click();
      await page.keyboard.press('Enter');
      await nameEditor.waitFor({state:'hidden'});
      await page.waitForTimeout(1000);
      const draftCreated=await page.evaluate(before=>{
        const d=window.__spatialDebug.diagnose(),known=new Set(before);
        return d.nodes.find(node=>!known.has(node.renderId));
      },beforeDraft);
      assert.equal(draftCreated.layerId,'layer:overview','the surviving naming draft commits on its original overview layer');
      console.log(`PASS round2: farLabels=${farLabels} nearLabels=${nearLabels} hidden-layer-create=${created.layerId} draft-layer=${draftCreated.layerId}`);
    }finally{await context.close();}
  }finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
