'use strict';

// Browser acceptance uses an in-memory copy of the seed context to exercise a restrictive view.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5175';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;

async function run(){
  const browser=await chromium.launch({channel:'msedge',headless:process.env.MAILUO_HEADED!=='1',args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  await context.route('**/packs/history-seed/data/contexts/timekeeping.json',async route=>{
    const response=await route.fetch();
    const document=await response.json();
    const view=document.views.find(item=>item.id==='context:timekeeping:view:activity_view');
    view.visibleSectionIds=view.visibleSectionIds.filter(id=>!id.endsWith(':at-sea'));
    await route.fulfill({response,json:document});
  });
  await context.addInitScript(()=>{
    window.__qaWorkspacePuts=0;
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){if(this.name==='workspaces')window.__qaWorkspacePuts++;return put.apply(this,args);};
    const clear=CanvasRenderingContext2D.prototype.clearRect,fill=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.clearRect=function(...args){
      if(this.canvas.dataset.atlasCanvas)window.__qaAtlas={labels:[],camera:null};
      return clear.apply(this,args);
    };
    CanvasRenderingContext2D.prototype.fillText=function(text,x,y,...args){
      if(this.canvas.dataset.atlasCanvas&&window.__qaAtlas){
        const t=this.getTransform(),dpr=Math.min(2,devicePixelRatio||1);
        window.__qaAtlas.camera=[t.a/dpr,t.e/dpr,t.f/dpr];
        window.__qaAtlas.labels.push({text:String(text),x:(t.a*x+t.c*y+t.e)/dpr,y:(t.b*x+t.d*y+t.f)/dpr});
      }
      return fill.call(this,text,x,y,...args);
    };
  });
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(String(error)));
  const wait=()=>page.waitForTimeout(850);
  const search=page.getByRole('textbox',{name:'搜索知识对象'});
  const result=name=>page.locator('.search-results').getByRole('button',{name,exact:true});
  async function expectReason(name,reason){
    await search.fill(name);await result(name).waitFor();assert.match(await result(name).innerText(),new RegExp(reason));
    const description=await result(name).getAttribute('aria-describedby');
    assert.match(await page.locator(`[id="${description}"]`).innerText(),new RegExp(reason),'the reason must be available as the button description');
    await search.fill('');
  }
  async function stored(){return page.evaluate(()=>new Promise((resolve,reject)=>{
    const request=indexedDB.open('mailuo-v05-workspace');request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{const db=request.result,tx=db.transaction('workspaces','readonly'),read=tx.objectStore('workspaces').get('history-seed');
      read.onsuccess=()=>resolve(JSON.stringify(read.result));read.onerror=()=>reject(read.error);tx.oncomplete=()=>db.close();};
  }));}
  async function canvasState(){return page.evaluate(()=>window.__qaAtlas);}
  try{
    await page.goto(base+'/?pack=history-seed&renderer=2d');
    await search.waitFor();await wait();
    const initialStored=await stored(),initialPuts=await page.evaluate(()=>window.__qaWorkspacePuts);
    await page.getByRole('button',{name:'研究语境',exact:true}).click();
    await page.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
    const scale=page.getByLabel('缩放比例');
    await scale.fill('1.2');await wait();
    await expectReason('萨洛蒙·科斯特','当前尺度尚未展开');
    await scale.fill('2.4');await wait();
    await page.getByLabel('研究视角').selectOption('context:timekeeping:view:activity_view');
    await expectReason('航海计时与船体摇摆','已被当前研究视角筛选');
    await page.getByRole('button',{name:'查看「摆钟与制造实践」',exact:true}).click();await wait();
    await expectReason('约翰·弗罗曼蒂尔','不在当前研究单元中');
    await expectReason('汉斯·利珀希','不在当前专题中');
    const canvas=page.locator('[data-atlas-canvas]'),rect=await canvas.boundingBox();
    await page.mouse.move(rect.x+rect.width*.67,rect.y+rect.height*.64);await page.mouse.down();
    await page.mouse.move(rect.x+rect.width*.67+103,rect.y+rect.height*.64+48,{steps:6});await page.mouse.up();await wait();
    const before=await canvasState(),selectedBefore=await page.locator('.status-bar span').first().innerText(),savedBefore=await stored();
    assert.ok(before?.camera&&savedBefore,'camera and initialized workspace must exist');
    assert.equal(savedBefore,initialStored,'normal context, view and scope switches must leave stored data unchanged');
    assert.equal(await page.evaluate(()=>window.__qaWorkspacePuts),initialPuts,'normal switches must not write to IndexedDB');
    await search.fill('汉斯·利珀希');await result('汉斯·利珀希').click();
    await page.getByRole('button',{name:'返回原视图'}).waitFor();await wait();
    const located=await canvasState(),label=located.labels.find(item=>item.text==='汉斯·利珀希');
    assert.ok(label,'target must be drawn by the real canvas');
    assert.ok(Math.abs(label.x-rect.width/2)<35&&label.y>0&&label.y<rect.height,'target should be framed on the canvas');
    if(evidence){fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,'search-reveal-2d.png')});}
    await search.fill('约翰·弗罗曼蒂尔');await result('约翰·弗罗曼蒂尔').click();await wait();
    assert.ok((await canvasState()).labels.some(item=>item.text==='约翰·弗罗曼蒂尔'),'a second temporary target must also be drawn');
    await page.getByRole('button',{name:'返回原视图'}).click();await wait();
    const after=await canvasState();
    assert.equal(await page.locator('.status-bar span').first().innerText(),selectedBefore);
    assert.equal(await page.getByLabel('专题',{exact:true}).inputValue(),'context:timekeeping');
    assert.equal(await page.getByLabel('研究视角').inputValue(),'context:timekeeping:view:activity_view');
    await page.getByRole('button',{name:'显示整个专题',exact:true}).waitFor();
    assert.deepEqual(after.camera,before.camera,'camera must restore pan and scale');
    assert.equal(await stored(),savedBefore,'switching filters and temporary location must not write the workspace');
    assert.equal(await page.evaluate(()=>window.__qaWorkspacePuts),initialPuts,'temporary location must not write to IndexedDB');
    assert.deepEqual(errors,[]);
    console.log('PASS 2D reasons, real canvas location, camera/scope restore and unchanged stored workspace');
  }finally{await context.close();await browser.close();}
}

async function run3d(){
  const browser=await chromium.launch({channel:'msedge',headless:process.env.MAILUO_HEADED!=='1',args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  await context.addInitScript(()=>{
    window.__qaWorkspacePuts=0;
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){if(this.name==='workspaces')window.__qaWorkspacePuts++;return put.apply(this,args);};
  });
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(String(error)));
  const search=page.getByRole('textbox',{name:'搜索知识对象'});
  const snapshot=()=>page.evaluate(()=>window.__spatialDebug.snapshot());
  try{
    await page.goto(base+'/?pack=history-seed&renderer=3d&quality=lite');
    await search.waitFor();await page.waitForFunction(()=>window.__spatialDebug?.ready&&window.__spatialDebug.mode==='3d',{timeout:20000});
    await page.waitForTimeout(1200);
    const puts=await page.evaluate(()=>window.__qaWorkspacePuts);
    await page.getByRole('button',{name:'研究语境',exact:true}).click();
    await page.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
    await page.getByLabel('研究视角').selectOption('context:timekeeping:view:activity_view');
    const host=await page.locator('[data-spatial-host]').boundingBox();
    await page.mouse.move(host.x+host.width*.55,host.y+host.height*.6);await page.mouse.down();
    await page.mouse.move(host.x+host.width*.55+90,host.y+host.height*.6+42,{steps:6});await page.mouse.up();
    await page.waitForTimeout(1500);
    const before=await snapshot(),beforeDiag=await page.evaluate(()=>window.__spatialDebug.diagnose());
    assert.ok(before&&!before.animating);
    await search.fill('萨洛蒙·科斯特');
    const result=page.locator('.search-results').getByRole('button',{name:'萨洛蒙·科斯特',exact:true});
    await result.waitFor();assert.match(await result.innerText(),/当前尺度尚未展开/);await result.click();
    await page.getByRole('button',{name:'返回原视图'}).waitFor();
    await page.waitForFunction(()=>{const s=window.__spatialDebug?.snapshot(),d=window.__spatialDebug?.diagnose();
      const node=d?.nodes.find(item=>item.kind==='record'&&item.entityId==='coster');
      return s?.selectedId==='coster'&&!s.animating&&node?.frame?.visible&&node.frame.opacity>.1&&node.screen.inFront;
    },null,{timeout:20000});
    const located=await page.evaluate(()=>window.__spatialDebug.diagnose());
    const node=located.nodes.find(item=>item.kind==='record'&&item.entityId==='coster');
    assert.ok(node.screen.x>0&&node.screen.x<host.width&&node.screen.y>0&&node.screen.y<host.height,'record must be on the actual 3D canvas');
    if(evidence){fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,'search-reveal-3d.png')});}
    await page.getByRole('button',{name:'返回原视图'}).click();
    await page.waitForTimeout(1200);
    const after=await snapshot(),afterDiag=await page.evaluate(()=>window.__spatialDebug.diagnose());
    assert.equal(after.selectedId,before.selectedId);
    assert.equal(after.level,before.level);
    assert.deepEqual(after.camera,before.camera,'3D camera including target, orientation, scale and fit must restore');
    assert.deepEqual(after.navigation,before.navigation,'temporary navigation must preserve the earlier entry and breadcrumb');
    assert.deepEqual(afterDiag.nodes.map(item=>item.renderId).sort(),beforeDiag.nodes.map(item=>item.renderId).sort(),'previous 3D projection must restore');
    assert.equal(await page.getByLabel('专题',{exact:true}).inputValue(),'context:timekeeping');
    assert.equal(await page.getByLabel('研究视角').inputValue(),'context:timekeeping:view:activity_view');
    assert.equal(await page.evaluate(()=>window.__qaWorkspacePuts),puts,'normal switches and temporary location must not write to IndexedDB');

    // A second visit starts in the research layer, after a deep user zoom that uses extra content scaling.
    await page.getByRole('button',{name:'细节',exact:true}).click();
    await page.waitForFunction(()=>{const s=window.__spatialDebug?.snapshot();return s?.level==='research'&&!s.animating;},null,{timeout:20000});
    await page.mouse.move(host.x+host.width*.55,host.y+host.height*.55);
    for(let i=0;i<12;i++){await page.mouse.wheel(0,-320);await page.waitForTimeout(60);}
    await page.waitForTimeout(1000);
    const deep=await snapshot(),deepDiag=await page.evaluate(()=>window.__spatialDebug.diagnose());
    assert.ok(deep.camera.extraZoom>1,'the second visit must exercise the real extra-zoom state');
    await search.fill('汉斯·利珀希');
    const outside=page.locator('.search-results').getByRole('button',{name:'汉斯·利珀希',exact:true});
    await outside.waitFor();assert.match(await outside.innerText(),/不在当前专题中/);await outside.click();
    await page.waitForFunction(()=>{const s=window.__spatialDebug?.snapshot(),d=window.__spatialDebug?.diagnose();
      const item=d?.nodes.find(node=>node.kind==='record'&&node.entityId==='lippershey');
      return s?.selectedId==='lippershey'&&!s.animating&&item?.frame?.visible&&item.screen.inFront;
    },null,{timeout:20000});
    await page.getByRole('button',{name:'总体',exact:true}).click();
    await page.waitForFunction(()=>{const s=window.__spatialDebug?.snapshot();return s?.level==='overview'&&!s.animating;},null,{timeout:20000});
    await page.getByRole('button',{name:'细节',exact:true}).click();
    await page.waitForFunction(()=>{const s=window.__spatialDebug?.snapshot();return s?.level==='research'&&!s.animating;},null,{timeout:20000});
    await page.getByRole('button',{name:'返回原视图'}).click();await page.waitForTimeout(1200);
    const deepAfter=await snapshot(),deepAfterDiag=await page.evaluate(()=>window.__spatialDebug.diagnose());
    assert.equal(deepAfter.selectedId,deep.selectedId);
    assert.equal(deepAfter.level,deep.level);
    assert.deepEqual(deepAfter.camera,deep.camera,'deep camera and extra zoom must restore');
    assert.deepEqual(deepAfter.navigation,deep.navigation,'deep entry and breadcrumbs must restore');
    assert.deepEqual(deepAfterDiag.nodes.map(item=>item.renderId).sort(),deepDiag.nodes.map(item=>item.renderId).sort());
    assert.equal(await page.evaluate(()=>window.__qaWorkspacePuts),puts);
    assert.deepEqual(errors,[]);
    console.log('PASS 3D real projection, overview/research camera including extra zoom, layer and navigation restore');

    // The formal 3D adapter can also filter the graph by an organization lineage.
    await page.goto(base+'/?pack=history-of-science&renderer=3d&quality=lite&lineage=lineage:telescope-events');
    await search.waitFor();await page.waitForFunction(()=>window.__spatialDebug?.ready&&window.__spatialDebug.mode==='3d',null,{timeout:20000});
    await page.waitForTimeout(1200);
    const lineageBefore=await snapshot(),lineageDiag=await page.evaluate(()=>window.__spatialDebug.diagnose());
    const lineagePuts=await page.evaluate(()=>window.__qaWorkspacePuts);
    assert.ok(!lineageDiag.nodes.some(item=>item.kind==='record'&&item.entityId==='pendulum'));
    await search.fill('摆钟与精密计时');
    const filtered=page.locator('.search-results').getByRole('button',{name:'摆钟与精密计时',exact:true});
    await filtered.waitFor();assert.match(await filtered.innerText(),/已被当前视角筛选/);await filtered.click();
    await page.waitForFunction(()=>{const s=window.__spatialDebug?.snapshot(),d=window.__spatialDebug?.diagnose();
      const item=d?.nodes.find(node=>node.kind==='record'&&node.entityId==='pendulum');
      return s?.selectedId==='pendulum'&&!s.animating&&item?.frame?.visible&&item.screen.inFront;
    },null,{timeout:20000});
    await page.getByRole('button',{name:'返回原视图'}).click();await page.waitForTimeout(1200);
    const lineageAfter=await snapshot(),lineageAfterDiag=await page.evaluate(()=>window.__spatialDebug.diagnose());
    assert.deepEqual(lineageAfter.camera,lineageBefore.camera);
    assert.equal(lineageAfter.selectedId,lineageBefore.selectedId);
    assert.deepEqual(lineageAfterDiag.nodes.map(item=>item.renderId).sort(),lineageDiag.nodes.map(item=>item.renderId).sort());
    assert.equal(await page.evaluate(()=>window.__qaWorkspacePuts),lineagePuts);
    assert.deepEqual(errors,[]);
    console.log('PASS 3D organization view filtering, temporary reveal and restored projection');

    // A real pointer gesture may interrupt an in-flight temporary camera move.
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.goto(base+'/?pack=history-seed&renderer=3d&quality=lite');
    await search.waitFor();await page.waitForFunction(()=>window.__spatialDebug?.ready&&window.__spatialDebug.mode==='3d',null,{timeout:20000});
    await page.getByRole('button',{name:'研究语境',exact:true}).click();
    await page.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
    await page.waitForTimeout(1000);
    await page.evaluate(()=>window.__spatialDebug.actions.setMotion({focusMs:2200}));
    const interruptBefore=await snapshot();
    await search.fill('萨洛蒙·科斯特');
    await page.locator('.search-results').getByRole('button',{name:'萨洛蒙·科斯特',exact:true}).click();
    await page.waitForFunction(()=>{const s=window.__spatialDebug?.snapshot();return s?.selectedId==='coster'&&s.animating;},null,{timeout:10000});
    const movingHost=await page.locator('[data-spatial-host]').boundingBox();
    await page.mouse.move(movingHost.x+movingHost.width*.54,movingHost.y+movingHost.height*.58);await page.mouse.down();
    await page.waitForFunction(()=>!window.__spatialDebug?.snapshot()?.animating,null,{timeout:10000});
    const interrupted=await snapshot();
    await page.mouse.move(movingHost.x+movingHost.width*.54+80,movingHost.y+movingHost.height*.58+36,{steps:6});await page.mouse.up();
    await page.waitForTimeout(800);
    assert.notDeepEqual((await snapshot()).camera.target,interrupted.camera.target,'drag input must control the camera during the visit');
    await page.getByRole('button',{name:'返回原视图'}).click();await page.waitForTimeout(1000);
    assert.deepEqual((await snapshot()).camera,interruptBefore.camera,'return must still restore the pre-visit camera');
    assert.deepEqual(errors,[]);
    console.log('PASS pointer input interrupts temporary camera motion and return restores the camera');
  }finally{await context.close();await browser.close();}
}
run().then(run3d).catch(error=>{console.error(error);process.exitCode=1;});
