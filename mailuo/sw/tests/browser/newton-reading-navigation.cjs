'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const root=process.cwd(),evidence=process.env.MAILUO_BROWSER_EVIDENCE,baseProject=path.resolve(root,'..');
const letterPath=path.join(baseProject,'evidence/agentic-newton-letter-20261203/牛顿项目_盲编验收副本.mlproj');
const originalPath=path.join(baseProject,'案例项目/牛顿时代的科学协作/牛顿时代的科学协作_沿着材料读.mlproj');
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
async function pick(page,id){
  await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.some(n=>n.entityId===id&&n.screen.inFront&&n.frame?.visible),id);
  const node=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.entityId===id&&n.screen.inFront&&n.frame?.visible),id),box=await page.locator('.spatial-canvas-host canvas').boundingBox();
  const point={x:box.x+node.screen.x,y:box.y+node.screen.y};await page.mouse.click(point.x,point.y);return point;
}
async function zoomUntil(page,point,done){
  for(let i=0;i<12;i++){await page.mouse.move(point.x,point.y);await page.mouse.wheel(0,-150);await page.waitForTimeout(180);if(await done())return;}
  throw Error('wheel threshold did not reach expected result');
}
async function main(){
  const {LocalProjectAuthority}=await import(pathToFileURL(root+'/tools/local-project-authority.mjs').href);
  const {createProjectServer}=await import(pathToFileURL(root+'/tools/local-project-server.mjs').href);
  const {createNodeWorkspaceHistoryStore}=await import(pathToFileURL(root+'/tools/workspace-history-node-store.mjs').href);
  const codec=await import(pathToFileURL(root+'/dist/project-files/src/index.js').href);
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'mailuo-newton-reading-')),authority=new LocalProjectAuthority(directory);
  const letterBytes=await fs.readFile(letterPath),originalBytes=await fs.readFile(originalPath),letter=await authority.open(letterBytes),original=await authority.open(originalBytes);
  const project=await codec.decodeProject(letterBytes),raw=structuredClone(project.workspace),record=raw.records.find(r=>r.id==='r:newton-halley-1687'),type=raw.schema.recordTypes.find(t=>t.id===record.typeId);
  delete record.fields.source_ids;record.mailuoFieldSources.fields=[{fieldId:'name',sourceIds:['src:newton-halley-1687']}];
  type.fields.push({id:'constructor',label:'未填写的可选字段',dataType:'text'});
  const titleOnly=await authority.open(await codec.encodeProject(await codec.replaceProjectWorkspace(project,new TextEncoder().encode(JSON.stringify(raw)))));
  const stores=[letter,original,titleOnly].map(item=>createNodeWorkspaceHistoryStore(path.join(directory,item.sessionId,'history'))),before=await Promise.all(stores.map(store=>store.inspect()));
  const server=await createProjectServer({root:directory,site:path.join(root,'apps/web-react/dist'),token:crypto.randomBytes(32).toString('hex')});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=`http://127.0.0.1:${server.address().port}/`,browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader'],...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    if(evidence)await fs.mkdir(evidence,{recursive:true});
    for(const [width,height] of [[1440,900],[1024,768]]){
      const context=await browser.newContext({viewport:{width,height},locale:'zh-CN',reducedMotion:'reduce'}),page=await context.newPage();page.setDefaultTimeout(18000);
      try{
        for(const mode of ['edit','preview']){
          await page.goto(address+`?project-session=${letter.sessionId}`);await page.locator('.spatial-canvas-host canvas').waitFor();if(mode==='preview')await button(page,'预览').click();
          await pick(page,'r:newton-halley-1687');const reading=page.getByRole('region',{name:'记录内容'});assert.match(await reading.innerText(),/第二卷已于秋天备好/);
          assert.match(await reading.innerText(),/依据字段：说明 · 记录来源/);assert.equal(await reading.locator('a[href*="NATP00329"]').count(),1);
          await page.getByRole('group',{name:'层间导航'}).getByRole('button',{name:/^前往 《原理》/}).click();
          await page.waitForFunction(()=>document.body.innerText.includes('显示所在图层：《原理》：写作与付印'));
          assert.match(await reading.innerText(),/第二卷已于秋天备好/);await button(page,'返回上一视点').click();
          await page.waitForFunction(()=>document.body.innerText.includes('显示所在图层：开卷导览'));
          assert.equal(await button(page,'选择「开卷导览」').getAttribute('aria-pressed'),'true');
          if(evidence)await page.screenshot({path:path.join(evidence,`letter-${mode}-${width}.png`)});
        }
        await page.goto(address+`?project-session=${titleOnly.sessionId}`);await page.locator('.spatial-canvas-host canvas').waitFor();await pick(page,'r:newton-halley-1687');
        const titleReading=page.getByRole('region',{name:'记录内容'});assert.match(await titleReading.innerText(),/依据字段：名称/);assert.doesNotMatch(await titleReading.innerText(),/未填写的可选字段|记录来源/);
        await page.goto(address+`?project-session=${original.sessionId}`);await page.locator('.spatial-canvas-host canvas').waitFor();await button(page,'预览').click();
        const layerTop=(await page.getByRole('complementary',{name:'图层列表'}).boundingBox()).y;
        const point=await pick(page,'r:isaac'),dialog=page.getByRole('dialog',{name:'选择前往图层'});await zoomUntil(page,point,()=>dialog.isVisible());
        assert.equal(await dialog.getByRole('button',{name:/^前往 /}).count(),4);assert.equal(await dialog.evaluate(el=>el===document.activeElement),true);
        assert.equal(await page.getByRole('group',{name:'图层导航'}).count(),0);assert.equal((await page.getByRole('complementary',{name:'图层列表'}).boundingBox()).y,layerTop);
        if(evidence)await page.screenshot({path:path.join(evidence,`choices-${width}.png`)});
        await button(dialog,'取消').click();await dialog.waitFor({state:'hidden'});assert.equal(await page.evaluate(()=>document.activeElement?.tagName),'CANVAS');
        await zoomUntil(page,point,()=>dialog.isVisible());
        await page.keyboard.press('Tab');assert.match(await page.evaluate(()=>document.activeElement.textContent),/光学通信/);await page.keyboard.press('Enter');
        await page.waitForFunction(()=>document.body.innerText.includes('显示所在图层：光学通信'));await button(page,'返回上一视点').click();
        await page.waitForFunction(()=>document.body.innerText.includes('显示所在图层：开卷导览'));
        console.log('PASS',width,'reading, exact sources, title-only provenance, absent field and wheel choices');
      }finally{await context.close();}
    }
    const after=await Promise.all(stores.map(store=>store.inspect()));for(let i=0;i<stores.length;i++)assert.equal(after[i].record.serialized,before[i].record.serialized);
    console.log('PASS navigation and reading left all project histories unchanged; isolated directory',directory);
  }finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
