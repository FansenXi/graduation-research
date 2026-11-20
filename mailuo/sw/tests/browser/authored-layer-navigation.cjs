'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const sample=require('../fixtures/authored-view-two-layers.json');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:8299/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const identity=id=>JSON.stringify(['node-display',sample.views[0].id,id]);

async function clickDisplay(page,id,renderer){
  if(renderer==='2d')await page.evaluate(async()=>{
    let previous,stable=0;
    for(let frame=0;frame<180&&stable<4;frame++){
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const value=window.__layerNavigationMatrix;
      stable=value&&previous&&Math.abs(value.x-previous.x)<.01&&Math.abs(value.y-previous.y)<.01&&Math.abs(value.scale-previous.scale)<.0001?stable+1:0;
      previous=value&&{...value};
    }
  });
  else await page.waitForFunction(()=>window.__spatialDebug?.snapshot()&&!window.__spatialDebug.snapshot().animating);
  const screen=renderer==='2d'?await page.waitForFunction(point=>{
    const matrix=window.__layerNavigationMatrix;
    return matrix?{x:matrix.x+matrix.scale*point.x,y:matrix.y+matrix.scale*point.y}:false;
  },sample.views[0].authoredDisplay.nodeDisplays.find(node=>node.id===id).position).then(handle=>handle.jsonValue()):
    await page.waitForFunction(renderId=>{
    const node=window.__spatialDebug?.diagnose()?.nodes.find(candidate=>candidate.renderId===renderId);
    return node?.frame?.weight>.99&&node.screen.inFront?node.screen:null;
  },identity(id)).then(handle=>handle.jsonValue());
  const canvas=page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();
  const bounds=await canvas.boundingBox();
  const target=await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.outerHTML.slice(0,180),{x:bounds.x+screen.x,y:bounds.y+screen.y});
  await page.mouse.click(bounds.x+screen.x,bounds.y+screen.y);
  return {screen,target};
}

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    for(const renderer of ['2d','3d']){
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
    await page.addInitScript(()=>{
      const fillText=CanvasRenderingContext2D.prototype.fillText;
      const clearRect=CanvasRenderingContext2D.prototype.clearRect,arc=CanvasRenderingContext2D.prototype.arc;
      CanvasRenderingContext2D.prototype.clearRect=function(...args){
        if(this.canvas.dataset.atlasCanvas)window.__layerNavigationArcs=[];
        return clearRect.apply(this,args);
      };
      CanvasRenderingContext2D.prototype.arc=function(x,y,...args){
        if(this.canvas.dataset.atlasCanvas){
          const matrix=this.getTransform(),ratio=Math.min(2,devicePixelRatio||1);
          window.__layerNavigationArcs?.push({world:{x,y},screen:{x:(matrix.a*x+matrix.c*y+matrix.e)/ratio,y:(matrix.b*x+matrix.d*y+matrix.f)/ratio}});
        }
        return arc.call(this,x,y,...args);
      };
      CanvasRenderingContext2D.prototype.fillText=function(...args){
        if(this.canvas.dataset.atlasCanvas){
          const matrix=this.getTransform(),ratio=Math.min(2,devicePixelRatio||1);
          window.__layerNavigationMatrix={x:matrix.e/ratio,y:matrix.f/ratio,scale:matrix.a/ratio};
        }
        return fillText.apply(this,args);
      };
    });
    await page.goto(new URL(`?renderer=${renderer}`,base).href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(path.join(__dirname,'../fixtures/authored-view-two-layers.json'));
    const layers=page.getByRole('group',{name:'当前视图图层'});
    const people=layers.getByRole('button',{name:/^(显示|隐藏)「人物」$/});
    await people.click();
    await page.getByRole('status').filter({hasText:'已隐藏「人物」'}).waitFor();
    await page.getByRole('button',{name:'编辑图层',exact:true}).click();
    const panel=page.getByRole('complementary',{name:'图层编辑器'});
    const editor=panel.getByRole('group',{name:'层间对应'});
    for(const person of ['甲','乙']){
      await editor.getByRole('combobox',{name:'上层',exact:true}).selectOption({label:'通信'});
      await editor.getByRole('combobox',{name:'上层起点',exact:true}).selectOption({label:person});
      await editor.getByRole('combobox',{name:'下层',exact:true}).selectOption({label:'人物'});
      await editor.getByRole('combobox',{name:'下层目标',exact:true}).selectOption({label:person});
      await editor.getByRole('button',{name:'添加对应'}).click();
    }
    await panel.getByRole('button',{name:'保存图层',exact:true}).click();
    await panel.waitFor({state:'hidden'});
    const canvas=page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();
    await canvas.waitFor();
    const bounds=await canvas.boundingBox();
    await page.getByRole('button',{name:'预览',exact:true}).click();
    await page.mouse.move(bounds.x+bounds.width*.53,bounds.y+bounds.height*.49);
    const initialZoom=await page.waitForFunction(renderer=>renderer==='2d'
      ?window.__layerNavigationMatrix?.scale:window.__spatialDebug?.snapshot()?.zoom,renderer).then(result=>result.jsonValue());
    await page.mouse.wheel(0,400);
    await page.waitForFunction(({renderer,initialZoom})=>{
      const live=renderer==='2d'?window.__layerNavigationMatrix?.scale:window.__spatialDebug?.snapshot()?.zoom;
      return live<initialZoom*.85;
    },{renderer,initialZoom});
    await clickDisplay(page,'node:a:letters',renderer);
    const navigation=page.getByRole('group',{name:'图层导航'});
    const selection=page.getByRole('region',{name:'选中节点操作'});
    await selection.getByText('通信',{exact:true}).waitFor();
    const beforeFit=await page.evaluate(renderer=>renderer==='2d'?window.__layerNavigationMatrix.scale:window.__spatialDebug.snapshot().camera.distance,renderer);
    await page.getByRole('button',{name:'总体',exact:true}).click();
    await page.waitForFunction(({renderer,beforeFit})=>renderer==='2d'
      ?Math.abs(window.__layerNavigationMatrix.scale-beforeFit)>.02
      :!window.__spatialDebug.snapshot().animating&&Math.abs(window.__spatialDebug.snapshot().camera.distance-beforeFit)>.02,
    {renderer,beforeFit});
    assert.equal(await selection.getByText('通信',{exact:true}).isVisible(),true);
    assert.equal(await navigation.getByRole('button',{name:'返回上一步',exact:true}).count(),0);
    await navigation.getByRole('button',{name:'进入 人物 · 甲',exact:true}).click();
    await selection.getByText('人物',{exact:true}).waitFor();
    assert.equal(await people.getAttribute('aria-pressed'),'false');
    // The 2D camera's focus transition continues after the selected-layer label updates.
    if(renderer==='2d')await page.waitForTimeout(650);
    const clicked=await clickDisplay(page,'node:b:people',renderer);
    try{await selection.getByText('乙',{exact:true}).waitFor({timeout:5000});}
    catch(error){
      console.error('navigation selection diagnostics',JSON.stringify({renderer,clicked,selection:await selection.allTextContents(),navigation:await navigation.allTextContents(),
        spatial:await page.evaluate(()=>window.__spatialDebug?.diagnose?.()),arcs:await page.evaluate(()=>window.__layerNavigationArcs),
        matrix:await page.evaluate(()=>window.__layerNavigationMatrix)}));
      throw error;
    }
    if(renderer==='2d')await page.waitForFunction(({width,height})=>{
      const matrix=window.__layerNavigationMatrix;
      return matrix&&Math.abs(matrix.x+matrix.scale*115-width/2)<1&&Math.abs(matrix.y+matrix.scale*120-height/2)<1;
    },{width:bounds.width,height:bounds.height},{timeout:4000});
    await navigation.getByRole('button',{name:'缩回到 通信 · 乙',exact:true}).click();
    await selection.getByText('通信',{exact:true}).waitFor();
    await selection.getByText('乙',{exact:true}).waitFor();
    await navigation.getByRole('button',{name:'返回上一步',exact:true}).click();
    await selection.getByText('人物',{exact:true}).waitFor();
    await selection.getByText('乙',{exact:true}).waitFor();
    await navigation.getByRole('button',{name:'返回上一步',exact:true}).click();
    await selection.getByText('通信',{exact:true}).waitFor();
    await selection.getByText('甲',{exact:true}).waitFor();
    await page.mouse.move(bounds.x+bounds.width*.53,bounds.y+bounds.height*.49);
    await page.mouse.wheel(0,-260);
    await page.mouse.wheel(0,-260);
    await selection.getByText('人物',{exact:true}).waitFor();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await clickDisplay(page,'node:b:people',renderer);
    await navigation.getByRole('button',{name:'缩回到 通信 · 乙',exact:true}).waitFor();
    await page.mouse.move(bounds.x+bounds.width*.53,bounds.y+bounds.height*.49);
    await page.mouse.wheel(0,260);
    await page.mouse.wheel(0,260);
    await selection.getByText('通信',{exact:true}).waitFor();
    await selection.getByText('乙',{exact:true}).waitFor();
    if(evidence){
      fs.mkdirSync(evidence,{recursive:true});
      await page.screenshot({path:path.join(evidence,`layer-navigation-return-${renderer}.png`)});
    }
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
    const files=decodeZip(fs.readFileSync(await (await download).path()));
    assert.deepEqual(JSON.parse(files['relations.json']),sample.relations);
    const views=JSON.parse(files['views.json']);
    assert.equal(views[0].authoredDisplay.layers.find(layer=>layer.name==='人物').visible,false);
    assert.deepEqual(views[0].authoredDisplay.transitions.map(({upperNodeDisplayId,lowerNodeDisplayId})=>[upperNodeDisplayId,lowerNodeDisplayId]),
      [['node:a:letters','node:a:people'],['node:b:letters','node:b:people']]);
    await page.close();
    console.log(`PASS ${renderer} authored layer navigation by button and wheel, temporary visibility, focus-based return, history and ZIP`);
    }
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
