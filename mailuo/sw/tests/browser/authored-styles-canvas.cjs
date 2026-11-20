'use strict';

// The 3D path runs the real application without changes. Until CanvasAtlas is wired by the
// integrator, MAILUO_F08_2D_SHIM=1 injects only the proposed 2D calls into Vite's response.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=(process.env.MAILUO_BASE_URL||'http://127.0.0.1:5177').replace(/\/$/,'');
const parent=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE||path.join(os.tmpdir(),'mailuo-f08-render'));
fs.mkdirSync(parent,{recursive:true});
const evidence=fs.mkdtempSync(path.join(parent,'run-'));
const fixture=JSON.parse(fs.readFileSync(path.resolve('tests/fixtures/authored-view-two-layers.json'),'utf8'));
const viewId=fixture.views[0].id;
const identity=(kind,...parts)=>JSON.stringify([kind,viewId,...parts]);
const hubA=identity('relation-display','display:letter:letters'),hubB=identity('relation-display','display:letter:people');
const nodeA=identity('node-display','node:b:letters'),nodeB=identity('node-display','node:b:people');
const leftA=identity('node-display','node:a:letters'),leftB=identity('node-display','node:a:people');
const lineA=identity('relation-branch','display:letter:letters','recipient');
const lineB=identity('relation-branch','display:letter:people','recipient');
const operation=(target,property,value)=>({type:'view.style.set',viewId,kind:'edge',target,property,value});
for(const node of fixture.views[0].authoredDisplay.nodeDisplays){
  const x=node.id.startsWith('node:a')?100:600,y=node.layerId==='layer:letters'?100:350;
  node.position={x,y};node.fixed=true;
}
const operations=[
  operation({scope:'view'},'widthPx',1),operation({scope:'view'},'line','solid'),
  operation({scope:'view'},'opacity',1),operation({scope:'view'},'roleLabels',true),
  operation({scope:'view'},'direction',{fromRole:'sender',toRole:'recipient'}),
  operation({scope:'layer',layerId:'layer:letters'},'widthPx',2),
  operation({scope:'layer',layerId:'layer:letters'},'color','#e85b50'),
  operation({scope:'layer',layerId:'layer:people'},'color','#48cfe0'),
  operation({scope:'display',displayId:'display:letter:letters'},'widthPx',4),
  operation({scope:'display',displayId:'display:letter:letters'},'name','邮件'),
  operation({scope:'branch',displayId:'display:letter:letters',branchId:'sender'},'line','dotted'),
  operation({scope:'branch',displayId:'display:letter:letters',branchId:'author'},'line','dotted'),
  operation({scope:'branch',displayId:'display:letter:people',branchId:'sender'},'line','dashed'),
  operation({scope:'branch',displayId:'display:letter:people',branchId:'author'},'line','dashed'),
];
const workspaceFile=path.join(evidence,'input.json'),opsFile=path.join(evidence,'operations.json'),outFile=path.join(evidence,'styled.json');
fs.writeFileSync(workspaceFile,JSON.stringify(fixture));fs.writeFileSync(opsFile,JSON.stringify(operations));
function cli(...args){
  const result=spawnSync(process.execPath,[path.resolve('tools/workspace-edit.mjs'),...args],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);return result.stdout;
}
cli('apply','--workspace',workspaceFile,'--operations',opsFile,'--output',outFile);
const styled=JSON.parse(fs.readFileSync(outFile,'utf8'));
assert.deepEqual(styled.records,fixture.records);assert.deepEqual(styled.relations,fixture.relations);
assert.deepEqual(styled.views[1],fixture.views[1]);
const explained=JSON.parse(cli('style','explain','--workspace',outFile,'--view',viewId,'--display','display:letter:letters','--branch','recipient','--json')).resolution;
assert.equal(explained.style.widthPx,4);assert.equal(explained.sources.widthPx.level,'display');
assert.equal(explained.style.color,'#e85b50');assert.equal(explained.sources.color.level,'layer');
assert.equal(explained.direction.branchRole,'to');
const clearFile=path.join(evidence,'clear-operation.json'),clearedFile=path.join(evidence,'cleared.json');
fs.writeFileSync(clearFile,JSON.stringify([{type:'view.style.clear',viewId,kind:'edge',
  target:{scope:'display',displayId:'display:letter:letters'},property:'widthPx'}]));
cli('apply','--workspace',outFile,'--operations',clearFile,'--output',clearedFile);
const cleared=JSON.parse(fs.readFileSync(clearedFile,'utf8'));
const inherited=JSON.parse(cli('style','explain','--workspace',clearedFile,'--view',viewId,'--display','display:letter:letters','--branch','recipient','--json')).resolution;
assert.equal(inherited.style.widthPx,2);assert.equal(inherited.sources.widthPx.level,'layer');
assert.equal(inherited.style.color,'#e85b50');assert.equal(inherited.sources.color.level,'layer');
assert.deepEqual(cleared.records,styled.records);assert.deepEqual(cleared.relations,styled.relations);
assert.deepEqual(cleared.views[1],styled.views[1]);

function replaceOnce(source,needle,value){
  const first=source.indexOf(needle);assert.ok(first>=0,`2D shim target missing: ${needle}`);
  assert.equal(source.indexOf(needle,first+needle.length),-1,`2D shim target ambiguous: ${needle}`);
  return source.slice(0,first)+value+source.slice(first+needle.length);
}
function with2dShim(source){
  source=`import {buildAuthoredCanvasEdgeStyles as __styles} from '/src/authored-edge-styles.ts';\nimport {drawAuthoredCanvasEdge as __draw,drawAuthoredCanvasLabels as __labels} from '/src/authored-canvas-edges.ts';\nimport {pickAuthoredEdgeGeometry as __pick} from '/src/authored-edge-geometry.ts';\n`+source;
  source=replaceOnce(source,'const drawnRelations = useRef([]);','const drawnRelations = useRef([]); const __authoredDrawn = useRef([]);');
  source=replaceOnce(source,'const drawn = [];','const drawn = []; const __drawn = []; const __styleMap = points ? __styles(layout, records, [...work.editor.snapshot.relations.values()])?.styles : undefined;');
  const active='const active = branchId ? edge.renderId === branchId : relationId === edge.relationId;';
  source=replaceOnce(source,active,active+`\n        if (points && __styleMap) { const value=__styleMap.get(edge.renderId); if(value){const result=__draw(ctx,edge,a,b,value,cam,1,active); if(result)__drawn.push(result);} continue; }`);
  source=replaceOnce(source,'drawnRelations.current = drawn;','drawnRelations.current = drawn; __authoredDrawn.current=__drawn;');
  source=replaceOnce(source,'ctx.setTransform(1, 0, 0, 1, 0, 0);','__labels(ctx,__drawn,cam); ctx.setTransform(1, 0, 0, 1, 0, 0);');
  const old=`const hits = closestRelationLines(drawnRelations.current.map((line) => ({
      relationId: line.relationId,
      renderId: line.renderId,
      distanceSquared: segmentDistanceSquared(local, line.from, line.to) * cam.scale ** 2
    })));`;
  source=replaceOnce(source,old,`const hits = displayPositions ? __pick(p,__authoredDrawn.current.map(item=>item.geometry),new Set(projection.edges.map(edge=>edge.renderId)),()=>true) : closestRelationLines(drawnRelations.current.map((line) => ({
      relationId: line.relationId,
      renderId: line.renderId,
      distanceSquared: segmentDistanceSquared(local, line.from, line.to) * cam.scale ** 2
    })));`);
  return source;
}

async function sampleProfiles(page,screenshot,lines){
  return page.evaluate(async payload=>{
    const image=new Image();image.src='data:image/png;base64,'+payload.image;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const context=canvas.getContext('2d');context.drawImage(image,0,0);
    const data=context.getImageData(0,0,canvas.width,canvas.height).data,scale=image.width/innerWidth;
    const rgb=(x,y)=>{const at=(Math.round(y*scale)*canvas.width+Math.round(x*scale))*4;return [...data.slice(at,at+3)];};
    return payload.lines.map(line=>{
      const dx=line.to.x-line.from.x,dy=line.to.y-line.from.y,length=Math.hypot(dx,dy),ux=dx/length,uy=dy/length;
      const x=line.from.x+dx*.35,y=line.from.y+dy*.35,background=rgb(x-uy*15,y+ux*15);
      const profile=[];for(let offset=-8;offset<=8;offset++){
        const sample=rgb(x-uy*offset,y+ux*offset);profile.push(Math.max(...sample.map((value,i)=>Math.abs(value-background[i]))));
      }
      return {profile,sample:rgb(x,y),background};
    });
  },{image:screenshot.toString('base64'),lines});
}
async function samplePatterns(page,screenshot,lines){
  return page.evaluate(async payload=>{
    const image=new Image();image.src='data:image/png;base64,'+payload.image;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const context=canvas.getContext('2d');context.drawImage(image,0,0);
    const data=context.getImageData(0,0,canvas.width,canvas.height).data,scale=image.width/innerWidth;
    const rgb=(x,y)=>{const at=(Math.round(y*scale)*canvas.width+Math.round(x*scale))*4;return [...data.slice(at,at+3)];};
    return payload.lines.map((line,index)=>{
      const dx=line.to.x-line.from.x,dy=line.to.y-line.from.y,length=Math.hypot(dx,dy),ux=dx/length,uy=dy/length;
      let on=0,off=0;
      for(let distance=length*.18;distance<length*.58;distance++){
        const x=line.from.x+ux*distance,y=line.from.y+uy*distance,bg=rgb(x-uy*8,y+ux*8);
        let contrast=0;
        for(let cross=-2;cross<=2;cross++){
          const value=rgb(x-uy*cross,y+ux*cross);
          contrast=Math.max(contrast,index===0?value[0]-bg[0]:value[2]-bg[2]);
        }
        if(contrast>22)on++;else off++;
      }
      return {on,off};
    });
  },{image:screenshot.toString('base64'),lines});
}
const sum=values=>values.reduce((a,b)=>a+b,0);

async function run(){
  const browser=await chromium.launch({...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'}),
    headless:process.env.MAILUO_HEADED!=='1',args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const results=[];
  try{
    for(const renderer of ['3d','2d'])for(const variant of ['styled','cleared']){
      const context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1,locale:'zh-CN',reducedMotion:'reduce'});
      const errors=[];let injected=false;
      if(renderer==='2d'&&process.env.MAILUO_F08_2D_SHIM==='1')await context.route('**/src/App.tsx*',async route=>{
        const response=await route.fetch(),body=with2dShim(await response.text());injected=true;
        await route.fulfill({response,body});
      });
      if(renderer==='2d')await context.addInitScript(()=>{
        const paths=new WeakMap(),original={begin:CanvasRenderingContext2D.prototype.beginPath,move:CanvasRenderingContext2D.prototype.moveTo,
          line:CanvasRenderingContext2D.prototype.lineTo,stroke:CanvasRenderingContext2D.prototype.stroke,clear:CanvasRenderingContext2D.prototype.clearRect,
          text:CanvasRenderingContext2D.prototype.fillText};
        const isAtlas=ctx=>!!ctx.canvas.dataset.atlasCanvas;
        const point=(ctx,x,y)=>{const m=ctx.getTransform(),dpr=Math.min(2,devicePixelRatio||1);return {x:(m.a*x+m.c*y+m.e)/dpr,y:(m.b*x+m.d*y+m.f)/dpr};};
        CanvasRenderingContext2D.prototype.clearRect=function(...args){if(isAtlas(this)){window.__qaAtlasPaths=[];window.__qaAtlasTexts=[];}return original.clear.apply(this,args);};
        CanvasRenderingContext2D.prototype.beginPath=function(...args){if(isAtlas(this))paths.set(this,[]);return original.begin.apply(this,args);};
        CanvasRenderingContext2D.prototype.moveTo=function(x,y){if(isAtlas(this))paths.get(this)?.push(point(this,x,y));return original.move.call(this,x,y);};
        CanvasRenderingContext2D.prototype.lineTo=function(x,y){if(isAtlas(this))paths.get(this)?.push(point(this,x,y));return original.line.call(this,x,y);};
        CanvasRenderingContext2D.prototype.stroke=function(...args){
          const points=paths.get(this);if(isAtlas(this)&&points?.length===2)window.__qaAtlasPaths.push({from:points[0],to:points[1],color:this.strokeStyle});
          return original.stroke.apply(this,args);
        };
        CanvasRenderingContext2D.prototype.fillText=function(text,...args){if(isAtlas(this))window.__qaAtlasTexts.push({text:String(text),position:point(this,args[0],args[1])});return original.text.call(this,text,...args);};
      });
      const page=await context.newPage();
      page.on('pageerror',error=>errors.push(String(error)));
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await page.goto(base+`/?workspace=f08-${renderer}-${variant}&renderer=${renderer}&quality=lite`);
      await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'styles.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(variant==='styled'?styled:cleared))});
      await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
      const layers=page.getByRole('group',{name:'当前视图图层'});
      await layers.getByRole('button',{name:'通信',exact:true}).waitFor();
      const canvas=renderer==='3d'?page.locator('[data-spatial-canvas]'):page.locator('[data-atlas-canvas]');
      await canvas.waitFor();
      if(renderer==='3d'){
        await page.waitForFunction(ids=>window.__spatialDebug?.ready&&ids.every(id=>window.__spatialDebug.diagnose()?.nodes.some(node=>node.renderId===id&&node.frame?.weight>.99&&node.screen.inFront)),[hubA,hubB,nodeA,nodeB]);
        await page.getByRole('button',{name:'总体',exact:true}).click();
        await page.waitForFunction(()=>!window.__spatialDebug?.snapshot()?.animating);
        await page.waitForTimeout(500);
        await page.locator('[data-authored-edge-label]').filter({hasText:'邮件 · recipient'}).first().waitFor();
        const sender=await page.locator('[data-authored-edge-label]').filter({hasText:'邮件 · sender'}).first().boundingBox();
        const author=await page.locator('[data-authored-edge-label]').filter({hasText:'邮件 · author'}).first().boundingBox();
        assert.ok(sender&&author&&Math.abs(sender.y-author.y)>=15,'coincident 3D branch labels must remain separately legible');
      }else{
        assert.ok(process.env.MAILUO_F08_2D_SHIM!=='1'||injected,'the optional test shim must actually be applied');
        await page.waitForFunction(()=>['#e85b50','#48cfe0'].every(color=>window.__qaAtlasPaths?.some(line=>line.color===color&&line.to.x-line.from.x>35)));
        const texts=await page.evaluate(()=>window.__qaAtlasTexts);
        assert.ok(texts.some(item=>item.text==='邮件 · recipient'),'2D role text must be drawn on the canvas');
        const sender=texts.find(item=>item.text==='邮件 · sender'),author=texts.find(item=>item.text==='邮件 · author');
        assert.ok(sender&&author&&Math.abs(sender.position.y-author.position.y)>=15,'coincident 2D branch labels must remain separately legible');
      }
      await page.waitForTimeout(600);
      const rect=await canvas.boundingBox();
      const lines=renderer==='3d'?await page.evaluate(({hubA,hubB,nodeA,nodeB})=>{
        const nodes=window.__spatialDebug.diagnose().nodes;
        const point=id=>nodes.find(node=>node.renderId===id).screen;
        return [{from:point(hubA),to:point(nodeA)},{from:point(hubB),to:point(nodeB)}];
      },{hubA,hubB,nodeA,nodeB}):await page.evaluate(()=>['#e85b50','#48cfe0'].map(color=>window.__qaAtlasPaths.find(line=>line.color===color&&line.to.x-line.from.x>35)));
      for(const line of lines){line.from.x+=rect.x;line.from.y+=rect.y;line.to.x+=rect.x;line.to.y+=rect.y;}
      assert.ok(lines.every(line=>Math.hypot(line.to.x-line.from.x,line.to.y-line.from.y)>35));
      const patternLines=renderer==='3d'?await page.evaluate(({hubA,hubB,leftA,leftB})=>{
        const nodes=window.__spatialDebug.diagnose().nodes,point=id=>nodes.find(node=>node.renderId===id).screen;
        return [{from:point(hubA),to:point(leftA)},{from:point(hubB),to:point(leftB)}];
      },{hubA,hubB,leftA,leftB}):await page.evaluate(()=>['#e85b50','#48cfe0'].map(color=>window.__qaAtlasPaths.find(line=>line.color===color&&line.to.x-line.from.x< -35)));
      for(const line of patternLines){line.from.x+=rect.x;line.from.y+=rect.y;line.to.x+=rect.x;line.to.y+=rect.y;}
      const shot=await page.screenshot({path:path.join(evidence,`${renderer}-${variant}.png`)}),profiles=await sampleProfiles(page,shot,lines),patterns=await samplePatterns(page,shot,patternLines);
      fs.writeFileSync(path.join(evidence,`${renderer}-${variant}-pixels.json`),JSON.stringify({profiles,patterns},null,2));
      if(variant==='styled')assert.ok(sum(profiles[0].profile)>sum(profiles[1].profile)*1.6,`${renderer}: 4px display must be visibly wider than the 1px layer`);
      assert.ok(patterns.every(pattern=>pattern.on>4&&pattern.off>4),`${renderer}: dotted and dashed branches must contain visible marks and gaps`);
      assert.ok(profiles[0].sample[0]>profiles[0].sample[1]+35,`${renderer}: layer A should be red`);
      assert.ok(profiles[1].sample[2]>profiles[1].sample[0]+25,`${renderer}: layer B should be cyan`);
      const target=lines[0],hit={x:target.from.x+(target.to.x-target.from.x)*.5,y:target.from.y+(target.to.y-target.from.y)*.5};
      await page.mouse.click(hit.x,hit.y);
      const scope=page.getByLabel('当前关系线',{exact:true});
      await scope.getByText('display:letter:letters',{exact:true}).waitFor();
      await scope.getByText('recipient',{exact:true}).first().waitFor();
      await page.getByRole('button',{name:'关闭关系详情'}).click();
      await layers.getByRole('button',{name:'通信',exact:true}).click();
      await page.getByRole('status').filter({hasText:'已隐藏「通信」'}).waitFor();
      await page.mouse.click(hit.x,hit.y);
      assert.equal(await page.getByLabel('当前关系线',{exact:true}).count(),0,`${renderer}: hidden branch must not be selectable`);
      assert.deepEqual(errors,[]);
      const stats=renderer==='3d'?await page.evaluate(()=>window.__spatialDebug.snapshot().stats):undefined;
      results.push({renderer,variant,temporary2dShim:renderer==='2d'&&injected,profiles,patterns,stats});
      await context.close();
    }
    for(const renderer of ['3d','2d']){
      const initial=results.find(item=>item.renderer===renderer&&item.variant==='styled');
      const after=results.find(item=>item.renderer===renderer&&item.variant==='cleared');
      assert.ok(sum(after.profiles[0].profile)<sum(initial.profiles[0].profile)*.8,`${renderer}: cleared 4px override should visibly inherit 2px`);
    }
    fs.writeFileSync(path.join(evidence,'result.json'),JSON.stringify({browser:browser.version(),results},null,2));
    console.log(`PASS CLI-authored styles on the real 3D page, 2D ${process.env.MAILUO_F08_2D_SHIM==='1'?'test-wired':'integrated'} page, inheritance, branch identity and hidden picking`);
    console.log('EVIDENCE',evidence);
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
