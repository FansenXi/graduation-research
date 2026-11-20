'use strict';

// Exercises the production App, its actual Canvas2D paths / 3D camera and the real workspace commands.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=(process.env.MAILUO_BASE_URL||'http://127.0.0.1:5178').replace(/\/$/,'');
const parent=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE||path.join(os.tmpdir(),'mailuo-f08-app'));
fs.mkdirSync(parent,{recursive:true});
const evidence=fs.mkdtempSync(path.join(parent,'app-'));
const raw=JSON.parse(fs.readFileSync(path.resolve('tests/fixtures/authored-view-two-layers.json'),'utf8'));
const binary=Buffer.from([0,255,195,169,13,10]);
const fixture={...raw,formatVersion:'0.5.2',custom:{keep:[null,2,1]},
  exchange:{format:'mailuo-exchange',version:1,origin:{kind:'archive',name:'原始材料.zip',size:binary.length,
    base64:binary.toString('base64'),sha256:createHash('sha256').update(binary).digest('hex')}}};
fixture.sourceVersions=[{sourceId:'source:letter',versionId:'v1',label:'誊本',pages:[{pageId:'p4',text:'甲乙来信'}]}];
fixture.citations=[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},
  locator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2},excerpt:'甲乙'},
  originalLocator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2}},status:'unverified'}];
fixture.records[0].opaqueRecord={annotation:'保留'};
for(const node of fixture.views[0].authoredDisplay.nodeDisplays){
  node.position={x:node.id.startsWith('node:a')?100:600,y:node.layerId==='layer:letters'?100:350};node.fixed=true;
}
fixture.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{
  defaults:{widthPx:1,line:'solid',opacity:1},
  layers:[{layerId:'layer:letters',style:{color:'#e8b150'}},{layerId:'layer:people',style:{color:'#48cfe0'}}],
  displays:[{displayId:'display:letter:people',style:{widthPx:3}}],
}};
const viewId=fixture.views[0].id,displayId='display:letter:letters',branchId='recipient';
const identity=(kind,id)=>JSON.stringify([kind,viewId,id]);
const hubA=identity('relation-display',displayId),hubB=identity('relation-display','display:letter:people');
const nodeA=identity('node-display','node:b:letters'),nodeB=identity('node-display','node:b:people');
const target={scope:'branch',displayId,branchId};
const values=[['widthPx',4],['line','dashed'],['color','#e85b50'],['opacity',.75],
  ['name','给乙的来信'],['roleLabels',true],['direction',{fromRole:'sender',toRole:'recipient'}]];
const operations=values.map(([property,value])=>({type:'view.style.set',viewId,kind:'edge',target,property,value}));
const input=path.join(evidence,'input-v2.json'),opsFile=path.join(evidence,'operations.json'),cliOut=path.join(evidence,'cli-v2.json');
fs.writeFileSync(input,JSON.stringify(fixture));fs.writeFileSync(opsFile,JSON.stringify(operations));
function cli(...args){
  const result=spawnSync(process.execPath,[path.resolve('tools/workspace-edit.mjs'),...args],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
cli('apply','--workspace',input,'--operations',opsFile,'--output',cliOut);
const expected=JSON.parse(fs.readFileSync(cliOut,'utf8'));
const explanation=cli('style','explain','--workspace',cliOut,'--view',viewId,'--display',displayId,'--branch',branchId,'--json').resolution;
assert.equal(explanation.style.widthPx,4);assert.equal(explanation.sources.widthPx.level,'branch');
assert.equal(explanation.direction.branchRole,'to');
const other=cli('style','explain','--workspace',cliOut,'--view',viewId,'--display','display:letter:people','--branch','recipient','--json').resolution;
assert.equal(other.style.widthPx,3);assert.equal(other.style.color,'#48cfe0');

async function observeAtlas(context){
  await context.addInitScript(()=>{
    const paths=new WeakMap(),proto=CanvasRenderingContext2D.prototype;
    const original={begin:proto.beginPath,move:proto.moveTo,line:proto.lineTo,stroke:proto.stroke,clear:proto.clearRect};
    const atlas=ctx=>!!ctx.canvas.dataset.atlasCanvas;
    const point=(ctx,x,y)=>{const m=ctx.getTransform(),dpr=Math.min(2,devicePixelRatio||1);
      return {x:(m.a*x+m.c*y+m.e)/dpr,y:(m.b*x+m.d*y+m.f)/dpr};};
    proto.clearRect=function(...args){if(atlas(this))window.__qaStylePaths=[];return original.clear.apply(this,args);};
    proto.beginPath=function(...args){if(atlas(this))paths.set(this,[]);return original.begin.apply(this,args);};
    proto.moveTo=function(x,y){if(atlas(this))paths.get(this)?.push(point(this,x,y));return original.move.call(this,x,y);};
    proto.lineTo=function(x,y){if(atlas(this))paths.get(this)?.push(point(this,x,y));return original.line.call(this,x,y);};
    proto.stroke=function(...args){const points=paths.get(this);
      if(atlas(this)&&points?.length===2){
        const scale=this.getTransform().a/Math.min(2,devicePixelRatio||1);
        window.__qaStylePaths.push({from:points[0],to:points[1],color:this.strokeStyle,width:this.lineWidth*scale,
          alpha:this.globalAlpha,dash:this.getLineDash().map(value=>value*scale)});
      }
      return original.stroke.apply(this,args);};
  });
}
async function linePositions(page,renderer){
  const canvas=renderer==='3d'?page.locator('[data-spatial-canvas]'):page.locator('[data-atlas-canvas]');
  await canvas.waitFor();
  let lines;
  if(renderer==='3d'){
    await page.waitForFunction(ids=>window.__spatialDebug?.ready&&ids.every(id=>window.__spatialDebug.diagnose()?.nodes
      .some(node=>node.renderId===id&&node.frame?.weight>.99&&node.screen.inFront)),[hubA,hubB,nodeA,nodeB]);
    lines=await page.evaluate(({hubA,hubB,nodeA,nodeB})=>{
      const nodes=window.__spatialDebug.diagnose().nodes,point=id=>nodes.find(node=>node.renderId===id).screen;
      return [{from:point(hubA),to:point(nodeA)},{from:point(hubB),to:point(nodeB)}];
    },{hubA,hubB,nodeA,nodeB});
  }else{
    await page.waitForFunction(()=>window.__qaStylePaths?.filter(line=>line.to.x-line.from.x>35).length>=2);
    lines=await page.evaluate(()=>{
      const lines=window.__qaStylePaths.filter(line=>line.to.x-line.from.x>35);
      return [lines.reduce((a,b)=>a.from.y<b.from.y?a:b),lines.reduce((a,b)=>a.from.y>b.from.y?a:b)];
    });
  }
  const box=await canvas.boundingBox();
  return lines.map(line=>({...line,from:{x:line.from.x+box.x,y:line.from.y+box.y},to:{x:line.to.x+box.x,y:line.to.y+box.y}}));
}
async function clickLine(page,renderer,index=0){
  const line=(await linePositions(page,renderer))[index];
  assert.ok(Math.hypot(line.to.x-line.from.x,line.to.y-line.from.y)>35);
  await page.mouse.click((line.from.x+line.to.x)/2,(line.from.y+line.to.y)/2);
}
async function exportRaw(page,decode){
  const pending=page.waitForEvent('download');await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
  const bytes=fs.readFileSync(await (await pending).path());return {bytes,raw:(await decode(bytes)).raw};
}
async function screenshotColours(page,screenshot,lines){
  return page.evaluate(async payload=>{
    const image=new Image();image.src='data:image/png;base64,'+payload.image;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const context=canvas.getContext('2d');context.drawImage(image,0,0);
    const bytes=context.getImageData(0,0,canvas.width,canvas.height).data,scale=image.width/innerWidth;
    return payload.lines.map((line,index)=>{
      const dx=line.to.x-line.from.x,dy=line.to.y-line.from.y,length=Math.hypot(dx,dy),ux=dx/length,uy=dy/length;
      let coloured=0;
      for(let d=length*.2;d<length*.7;d++)for(let offset=-2;offset<=2;offset++){
        const x=Math.round((line.from.x+ux*d-uy*offset)*scale),y=Math.round((line.from.y+uy*d+ux*offset)*scale),i=(y*canvas.width+x)*4;
        const [r,g,b]=[bytes[i],bytes[i+1],bytes[i+2]];
        if(index===0?r>g+35&&r>b+35:b>r+25&&g>r+25)coloured++;
      }
      return coloured;
    });
  },{image:screenshot.toString('base64'),lines});
}
async function run(){
  const {decodePackArchiveV2}=await import('../../dist/package-io/src/index.js');
  const browser=await chromium.launch({...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'}),
    headless:process.env.MAILUO_HEADED!=='1',args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const results=[];
  try{
    for(const renderer of ['2d','3d']){
      const context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1,locale:'zh-CN',reducedMotion:'reduce'});
      await observeAtlas(context);
      const page=await context.newPage(),errors=[];
      page.on('pageerror',error=>errors.push(String(error)));
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await page.goto(base+`/?workspace=f08-app-${renderer}&renderer=${renderer}&quality=lite`);
      await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});
      await page.getByRole('status').filter({hasText:'已导入 2 条对象记录'}).waitFor();
      await linePositions(page,renderer);
      await page.getByRole('button',{name:'总体',exact:true}).click();
      if(renderer==='3d')await page.waitForFunction(()=>!window.__spatialDebug?.snapshot()?.animating);
      await page.waitForTimeout(800); // CanvasAtlas fit uses a 480 ms camera animation.
      const originalLines=await linePositions(page,renderer);
      await clickLine(page,renderer);
      const scope=page.getByLabel('当前关系线',{exact:true});
      await scope.getByText('收件人',{exact:true}).waitFor();
      assert.match(await scope.innerText(),/通信/);assert.match(await scope.innerText(),/乙/);
      assert.match(await page.getByRole('region',{name:'选中关系'}).innerText(),/发件人/);
      assert.match(await page.getByRole('region',{name:'选中关系'}).innerText(),/收件人/);
      await scope.getByText('技术信息',{exact:true}).click();
      await scope.getByText(displayId,{exact:true}).waitFor();
      await page.getByRole('button',{name:'编辑线条样式',exact:true}).click();
      const panel=page.getByRole('complementary',{name:'关系线样式'});
      await panel.waitFor();
      const row=property=>panel.getByRole('group',{name:property+'属性',exact:true});
      const set=async(property,value)=>{
        const group=row(property),input=group.getByLabel(property+'值');
        if(property==='线型'||property==='角色标签')await input.selectOption(value);else await input.fill(String(value));
        await group.getByRole('button',{name:'设置'+property,exact:true}).click();
      };
      await set('线宽','7');
      await panel.getByRole('button',{name:'取消',exact:true}).click();
      await panel.waitFor({state:'detached'});
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,fixture,'cancel must not write');
      await page.getByRole('button',{name:'编辑线条样式',exact:true}).click();await panel.waitFor();
      await set('线宽','4');await set('线型','dashed');await set('颜色','#e85b50');await set('不透明度','75');
      await set('名称','给乙的来信');await set('角色标签','true');
      const direction=row('方向');
      await direction.getByLabel('方向值').selectOption('arrow');
      await direction.getByLabel('起点角色').selectOption('sender');
      await direction.getByLabel('终点角色').selectOption('recipient');
      await direction.getByRole('button',{name:'设置方向',exact:true}).click();
      assert.match(await direction.innerText(),/发件人 → 收件人/);
      await row('线宽').scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(evidence,`${renderer}-panel.png`)});
      await panel.getByRole('button',{name:'保存样式',exact:true}).click();
      await panel.waitFor({state:'detached'});
      await page.getByRole('status').filter({hasText:'已保存线条样式'}).waitFor();
      let exported=await exportRaw(page,decodePackArchiveV2);
      assert.deepEqual(exported.raw,expected,`${renderer}: GUI and V2 CLI must produce the same workspace`);
      await page.getByRole('button',{name:'编辑线条样式',exact:true}).click();await panel.waitFor();
      await panel.getByRole('button',{name:'撤销视图修改',exact:true}).click();
      await page.getByRole('status').filter({hasText:'已撤销视图修改'}).waitFor();
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,fixture,'undo restores the view exactly');
      await panel.getByRole('button',{name:'重做视图修改',exact:true}).click();
      await page.getByRole('status').filter({hasText:'已重做视图修改'}).waitFor();
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,expected,'redo restores the style exactly');
      await panel.getByRole('button',{name:'取消',exact:true}).click();
      await page.getByRole('button',{name:'关闭关系详情'}).click();
      await page.waitForTimeout(600);
      const lines=await linePositions(page,renderer);
      for(let index=0;index<lines.length;index++)for(const end of ['from','to'])
        assert.ok(Math.hypot(lines[index][end].x-originalLines[index][end].x,lines[index][end].y-originalLines[index][end].y)<2,
          `${renderer}: style edits must retain the camera and visible geometry: ${JSON.stringify({before:originalLines[index][end],after:lines[index][end]})}`);
      const shot=await page.screenshot({path:path.join(evidence,`${renderer}-styled.png`)}),colours=await screenshotColours(page,shot,lines);
      assert.ok(colours[0]>20&&colours[1]>20,`${renderer}: both styled and untouched display should be visible`);
      if(renderer==='2d'){
        const actual=await page.evaluate(()=>window.__qaStylePaths);
        const red=actual.find(line=>line.color==='#e85b50'&&line.to.x-line.from.x>35);
        const cyan=actual.find(line=>line.color==='#48cfe0'&&line.to.x-line.from.x>35);
        assert.ok(red&&Math.abs(red.width-4)<.1&&Math.abs(red.alpha-.75)<.01&&red.dash.length===2);
        assert.ok(cyan&&Math.abs(cyan.width-3)<.1&&cyan.alpha===1);
      }
      await clickLine(page,renderer);await page.getByRole('button',{name:'编辑线条样式',exact:true}).click();await panel.waitFor();
      await row('线宽').getByLabel('线宽值').fill('9');
      assert.equal(await panel.getByRole('button',{name:'保存样式'}).isDisabled(),true);
      await panel.getByLabel('作用范围').selectOption('display');
      assert.equal(await panel.getByLabel('作用范围').inputValue(),'branch','unfinished input blocks a scope change');
      await clickLine(page,renderer,1);
      await panel.getByRole('alert').filter({hasText:'视图、数据或选中关系已变化'}).waitFor();
      assert.equal(await row('线宽').getByLabel('线宽值').inputValue(),'9','unstaged input survives selection changes');
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,expected);
      await panel.getByRole('button',{name:'放弃草稿并重新加载'}).click();
      await panel.getByText(/人物.*收件人/).waitFor();
      await panel.getByRole('button',{name:'取消',exact:true}).click();
      await page.getByRole('button',{name:'关闭关系详情'}).click();
      await clickLine(page,renderer);await page.getByRole('button',{name:'编辑线条样式',exact:true}).click();await panel.waitFor();
      await row('线宽').getByLabel('线宽值').fill('11');
      await page.getByLabel('当前视图',{exact:true}).selectOption('view:legacy');
      await panel.getByRole('alert').filter({hasText:'视图、数据或选中关系已变化'}).waitFor();
      assert.equal(await row('线宽').getByLabel('线宽值').inputValue(),'11','unstaged input survives view changes');
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,expected);
      await panel.getByRole('button',{name:'取消',exact:true}).click();
      await page.getByLabel('当前视图',{exact:true}).selectOption(viewId);
      await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
      await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
      await page.reload();
      exported=await exportRaw(page,decodePackArchiveV2);
      assert.deepEqual(exported.raw,expected,'reload keeps V2 edits and untouched citation resources');
      fs.writeFileSync(path.join(evidence,`${renderer}-saved.zip`),exported.bytes);
      const second=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
      const fresh=await second.newPage();await fresh.goto(base+`/?workspace=f08-reopen-${renderer}&renderer=${renderer}`);
      await fresh.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'saved.zip',mimeType:'application/zip',buffer:exported.bytes});
      await fresh.getByRole('status').filter({hasText:'已导入 2 条对象记录'}).waitFor();
      assert.deepEqual((await exportRaw(fresh,decodePackArchiveV2)).raw,expected,'ZIP reopens in an independent workspace');
      await second.close();assert.deepEqual(errors,[]);
      results.push({renderer,colours,zipBytes:exported.bytes.length});await context.close();
    }
    fs.writeFileSync(path.join(evidence,'results.json'),JSON.stringify({browser:browser.version(),
      headed:process.env.MAILUO_HEADED==='1',results},null,2));
    console.log('PASS real 2D/3D style panel, cancel, undo/redo, stale drafts, V2 ZIP and CLI parity');
    console.log('EVIDENCE',evidence);
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
