'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const root=process.cwd(),evidence=process.env.MAILUO_BROWSER_EVIDENCE,baseProject=path.resolve(root,'..');
const letterPath=path.join(baseProject,'evidence/agentic-newton-letter-20261203/牛顿项目_盲编验收副本.mlproj');
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
async function pick(page,id){
  const box=await page.locator('.spatial-canvas-host canvas').boundingBox();
  // Fitting the graph keeps the intended target inside the canvas, rather than
  // sending an offscreen mouse click into the adjacent inspector.
  await page.evaluate(()=>window.__spatialDebug.actions.fitMacro());
  const point=await page.waitForFunction(({id,width,height})=>{
    const debug=window.__spatialDebug,d=debug?.diagnose();if(!d)return null;
    const focus=[...d.layerWeights].sort((a,b)=>b[1]-a[1])[0]?.[0];
    for(const node of d.nodes.filter(n=>n.entityId===id&&n.layerId===focus&&n.screen.inFront&&n.frame?.visible)){
      for(const [dx,dy] of [[0,0],[-4,0],[4,0],[0,-4],[0,4]]){
        const x=node.screen.x+dx,y=node.screen.y+dy;
        const canvas=document.querySelector('.spatial-canvas-host canvas'),rect=canvas.getBoundingClientRect();
        if(x>0&&x<width&&y>0&&y<height&&document.elementFromPoint(rect.left+x,rect.top+y)===canvas&&debug.hitAt(x,y)?.renderId===node.renderId)return {x,y,renderId:node.renderId};
      }
    }
    return null;
  },{id,width:box.width,height:box.height});
  const hit=await point.jsonValue();
  await page.mouse.click(box.x+hit.x,box.y+hit.y);
}
function focusOf(diagnose){
  const weights=Object.fromEntries(diagnose.layerWeights);
  return Object.entries(weights).sort((a,b)=>b[1]-a[1])[0]?.[0];
}
function weightMap(diagnose){return Object.fromEntries(diagnose.layerWeights);}
async function main(){
  const {LocalProjectAuthority}=await import(pathToFileURL(root+'/tools/local-project-authority.mjs').href);
  const {createProjectServer}=await import(pathToFileURL(root+'/tools/local-project-server.mjs').href);
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'mailuo-focus-layer-')),authority=new LocalProjectAuthority(directory);
  const letter=await authority.open(await fs.readFile(letterPath));
  const server=await createProjectServer({root:directory,site:path.join(root,'apps/web-react/dist'),token:crypto.randomBytes(32).toString('hex')});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=`http://127.0.0.1:${server.address().port}/`;
  const browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader'],...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    if(evidence)await fs.mkdir(evidence,{recursive:true});
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'}),page=await context.newPage();
    page.setDefaultTimeout(20000);
    try{
      await page.goto(address+`?project-session=${letter.sessionId}`);
      await page.locator('.spatial-canvas-host canvas').waitFor();
      const showPrincipia=page.getByRole('button',{name:'显示「《原理》：写作与付印」'});
      await showPrincipia.waitFor();
      await showPrincipia.click();
      await page.getByRole('button',{name:'隐藏「《原理》：写作与付印」'}).waitFor();
      await page.evaluate(()=>window.__spatialDebug.actions.fitMacro());
      await page.waitForTimeout(5000);
      const mixed=await page.evaluate(()=>{const d=window.__spatialDebug.diagnose();const weights=Object.fromEntries(d.layerWeights);const focus=Object.entries(weights).sort((a,b)=>b[1]-a[1])[0]?.[0];return {focus,nodes:d.nodes.filter(n=>n.layerId!==focus&&n.frame?.visible&&n.screen.inFront&&n.screen.x>0&&n.screen.y>0).map(n=>({entityId:n.entityId,renderId:n.renderId,layerId:n.layerId,opacity:n.frame?.opacity,screen:n.screen,relationEndpoint:n.frame?.relationEndpoint}))};});
      console.log('MIXED',JSON.stringify(mixed));
      assert.ok(mixed.nodes.some(node=>!node.relationEndpoint),'a non-focus ordinary object is visible before the route');
      await button(page,'画布建点').click();
      await page.locator('.canvas-create-hint').waitFor({timeout:20000});
      const box=await page.locator('.spatial-canvas-host canvas').boundingBox();
      const faint=await page.evaluate(({nodes,width,height})=>nodes.find(node=>{
        const {x,y}=node.screen,canvas=document.querySelector('.spatial-canvas-host canvas'),rect=canvas.getBoundingClientRect();
        if(node.relationEndpoint||!node.entityId||x<=0||y<=0||x>=width||y>=height||document.elementFromPoint(rect.left+x,rect.top+y)!==canvas)return false;
        const hit=window.__spatialDebug.hitAt(x,y);
        return hit?.blocked&&!hit.renderId;
      }),{nodes:mixed.nodes,width:box.width,height:box.height});
      assert.ok(faint,'a dimmed node is under an unobstructed canvas point and blocks hit-through');
      await page.mouse.click(box.x+faint.screen.x,box.y+faint.screen.y);
      await page.waitForTimeout(500);
      assert.equal(await page.locator('.canvas-create-hint').count(),1,'clicking a dimmed non-focus object does not fall through to blank creation');
      assert.equal(await page.locator('.canvas-node-name-editor').count(),0,'the dimmed object does not open the naming editor');
      await page.keyboard.press('Escape');
      await page.locator('.canvas-create-hint').waitFor({state:'hidden'});
      const hidePrincipia=page.getByRole('button',{name:'隐藏「《原理》：写作与付印」'});
      if(await hidePrincipia.count())await hidePrincipia.click();
      await page.waitForTimeout(5000);
      await pick(page,'r:newton-halley-1687');
      const reading=page.getByRole('region',{name:'记录内容'});
      assert.match(await reading.innerText(),/第二卷已于秋天备好/);
      const focusBefore=await page.evaluate(()=>{
        const d=window.__spatialDebug.diagnose();
        return Object.entries(Object.fromEntries(d.layerWeights)).sort((a,b)=>b[1]-a[1])[0]?.[0];
      });
      assert.ok(focusBefore,'overview focus layer exists');
      await button(page,'编辑记录').click();

      const note=page.locator('label.field').filter({hasText:'说明'}).locator('textarea').first();
      await note.waitFor();
      const originalNote=await note.inputValue();
      await note.click();
      await note.fill(`${originalNote}【焦点切片草稿】`);
      await page.waitForTimeout(4000);
      assert.match(await note.inputValue(),/【焦点切片草稿】/);
      if(evidence)await page.screenshot({path:path.join(evidence,'focus-before-1440.png')});
      await page.getByRole('button',{name:'关闭编辑面板'}).click();
      const draftDialog=page.getByRole('dialog',{name:'未应用的编辑'});
      const routeGroup=page.getByRole('group',{name:'层间导航'});
      await page.waitForTimeout(2500);
      if(await draftDialog.count())await draftDialog.getByRole('button',{name:'放弃并关闭'}).click();
      await routeGroup.waitFor({timeout:30000});

      await page.getByRole('group',{name:'层间导航'}).getByRole('button',{name:/^前往 《原理》/}).click();
      await page.waitForFunction(()=>document.body.innerText.includes('显示所在图层：《原理》：写作与付印'));
      await page.waitForTimeout(900);

      const after=await page.evaluate(()=>window.__spatialDebug.diagnose());
      const focusAfter=focusOf(after);
      assert.notEqual(focusAfter,focusBefore,'entering the route changes the focus layer');
      const afterWeights=weightMap(after);
      const weights=Object.values(afterWeights);
      assert.ok(Math.max(...weights)>0.95,'focus layer keeps full weight');
      assert.ok(weights.some(value=>value>0.2&&value<0.4),'non-focus visible layer is dimmed');
      const source=after.nodes.find(node=>node.entityId==='r:newton-halley-1687'&&node.screen.inFront&&node.frame?.visible);
      assert.ok(source,'letter node stays on screen after the route');
      assert.equal(source.labelVisible,true,'letter label remains readable on the focused destination');
      assert.ok(after.nodes.some(node=>node.layerId!==focusAfter&&!node.frame?.relationEndpoint&&node.labelVisible===false),'ordinary far-layer labels recede');
      assert.equal(await button(page,`选择「《原理》：写作与付印」`).getAttribute('aria-pressed'),'true');
      if(evidence)await page.screenshot({path:path.join(evidence,'focus-after-1440.png')});

      await button(page,'返回上一视点').click();
      await page.waitForFunction(()=>document.body.innerText.includes('显示所在图层：开卷导览'));
      await page.waitForTimeout(700);
      assert.equal(await button(page,'选择「开卷导览」').getAttribute('aria-pressed'),'true');
      const returned=await page.evaluate(()=>{
        const d=window.__spatialDebug.diagnose(),weights=Object.fromEntries(d.layerWeights);
        return {focus:Object.entries(weights).sort((a,b)=>b[1]-a[1])[0]?.[0],note:document.querySelector('#field-说明')?.value};
      });
      assert.equal(returned.focus,focusBefore,'return restores the original focus layer');
      await button(page,'编辑记录').click();
      const noteBack=page.locator('label.field').filter({hasText:'说明'}).locator('textarea').first();
      assert.match(await noteBack.inputValue(),/【焦点切片草稿】/,'draft text survives the round trip');
      if(evidence)await page.screenshot({path:path.join(evidence,'focus-return-1440.png')});
      console.log('PASS focus weights, mixed-layer dimming, blocked blank creation, ordinary label recede, return focus and draft text');
      console.log(JSON.stringify({focusBefore,focusAfter,sourceLayer:source.layerId,weights:after.layerWeights,originalNoteLength:originalNote.length}));
    }finally{await context.close();}
  }finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
