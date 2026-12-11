'use strict';

// Run with Vite serving apps/web-react. This harness exercises the real R3F/WebGL component;
// application integration and persisted author-style contracts are separate acceptance steps.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=(process.env.MAILUO_BASE_URL||'http://127.0.0.1:5176').replace(/\/$/,'');
const evidence=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE||path.join(os.tmpdir(),'mailuo-f08-edge'));
const fixture=path.resolve(__dirname,'fixtures/authored-edge-field-harness.tsx').replace(/\\/g,'/');
const moduleUrl='/@fs/'+fixture;

async function analyse(page,screenshot,geometry){
  return page.evaluate(async payload=>{
    const image=new Image();image.src='data:image/png;base64,'+payload.image;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const context=canvas.getContext('2d');context.drawImage(image,0,0);
    const pixels=context.getImageData(0,0,canvas.width,canvas.height).data,scaleX=canvas.width/innerWidth,scaleY=canvas.height/innerHeight;
    const pixel=(x,y)=>{const p=(Math.round(y*scaleY)*canvas.width+Math.round(x*scaleX))*4;return [...pixels.slice(p,p+3)];};
    const lines={};
    for(const line of payload.lines){
      const dx=line.to.x-line.from.x,dy=line.to.y-line.from.y,length=Math.hypot(dx,dy),ux=dx/length,uy=dy/length;
      const cx=line.from.x+dx*.35,cy=line.from.y+dy*.35;
      const background=pixel(cx-uy*15,cy+ux*15);
      const contrast=(rgb)=>Math.max(...rgb.map((value,i)=>Math.abs(value-background[i])));
      const profile=[];
      for(let offset=-9;offset<=9;offset++)profile.push(contrast(pixel(cx-uy*offset,cy+ux*offset)));
      const run=[];
      for(let offset=40;offset<Math.min(length-40,340);offset++){
        const x=line.from.x+ux*offset,y=line.from.y+uy*offset;
        run.push(Math.max(...[-1,0,1].map(cross=>contrast(pixel(x-uy*cross,y+ux*cross)))));
      }
      const arrows=line.arrows.map(arrow=>({
        midpoint:pixel((arrow.from.x+arrow.to.x)/2,(arrow.from.y+arrow.to.y)/2),
        background:pixel((arrow.from.x+arrow.to.x)/2,(arrow.from.y+arrow.to.y)/2-12),
      }));
      lines[line.renderId]={background,profile,run,sample:pixel(cx,cy),arrows};
    }
    return lines;
  },{image:screenshot.toString('base64'),lines:geometry});
}
const coverage=profile=>profile.filter(value=>value>20).length;
const sum=values=>values.reduce((total,value)=>total+value,0);
function runs(values){
  const result=[];let on=false,count=0;
  for(const value of values){const next=value>30;if(next!==on){if(count)result.push({on,count});on=next;count=1;}else count++;}
  if(count)result.push({on,count});
  return result;
}
const median=values=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)]??0;};
function assertClippedPhase(line,pixels){
  let checked=0,correct=0;
  for(let index=0;index<pixels.run.length;index++){
    const phase=((40+index+line.patternOffsetPx)%17+17)%17;
    if(phase<2||Math.abs(phase-10)<2||phase>15)continue;
    checked++;if((pixels.run[index]>30)===(phase<10))correct++;
  }
  assert.ok(checked>20&&correct/checked>.85,'clipped dash hit geometry must retain the shader phase');
}

async function run(){
  fs.mkdirSync(evidence,{recursive:true});
  const swiftshader=process.env.MAILUO_SWIFTSHADER!=='0';
  const browser=await chromium.launch({...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'}),
    headless:process.env.MAILUO_HEADED!=='1',
    args:swiftshader?['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']:[]});
  const context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1,reducedMotion:'reduce',locale:'zh-CN'});
  const serve=route=>route.fulfill({contentType:'text/html',body:`<!doctype html><html><head><meta charset="utf-8"/><style>html,body,#root{margin:0;width:100%;height:100%;overflow:hidden}</style></head><body><div id="root"></div><script type="module" src="${moduleUrl}"></script></body></html>`});
  await context.route('**/__f08_harness__',serve);
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(String(error)));
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  try{
    await page.goto(base+'/__f08_harness__');
    await page.waitForFunction(()=>window.__authoredEdgeHarness?.ready&&window.__authoredEdgeHarness.field?.stats().branches===9,null,{timeout:20000});
    await page.locator('[data-authored-edge-label="arrow"]').filter({hasText:'收件人'}).waitFor();
    await page.waitForTimeout(500);
    const call=(name,...args)=>page.evaluate(({name,args})=>window.__authoredEdgeHarness[name](...args),{name,args});
    const geometry=await page.evaluate(()=>window.__authoredEdgeHarness.field.pickGeometry());
    const allIds=geometry.map(line=>line.renderId);
    await page.evaluate(()=>window.__authoredEdgeHarness.setPlacement('arrow',{t:.42,side:'above'}));
    await page.evaluate(()=>window.__authoredEdgeHarness.setVisible(['arrow']));
    await page.waitForFunction(()=>document.querySelector('[data-authored-edge-label="arrow"]')?.dataset.placementSource==='layout-preferred',null,{timeout:10000});
    const placementEvidence=await page.locator('[data-authored-edge-label="arrow"]').evaluate(element=>({
      source:element.dataset.placementSource,placement:element.dataset.layoutPlacement,
      inlineFont:element.style.font,computedFont:getComputedStyle(element).font,
      computedSize:getComputedStyle(element).fontSize,computedFamily:getComputedStyle(element).fontFamily}));
    assert.equal(JSON.parse(placementEvidence.placement).t,.42);
    const expectedFont=await page.evaluate(()=>window.__authoredRelationLabelFont);
    assert.equal(placementEvidence.inlineFont,expectedFont,'DOM inline font must be the exported token');
    assert.equal(placementEvidence.computedSize,'11px');
    assert.ok(placementEvidence.computedFamily.includes('Inter'));

    // Two selected branches sharing the same endpoints must keep their own curve anchors at
    // their own layout t. The old selected-label collision shift rewrote one anchor in screen
    // space; identical t values therefore produced different world positions.
    await call('duplicate','thick');
    await page.waitForFunction(()=>window.__authoredEdgeHarness.field.pickGeometry().some(item=>item.renderId==='thick:copy'));
    await call('setVisible',[...allIds,'thick:copy']);
    await call('setStyle','thick',{roleLabel:'甲'});
    await call('setStyle','thick:copy',{roleLabel:'乙'});
    await call('setPlacement','thick',{t:.4,side:'above'});
    await call('setPlacement','thick:copy',{t:.4,side:'above'});
    await call('setSelected',['thick','thick:copy']);
    await page.waitForFunction(()=>['thick','thick:copy'].every(id=>document.querySelector(`[data-authored-edge-label="${id}"]`)?.dataset.placementSource==='layout-preferred'),null,{timeout:10000});
    const sameT=await page.evaluate(()=>{
      const labels=window.__authoredEdgeHarness.field.labels().filter(label=>['thick','thick:copy'].includes(label.renderId));
      const frames=labels[0]?.endpointRenderIds.map(id=>window.__authoredEdgeHarness.framePosition(id));
      const average=[0,1,2].map(axis=>(labels[0].position[axis]+labels[1].position[axis])/2);
      const linear=frames?[0,1,2].map(axis=>frames[0][axis]+(frames[1][axis]-frames[0][axis])*labels[0].layoutPlacement.t):undefined;
      return {labels:labels.map(label=>({renderId:label.renderId,position:label.position,t:label.layoutPlacement?.t})),average,linear};
    });
    assert.equal(sameT.labels.length,2);
    assert.equal(sameT.labels[0].t,.4);assert.equal(sameT.labels[1].t,.4);
    assert.ok(sameT.linear,'layout t must be materialized from the frame pair');
    for(let axis=0;axis<3;axis+=1){
      assert.ok(Math.abs(sameT.average[axis]-sameT.linear[axis])<1e-6,'symmetric curve anchors must average back to the straight layout point');
    }
    const selectedDom=await page.locator('[data-authored-edge-label="thick"], [data-authored-edge-label="thick:copy"]').evaluateAll(elements=>elements.map(element=>{const rect=element.getBoundingClientRect();return {id:element.dataset.authoredEdgeLabel,source:element.dataset.placementSource,font:element.style.font,width:rect.width,height:rect.height,top:rect.top,left:rect.left};}));
    assert.equal(selectedDom.length,2);
    for(const evidence of selectedDom){assert.equal(evidence.source,'layout-preferred');assert.ok(evidence.width>0&&evidence.height>0);assert.equal(evidence.font,expectedFont,'selected labels must use the same exported font token');}
    assert.ok(Math.abs(selectedDom[0].top-selectedDom[1].top)>=15,'selected labels sharing an anchor must be separated in DOM space');
    await call('setPlacement','thick',{t:.3,side:'above'});
    await call('setPlacement','thick:copy',{t:.62,side:'below'});
    await page.waitForFunction(()=>{
      const labels=window.__authoredEdgeHarness.field.labels().filter(label=>['thick','thick:copy'].includes(label.renderId));
      return labels.length===2&&labels[0].layoutPlacement?.t===.3&&labels[1].layoutPlacement?.t===.62;
    });
    const selectedEvidence=await page.evaluate(()=>window.__authoredEdgeHarness.field.labels().filter(label=>['thick','thick:copy'].includes(label.renderId)).map(label=>({renderId:label.renderId,position:label.position,t:label.layoutPlacement?.t})));
    assert.notDeepEqual(selectedEvidence[0].position,selectedEvidence[1].position,'different layout t must produce different curve anchors');
    for(const id of ['thick','thick:copy']){
      const dom=await page.locator(`[data-authored-edge-label="${id}"]`).evaluate(element=>({source:element.dataset.placementSource,placement:element.dataset.layoutPlacement}));
      assert.equal(dom.source,'layout-preferred');
      assert.ok(dom.placement&&dom.placement!=='fallback');
    }
    await call('setSelected',[]);
    await call('setPlacement','thick',undefined);
    await call('setPlacement','thick:copy',undefined);
    await call('setStyle','thick',{roleLabel:undefined});
    await call('setStyle','thick:copy',{roleLabel:undefined});
    await page.evaluate(ids=>window.__authoredEdgeHarness.setVisible(ids),allIds);
    await page.waitForFunction(()=>window.__authoredEdgeHarness.field.pickGeometry().length>=9);
    const stats=await page.evaluate(()=>window.__authoredEdgeHarness.field.stats());
    assert.equal(geometry.length,9);assert.deepEqual(stats.missingStyles,[]);
    const screenshot=await page.screenshot({path:path.join(evidence,'authored-edge-styles.png')});
    const data=await analyse(page,screenshot,geometry);
    fs.writeFileSync(path.join(evidence,'authored-edge-pixels.json'),JSON.stringify(data,null,2));
    assert.ok(coverage(data.thin.profile)<=2&&coverage(data.thick.profile)>=4,'1px and 4px must have different visible cross-sections');
    assert.ok(sum(data.thick.profile)>sum(data.thin.profile)*2.5,'thick line must contribute more pixels');
    const dash=runs(data.dash.run),dot=runs(data.dot.run);
    assert.ok(dash.filter(run=>run.on&&run.count>=8).length>=5&&dash.filter(run=>!run.on&&run.count>=5).length>=5,'dashes must have visible gaps');
    assert.ok(dot.filter(run=>run.on&&run.count>=2&&run.count<=5).length>=8&&dot.filter(run=>!run.on&&run.count>=4).length>=8,'dots must be separate short marks');
    assert.ok(Math.max(...data['alpha-full'].profile)>Math.max(...data['alpha-quarter'].profile)*2.5,'opacity must change background contribution');
    assert.ok(data.red.sample[0]>data.red.sample[1]+100&&data.cyan.sample[2]>data.cyan.sample[0]+100,'independent colours must render in one batch');
    const arrow=geometry.find(line=>line.renderId==='arrow');
    assert.equal(arrow.arrows.length,2);
    assert.ok(Math.hypot(arrow.arrows[0].to.x-arrow.to.x,arrow.arrows[0].to.y-arrow.to.y)<15,'explicit target arrow must end near target');
    assert.ok(data.arrow.arrows.some(item=>Math.max(...item.midpoint.map((value,i)=>Math.abs(value-item.background[i])))>50),'arrow geometry must be visible in the screenshot');

    const g=id=>page.evaluate(id=>window.__authoredEdgeHarness.field.pickGeometry().find(item=>item.renderId===id),id);
    const pick=(x,y)=>page.evaluate(point=>window.__authoredEdgeHarness.field.pick(point,()=>true),{x,y});
    let thick=await g('thick');
    let midpoint={x:(thick.from.x+thick.to.x)/2,y:(thick.from.y+thick.to.y)/2};
    assert.ok((await pick(midpoint.x,midpoint.y+7)).some(item=>item.renderId==='thick'),'drawn line must be selectable with tolerance');
    assert.ok(!(await pick(midpoint.x,midpoint.y+14)).some(item=>item.renderId==='thick'),'hit region must not extend beyond tolerance');
    await page.mouse.click(midpoint.x,midpoint.y+7);
    assert.ok((await page.evaluate(()=>window.__authoredEdgeHarness.lastHit)).some(item=>item.renderId==='thick'),'real pointer input must use the same hit geometry');
    await call('duplicate','thick');
    await page.waitForFunction(()=>window.__authoredEdgeHarness.field.pickGeometry().some(item=>item.renderId==='thick:copy'));
    await page.mouse.click(midpoint.x,midpoint.y);
    assert.deepEqual((await page.evaluate(()=>window.__authoredEdgeHarness.lastHit)).map(item=>item.renderId).sort(),['thick','thick:copy']);
    await call('setVisible',geometry.map(item=>item.renderId));
    await page.waitForFunction(()=>!window.__authoredEdgeHarness.field.pickGeometry().some(item=>item.renderId==='thick:copy'));
    await page.mouse.click(midpoint.x,midpoint.y);
    assert.deepEqual((await page.evaluate(()=>window.__authoredEdgeHarness.lastHit)).map(item=>item.renderId),['thick'],'a hidden occurrence must not be accepted merely because the same relation is visible');
    await call('setCount',0);await page.waitForFunction(()=>window.__authoredEdgeHarness.field.stats().branches===9);

    await call('setStyle','arrow',{arrow:'to-source',roleLabel:'发件人'});
    await page.locator('[data-authored-edge-label="arrow"]').filter({hasText:'发件人'}).waitFor();
    await page.waitForFunction(()=>{const item=window.__authoredEdgeHarness.field.pickGeometry().find(line=>line.renderId==='arrow');
      return item?.arrows.length===2&&Math.hypot(item.arrows[0].to.x-item.from.x,item.arrows[0].to.y-item.from.y)<15;});
    const sourceArrow=await g('arrow');
    const sourceShot=await page.screenshot({path:path.join(evidence,'authored-edge-source-arrow.png')});
    const sourcePixels=await analyse(page,sourceShot,[sourceArrow]);
    assert.ok(sourcePixels.arrow.arrows.some(item=>Math.max(...item.midpoint.map((value,i)=>Math.abs(value-item.background[i])))>50),'the source-directed arrow must be rendered');
    await call('setStyle','arrow',{arrow:'both'});
    await page.waitForFunction(()=>window.__authoredEdgeHarness.field.pickGeometry().find(item=>item.renderId==='arrow')?.arrows.length===4);
    const both=await g('arrow');
    assert.ok(both.arrows.some(item=>Math.hypot(item.to.x-both.from.x,item.to.y-both.from.y)<15));
    assert.ok(both.arrows.some(item=>Math.hypot(item.to.x-both.to.x,item.to.y-both.to.y)<15));
    await call('setStyle','arrow',{arrow:'none'});
    await page.waitForFunction(()=>window.__authoredEdgeHarness.field.pickGeometry().find(item=>item.renderId==='arrow')?.arrows.length===0);
    await call('setStyle','arrow',{arrow:'to-target'});

    // The line may remain on screen during fade, but disappears from hit and label data immediately.
    await call('setVisible',geometry.map(item=>item.renderId).filter(id=>id!=='arrow'&&id!=='thick'));
    await page.waitForFunction(()=>!window.__authoredEdgeHarness.field.pickGeometry().some(item=>item.renderId==='thick'));
    assert.ok(!(await pick(midpoint.x,midpoint.y)).some(item=>item.renderId==='thick'));
    await page.locator('[data-authored-edge-label="arrow"]').waitFor({state:'detached'});
    assert.equal((await page.evaluate(()=>window.__authoredEdgeHarness.field.stats())).branches,9,'fading geometry may remain drawn');
    const fadedButDrawn=await analyse(page,await page.screenshot(),[thick]);
    assert.ok(coverage(fadedButDrawn.thick.profile)>=4,'hidden interaction does not prevent an outgoing frame from drawing');
    await call('setVisible',geometry.map(item=>item.renderId));

    await call('setStyle','thin',{widthPx:4,color:'#ffffff'});
    await page.waitForFunction(()=>window.__authoredEdgeHarness.field.pickGeometry().find(item=>item.renderId==='thin')?.widthPx===4);
    const altered=await analyse(page,await page.screenshot(),[await g('thin')]);
    assert.ok(coverage(altered.thin.profile)>=4,'live width change must update existing geometry');
    await call('setStyle','thin',{widthPx:1,color:'#e8cb90'});
    await page.waitForFunction(()=>window.__authoredEdgeHarness.field.pickGeometry().find(item=>item.renderId==='thin')?.widthPx===1);
    const restored=await analyse(page,await page.screenshot(),[await g('thin')]);
    assert.ok(coverage(restored.thin.profile)<=2,'restoring width must not leave the old 4px stroke');
    await call('setStyle','dot',{widthPx:1});
    await page.waitForFunction(()=>window.__authoredEdgeHarness.field.pickGeometry().find(item=>item.renderId==='dot')?.widthPx===1);
    const smallDots=await analyse(page,await page.screenshot(),[await g('dot')]);
    assert.ok(runs(smallDots.dot.run).filter(run=>run.on&&run.count<=2).length>=8,'1px dots must remain visible and separated');
    await call('setStyle','dot',{widthPx:4});

    await call('setFrameOpacity','thick',.25,'source');await page.waitForTimeout(100);
    thick=await g('thick');
    assert.ok(Math.abs(thick.opacity-.25)<.001);
    const faded=await analyse(page,await page.screenshot(),[thick]);
    assert.ok(Math.max(...faded.thick.profile)<Math.max(...data.thick.profile)*.4,'per-frame opacity must be independent within the batch');
    await call('setFrameOpacity','thick',1);
    await call('deleteStyle','red');
    await page.waitForFunction(()=>window.__authoredEdgeHarness.field.stats().missingStyles.includes('red'));
    assert.ok(!(await page.evaluate(()=>window.__authoredEdgeHarness.field.pickGeometry())).some(item=>item.renderId==='red'),'missing style must not fabricate a line');
    await call('setCount',0);await page.waitForFunction(()=>window.__authoredEdgeHarness.field.stats().branches===9);

    await call('setCamera',8);await page.waitForTimeout(250);
    const zoomedGeometry=await page.evaluate(()=>window.__authoredEdgeHarness.field.pickGeometry());
    const zoomed=await analyse(page,await page.screenshot({path:path.join(evidence,'authored-edge-zoom.png')}),zoomedGeometry);
    assert.ok(coverage(zoomed.thin.profile)<=2&&coverage(zoomed.thick.profile)>=4,'line widths must remain CSS-pixel sized after zoom');
    assert.ok(runs(zoomed.dash.run).filter(run=>run.on&&run.count>=8).length>=5,'dash pattern must remain visible after zoom');
    await page.setViewportSize({width:1100,height:700});await page.waitForTimeout(400);
    const resizedGeometry=await page.evaluate(()=>window.__authoredEdgeHarness.field.pickGeometry());
    const resized=await analyse(page,await page.screenshot(),resizedGeometry);
    assert.ok(coverage(resized.thin.profile)<=2&&coverage(resized.thick.profile)>=4,'widths must remain correct after resize');
    await page.setViewportSize({width:1440,height:900});await page.waitForTimeout(400);
    await call('setCamera',10,3);await page.waitForTimeout(250);
    const angledGeometry=await page.evaluate(()=>window.__authoredEdgeHarness.field.pickGeometry());
    const angled=await analyse(page,await page.screenshot({path:path.join(evidence,'authored-edge-angled.png')}),angledGeometry);
    assert.ok(sum(angled.thick.profile)>sum(angled.thin.profile)*2,'width difference must remain visible with an angled camera');
    assert.ok(runs(angled.dash.run).filter(run=>run.on&&run.count>=6).length>=5,'dashes must remain visible under perspective');
    assert.ok(angled.arrow.arrows.some(item=>Math.max(...item.midpoint.map((value,i)=>Math.abs(value-item.background[i])))>40),'arrow picking geometry must follow the angled rendered arrow');
    await call('setCamera',10);await page.waitForTimeout(200);
    await call('setStyle','dash',{arrow:'both'});
    await call('setEndpoints','dash',[-.01,.0023,9.95],[.8,.46,0]);
    await page.waitForFunction(()=>Math.abs(window.__authoredEdgeHarness.field.pickGeometry().find(item=>item.renderId==='dash')?.patternOffsetPx??0)>10);
    const clipped=await g('dash');assert.equal(clipped.arrows.length,0,'clipping must not invent an arrowhead at the near plane');
    const clippedPixels=await analyse(page,await page.screenshot({path:path.join(evidence,'authored-edge-near-clipping.png')}),[clipped]);
    assertClippedPhase(clipped,clippedPixels.dash);
    await call('setEndpoints','dash',[-.04,-.0023,10.05],[.8,.46,0]);
    await page.waitForFunction(()=>window.__authoredEdgeHarness.field.pickGeometry().find(item=>item.renderId==='dash')?.from.x<550);
    const behind=await g('dash');assert.equal(behind.arrows.length,0);
    const behindPixels=await analyse(page,await page.screenshot({path:path.join(evidence,'authored-edge-behind-camera.png')}),[behind]);
    assertClippedPhase(behind,behindPixels.dash);
    await call('setCount',0);await page.waitForFunction(()=>window.__authoredEdgeHarness.field.stats().branches===9);

    const performance=[];
    for(const count of [100,500]){
      await call('setCount',count);await page.waitForFunction(count=>window.__authoredEdgeHarness.field.stats().branches===count,count);
      await page.waitForTimeout(1000);await call('resetSamples');await page.waitForTimeout(2500);
      const sample=await page.evaluate(()=>({samples:window.__authoredEdgeHarness.samples,updateSamples:window.__authoredEdgeHarness.updateSamples,drawCalls:window.__authoredEdgeHarness.drawCalls,stats:window.__authoredEdgeHarness.field.stats()}));
      const sorted=[...sample.samples].sort((a,b)=>a-b);
      const updates=[...sample.updateSamples].sort((a,b)=>a-b);
      const result={branches:count,frames:sorted.length,p50:sorted[Math.floor(sorted.length*.5)],p95:sorted[Math.floor(sorted.length*.95)],
        updateP95:updates[Math.floor(updates.length*.95)],drawCalls:median(sample.drawCalls),segments:sample.stats.segments};
      assert.ok(result.frames>=15,'benchmark must record real frames');assert.ok(result.drawCalls<=2,'mixed widths, colours, opacity and patterns should stay batched');
      performance.push(result);
    }
    const graphics=await page.evaluate(()=>{
      const gl=document.querySelector('canvas').getContext('webgl2'),extension=gl?.getExtension('WEBGL_debug_renderer_info');
      return {userAgent:navigator.userAgent,devicePixelRatio,renderer:extension?gl.getParameter(extension.UNMASKED_RENDERER_WEBGL):null,
        vendor:extension?gl.getParameter(extension.UNMASKED_VENDOR_WEBGL):null};
    });
    fs.writeFileSync(path.join(evidence,'authored-edge-performance.json'),JSON.stringify({browser:browser.version(),headed:process.env.MAILUO_HEADED==='1',
      swiftshader,viewport:{width:1440,height:900},graphics,scenario:'mixed widths, patterns, opacity and colours; no role labels',performance},null,2));
    await page.close();
    const highDpi=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:2,reducedMotion:'reduce',locale:'zh-CN'});
    try{
      await highDpi.route('**/__f08_harness__',serve);
      const highPage=await highDpi.newPage();
      highPage.on('pageerror',error=>errors.push(String(error)));
      highPage.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await highPage.goto(base+'/__f08_harness__');
      await highPage.waitForFunction(()=>window.__authoredEdgeHarness?.ready&&window.__authoredEdgeHarness.field?.stats().branches===9,null,{timeout:20000});
      await highPage.waitForTimeout(400);
      const hiGeometry=await highPage.evaluate(()=>window.__authoredEdgeHarness.field.pickGeometry());
      const hi=await analyse(highPage,await highPage.screenshot({path:path.join(evidence,'authored-edge-dpr2.png')}),hiGeometry);
      assert.ok(coverage(hi.thin.profile)<=2&&coverage(hi.thick.profile)>=4,'CSS pixel widths must hold at devicePixelRatio 2');
      assert.ok(runs(hi.dash.run).filter(run=>run.on&&run.count>=8).length>=5,'dash spacing must hold at devicePixelRatio 2');
      const highLine=hiGeometry.find(item=>item.renderId==='thick'),highPoint={x:(highLine.from.x+highLine.to.x)/2,y:(highLine.from.y+highLine.to.y)/2+7};
      await highPage.mouse.click(highPoint.x,highPoint.y);
      assert.ok((await highPage.evaluate(()=>window.__authoredEdgeHarness.lastHit)).some(item=>item.renderId==='thick'),'CSS-pixel hit testing must hold at devicePixelRatio 2');
    }finally{await highDpi.close();}
    console.log('PASS pixel widths, patterns, colours, opacity, arrows, labels, updates, hidden picking and zoom');
    console.log('PASS CSS widths and dash spacing at devicePixelRatio 2');
    console.log('PERFORMANCE',JSON.stringify(performance));
    assert.deepEqual(errors,[]);
  }finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
