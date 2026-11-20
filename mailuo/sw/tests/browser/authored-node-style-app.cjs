'use strict';

const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=(process.env.MAILUO_BASE_URL||'http://127.0.0.1:5179').replace(/\/$/,'');
const parent=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE||path.join(os.tmpdir(),'mailuo-f09-app'));
fs.mkdirSync(parent,{recursive:true});
const evidence=fs.mkdtempSync(path.join(parent,'node-app-'));
const legacy=JSON.parse(fs.readFileSync(path.resolve('tests/fixtures/authored-view-two-layers.json'),'utf8'));
const binary=Buffer.from([0,255,195,169,13,10]);
const fixture={...legacy,formatVersion:'0.5.2',custom:{keep:[null,2,1]},
  exchange:{format:'mailuo-exchange',version:1,origin:{kind:'archive',name:'original.zip',size:binary.length,
    base64:binary.toString('base64'),sha256:createHash('sha256').update(binary).digest('hex')}}};
fixture.sourceVersions=[{sourceId:'source:letter',versionId:'v1',label:'誊本',pages:[{pageId:'p4',text:'甲乙来信'}]}];
fixture.citations=[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},
  locator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2},excerpt:'甲乙'},
  originalLocator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2}},status:'unverified'}];
fixture.schema.recordTypes[0].fields[0].label='名称';
fixture.schema.recordTypes[0].fields.push({id:'year',label:'年代',dataType:'number'},{id:'shelf',label:'馆藏',dataType:'string'},
  {id:'sourceRef',label:'来源',dataType:'source-reference'},{id:'peer',label:'关联材料',dataType:'record-reference'});
fixture.records[0].fields={name:'同名材料',year:1664,shelf:'甲馆',sourceRef:'source:letter',peer:'person:b'};
fixture.records[1].fields={name:'同名材料',year:1665,shelf:'乙馆'};
for(const node of fixture.views[0].authoredDisplay.nodeDisplays){
  node.position={x:node.id.startsWith('node:a')?100:600,y:node.layerId==='layer:letters'?100:350};node.fixed=true;
}
fixture.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{
  defaults:{shape:'circle',fill:'#70c060',stroke:'#ffffff',labels:{
    overview:{fields:[{fieldId:'name'}]},detail:{fields:[{fieldId:'name'},{fieldId:'year'},{fieldId:'sourceRef'},{fieldId:'peer'}]},
    selected:{fields:[{fieldId:'name'},{fieldId:'shelf'}]},
  }},
  layers:[{layerId:'layer:letters',style:{shape:'square',fill:'#e85b50'}}],
  rules:[{id:'rule:year',priority:1,match:{typeId:'fixture.person',field:{fieldId:'year',equals:1664}},
    style:{shape:'diamond',fill:'#48cfe0'}}],
  displays:[{nodeDisplayId:'node:a:letters',style:{shape:'triangle',fill:'#e8bb55'}}],
}};
fixture.views.push({...structuredClone(fixture.views[0]),id:'view:comparison',label:'对照视图'});
const viewId=fixture.views[0].id,identity=id=>JSON.stringify(['node-display',viewId,id]);
const aLetters=identity('node:a:letters'),aPeople=identity('node:a:people');
const bLetters=identity('node:b:letters'),bPeople=identity('node:b:people');
const input=path.join(evidence,'input-v2.json');
fs.writeFileSync(input,JSON.stringify(fixture));
function cli(...args){
  const result=spawnSync(process.execPath,[path.resolve('tools/workspace-edit.mjs'),...args],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
async function observe2d(context){
  await context.addInitScript(()=>{
    const paths=new WeakMap(),proto=CanvasRenderingContext2D.prototype;
    const original={begin:proto.beginPath,move:proto.moveTo,line:proto.lineTo,rect:proto.rect,arc:proto.arc,fill:proto.fill,
      clear:proto.clearRect,text:proto.fillText};
    const atlas=ctx=>!!ctx.canvas.dataset.atlasCanvas;
    const point=(ctx,x,y)=>{const m=ctx.getTransform(),dpr=Math.min(2,devicePixelRatio||1);
      return {x:(m.a*x+m.c*y+m.e)/dpr,y:(m.b*x+m.d*y+m.f)/dpr};};
    proto.clearRect=function(...args){if(atlas(this)){window.__qaNodePaths=[];window.__qaNodeTexts=[];}return original.clear.apply(this,args);};
    proto.beginPath=function(...args){if(atlas(this))paths.set(this,[]);return original.begin.apply(this,args);};
    proto.moveTo=function(x,y){if(atlas(this))paths.get(this)?.push(point(this,x,y));return original.move.call(this,x,y);};
    proto.lineTo=function(x,y){if(atlas(this))paths.get(this)?.push(point(this,x,y));return original.line.call(this,x,y);};
    proto.rect=function(x,y,w,h){if(atlas(this))paths.get(this)?.push(point(this,x,y),point(this,x+w,y+h));return original.rect.call(this,x,y,w,h);};
    proto.arc=function(x,y,r,...rest){if(atlas(this))paths.get(this)?.push(point(this,x-r,y-r),point(this,x+r,y+r));return original.arc.call(this,x,y,r,...rest);};
    proto.fill=function(...args){const points=paths.get(this);
      if(atlas(this)&&points?.length>=2){
        const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
        window.__qaNodePaths.push({color:this.fillStyle,x:(Math.min(...xs)+Math.max(...xs))/2,y:(Math.min(...ys)+Math.max(...ys))/2,
          width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys),points:points.length});
      }
      return original.fill.apply(this,args);};
    proto.fillText=function(text,x,y,...args){if(atlas(this))window.__qaNodeTexts.push({text:String(text),...point(this,x,y)});
      return original.text.call(this,text,x,y,...args);};
  });
}
async function position(page,renderer,id,color){
  const canvas=renderer==='3d'?page.locator('[data-spatial-canvas]'):page.locator('[data-atlas-canvas]');
  await canvas.waitFor();const box=await canvas.boundingBox();
  if(renderer==='3d'){
    await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId===id&&node.frame?.weight>.99&&node.screen.inFront),id);
    const point=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===id).screen,id);
    return {x:box.x+point.x,y:box.y+point.y};
  }
  await page.waitForFunction(color=>window.__qaNodePaths?.some(node=>node.color===color),color);
  const point=await page.evaluate(color=>window.__qaNodePaths.find(node=>node.color===color),color);
  return {x:box.x+point.x,y:box.y+point.y};
}
async function label(page,renderer,id,layer){
  if(renderer==='3d')return page.locator('[data-spatial-label-layer] [data-render-id]').evaluateAll((items,id)=>
    items.find(item=>item.dataset.renderId===id)?.querySelector('.spatial-label-text')?.textContent??'',id);
  return page.evaluate(layer=>window.__qaNodeTexts?.find(item=>item.text.includes(layer)&&item.text.includes('同名材料'))?.text??'',layer);
}
async function verifySymbolPixels(page,renderer){
  const samples=[
    {id:aLetters,color:'#e8bb55',shape:'triangle',vertices:3},
    {id:bLetters,color:'#e85b50',shape:'square',vertices:2},
    {id:aPeople,color:'#48cfe0',shape:'diamond',vertices:4},
    {id:bPeople,color:'#70c060',shape:'circle',vertices:2},
  ];
  for(const sample of samples)sample.point=await position(page,renderer,sample.id,sample.color);
  if(renderer==='2d'){
    const paths=await page.evaluate(()=>window.__qaNodePaths);
    for(const sample of samples)assert.equal(paths.find(item=>item.color===sample.color)?.points,sample.vertices,`${sample.shape} canvas path`);
  }
  const png=await page.screenshot({path:path.join(evidence,`${renderer}-symbols.png`)});
  const pixels=await page.evaluate(async ({base64,samples})=>{
    const bytes=Uint8Array.from(atob(base64),item=>item.charCodeAt(0));
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
    const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
    return samples.map(sample=>{
      const rgb=[1,3,5].map(index=>parseInt(sample.color.slice(index,index+2),16));let colored=0,white=0;
      for(let y=Math.round(sample.point.y)-8;y<=Math.round(sample.point.y)+8;y++)for(let x=Math.round(sample.point.x)-8;x<=Math.round(sample.point.x)+8;x++){
        if(x<0||x>=canvas.width||y<0||y>=canvas.height)continue;
        const at=(y*canvas.width+x)*4,r=data[at],g=data[at+1],b=data[at+2];
        if(Math.max(Math.abs(r-rgb[0]),Math.abs(g-rgb[1]),Math.abs(b-rgb[2]))<65)colored++;
        if(r>205&&g>205&&b>205)white++;
      }
      return {shape:sample.shape,point:sample.point,colored,white};
    });
  },{base64:png.toString('base64'),samples});
  for(const item of pixels){
    assert.ok(item.colored>0,`${renderer} ${item.shape} must contain its fill color: ${JSON.stringify(item)}`);
    assert.ok(item.white>0,`${renderer} ${item.shape} must show a light outline: ${JSON.stringify(item)}`);
  }
  return pixels;
}
async function exportRaw(page,decode){
  const pending=page.waitForEvent('download');await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
  const bytes=fs.readFileSync(await (await pending).path());return {bytes,raw:(await decode(bytes)).raw};
}
async function run(){
  const {decodePackArchiveV2}=await import('../../dist/package-io/src/index.js');
  const browser=await chromium.launch({...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'}),
    headless:process.env.MAILUO_HEADED!=='1',args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const results=[];
  try{
    for(const renderer of (process.env.MAILUO_RENDERER?[process.env.MAILUO_RENDERER]:['2d','3d'])){
      const context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1,locale:'zh-CN',reducedMotion:'reduce'});
      if(renderer==='2d')await observe2d(context);
      const page=await context.newPage(),errors=[];
      page.on('pageerror',error=>errors.push(String(error)));
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await page.goto(base+`/?workspace=f09-${renderer}&renderer=${renderer}&quality=lite`);
      await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'node.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});
      await page.getByRole('status').filter({hasText:'已导入 2 条对象记录'}).waitFor();
      await position(page,renderer,aLetters,'#e8bb55');
      await page.getByRole('button',{name:'总体',exact:true}).click();
      await page.waitForTimeout(900);
      if(renderer==='3d')await page.waitForFunction(()=>!window.__spatialDebug?.snapshot()?.animating);
      await page.waitForFunction(({renderer,id})=>renderer==='3d'
        ?[...document.querySelectorAll('[data-spatial-label-layer] [data-render-id]')].some(item=>item.dataset.renderId===id&&item.textContent.includes('同名材料'))
        :window.__qaNodeTexts?.some(item=>item.text.includes('同名材料')&&item.text.includes('通信')),{renderer,id:aLetters});
      assert.doesNotMatch(await label(page,renderer,aLetters,'通信'),/1664|甲馆/);
      await page.screenshot({path:path.join(evidence,`${renderer}-overview.png`)});
      let pixels;
      if(renderer==='2d'){
        pixels=await verifySymbolPixels(page,renderer);
        await page.getByRole('slider',{name:'缩放比例'}).fill('1.5');
      }else{
        await page.mouse.move(700,420);await page.mouse.down();
        await page.mouse.move(820,320,{steps:8});await page.mouse.up();await page.waitForTimeout(400);
        pixels=await verifySymbolPixels(page,renderer);
        const p=await position(page,renderer,aLetters,'#e8bb55');
        await page.mouse.move(p.x,p.y);
        await page.mouse.wheel(0,-400);
        await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.zoom>=.8,null,{timeout:5000});
      }
      await page.waitForFunction(({renderer,id})=>renderer==='3d'
        ?[...document.querySelectorAll('[data-spatial-label-layer] [data-render-id]')].some(item=>item.dataset.renderId===id&&item.textContent.includes('1664'))
        :window.__qaNodeTexts?.some(item=>item.text.includes('1664')&&item.text.includes('通信')),{renderer,id:aLetters});
      assert.match(await label(page,renderer,aPeople,'人物'),/1664/);
      assert.match(await label(page,renderer,aPeople,'人物'),/通信来源/);
      assert.doesNotMatch(await label(page,renderer,aPeople,'人物'),/source:letter|person:b/);
      await page.screenshot({path:path.join(evidence,`${renderer}-detail.png`)});
      let p=await position(page,renderer,aPeople,'#48cfe0');
      await page.mouse.click(p.x,p.y);
      await page.getByRole('button',{name:'编辑节点样式',exact:true}).waitFor();
      await page.waitForFunction(({renderer,id})=>renderer==='3d'
        ?[...document.querySelectorAll('[data-spatial-label-layer] [data-render-id]')].some(item=>item.dataset.renderId===id&&item.textContent.includes('甲馆'))
        :window.__qaNodeTexts?.some(item=>item.text.includes('甲馆')&&item.text.includes('人物')),{renderer,id:aPeople});
      assert.doesNotMatch(await label(page,renderer,aLetters,'通信'),/甲馆/,'selecting the same record on another layer must leave this display unselected');
      await page.screenshot({path:path.join(evidence,`${renderer}-selected-other-layer.png`)});
      await page.waitForTimeout(700);
      p=await position(page,renderer,aLetters,'#e8bb55');
      await page.mouse.click(p.x,p.y);
      await page.getByRole('button',{name:'编辑节点样式',exact:true}).waitFor();
      await page.waitForFunction(({renderer,id})=>renderer==='3d'
        ?[...document.querySelectorAll('[data-spatial-label-layer] [data-render-id]')].some(item=>item.dataset.renderId===id&&item.textContent.includes('甲馆'))
        :window.__qaNodeTexts?.some(item=>item.text.includes('甲馆')&&item.text.includes('通信')),{renderer,id:aLetters});
      assert.doesNotMatch(await label(page,renderer,aPeople,'人物'),/甲馆/,'the other display must stay in detail stage');
      await page.getByRole('region',{name:'选中节点操作'}).locator('strong').filter({hasText:'甲馆'}).waitFor();
      if(renderer==='3d')await page.waitForFunction(id=>{
        const overlay=document.querySelector('[data-spatial-label-layer]');
        const selected=[...overlay.querySelectorAll('[data-render-id]')].find(item=>item.dataset.renderId===id);
        if(selected?.dataset.visible!=='true'||selected.dataset.selected!=='true')return false;
        const bounds=overlay.getBoundingClientRect(),box=selected.getBoundingClientRect();
        return box.left>=bounds.left+4&&box.top>=bounds.top+4&&box.right<=bounds.right-4&&box.bottom<=bounds.bottom-4;
      },aLetters);
      await page.screenshot({path:path.join(evidence,`${renderer}-selected.png`)});
      await page.getByRole('button',{name:'编辑节点样式',exact:true}).click();
      const panel=page.getByRole('complementary',{name:'节点样式'}),row=name=>panel.getByRole('group',{name:name+'属性',exact:true});
      await panel.waitFor();
      assert.match(await panel.innerText(),/同名材料.*通信/);
      await row('形状').getByLabel('形状值').selectOption('square');
      await row('形状').getByRole('button',{name:'设置形状',exact:true}).click();
      await row('填充').getByLabel('填充值').fill('#f05050');
      await row('填充').getByRole('button',{name:'设置填充',exact:true}).click();
      const selected=row('选中标签');
      await selected.getByLabel('选中标签字段',{exact:true}).selectOption({label:'年代'});
      await selected.getByRole('button',{name:'添加选中标签字段'}).click();
      await selected.getByRole('button',{name:'设置选中标签',exact:true}).click();
      await row('形状').scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(evidence,`${renderer}-panel.png`)});
      await panel.getByRole('button',{name:'保存节点样式',exact:true}).click();await panel.waitFor({state:'detached'});
      await page.getByRole('status').filter({hasText:'已保存节点样式'}).waitFor();
      const operations=[
        {type:'view.style.set',viewId,kind:'node',target:{scope:'node-display',nodeDisplayId:'node:a:letters'},property:'shape',value:'square'},
        {type:'view.style.set',viewId,kind:'node',target:{scope:'node-display',nodeDisplayId:'node:a:letters'},property:'fill',value:'#f05050'},
        {type:'view.style.set',viewId,kind:'node',target:{scope:'node-display',nodeDisplayId:'node:a:letters'},property:'labels.selected',
          value:{fields:[{fieldId:'name'},{fieldId:'shelf'},{fieldId:'year'}],separator:' · '}},
      ];
      const opsFile=path.join(evidence,`${renderer}-ops.json`),cliOut=path.join(evidence,`${renderer}-cli.json`);
      fs.writeFileSync(opsFile,JSON.stringify(operations));cli('apply','--workspace',input,'--operations',opsFile,'--output',cliOut);
      const expected=JSON.parse(fs.readFileSync(cliOut,'utf8')),saved=await exportRaw(page,decodePackArchiveV2);
      assert.deepEqual(saved.raw,expected,`${renderer}: GUI output must equal V2 CLI output`);
      const other=cli('style','explain','--workspace',cliOut,'--view',viewId,'--node','node:a:people','--stage','selected','--json').resolution;
      assert.equal(other.style.shape,'diamond');assert.equal(other.style.fill,'#48cfe0');
      assert.equal(other.label.text,'同名材料 · 甲馆');
      await page.getByRole('button',{name:'编辑节点样式',exact:true}).click();await panel.waitFor();
      assert.match(await row('形状').innerText(),/继承：菱形.*规则/);
      await row('形状').getByRole('button',{name:'清除形状'}).click();
      assert.match(await row('形状').innerText(),/当前显示：菱形/);
      await panel.getByRole('button',{name:'取消',exact:true}).click();
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,expected,'cancel must discard staged clearing');
      await page.getByRole('button',{name:'编辑节点样式',exact:true}).click();await panel.waitFor();
      await panel.getByRole('button',{name:'撤销视图修改'}).click();
      await page.getByRole('status').filter({hasText:'已撤销视图修改'}).waitFor();
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,fixture);
      await panel.getByRole('button',{name:'重做视图修改'}).click();
      await page.getByRole('status').filter({hasText:'已重做视图修改'}).waitFor();
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,expected);
      await panel.getByLabel('节点样式作用范围').selectOption('rule');
      assert.match(await panel.getByLabel('节点样式规则').innerText(),/年代 = 1664/);
      await panel.getByText('创建规则',{exact:true}).click();
      await panel.getByLabel('新节点规则范围').selectOption('layer-field');
      assert.match((await panel.getByLabel('新节点规则字段').locator('option').allTextContents()).join('|'),/来源 · 通信来源/);
      assert.doesNotMatch((await panel.getByLabel('新节点规则字段').locator('option').allTextContents()).join('|'),/source:letter|person:b/);
      await panel.getByLabel('新节点规则字段').selectOption({label:'年代 · 1664'});
      await panel.getByRole('button',{name:'添加规则',exact:true}).click();
      const ruleId=await panel.getByLabel('节点样式规则').inputValue();
      assert.match(ruleId,/^node-rule:/);
      await row('描边').getByLabel('描边值').fill('#ff00ff');
      await row('描边').getByRole('button',{name:'设置描边',exact:true}).click();
      await page.screenshot({path:path.join(evidence,`${renderer}-rule-panel.png`)});
      await panel.getByRole('button',{name:'保存节点样式',exact:true}).click();await panel.waitFor({state:'detached'});
      const ruleOps=[
        {type:'view.style.rule.set',viewId,kind:'node',ruleId,priority:2,
          match:{typeId:'fixture.person',layerId:'layer:letters',field:{fieldId:'year',equals:1664}}},
        {type:'view.style.set',viewId,kind:'node',target:{scope:'rule',ruleId},property:'stroke',value:'#ff00ff'},
      ];
      const ruleOpsFile=path.join(evidence,`${renderer}-rule-ops.json`),ruleCliOut=path.join(evidence,`${renderer}-rule-cli.json`);
      fs.writeFileSync(ruleOpsFile,JSON.stringify(ruleOps));
      cli('apply','--workspace',cliOut,'--operations',ruleOpsFile,'--output',ruleCliOut);
      const expectedRule=JSON.parse(fs.readFileSync(ruleCliOut,'utf8'));
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,expectedRule,`${renderer}: rule GUI must equal V2 CLI`);
      const explain=id=>cli('style','explain','--workspace',ruleCliOut,'--view',viewId,'--node',id,'--stage','detail','--json').resolution;
      assert.equal(explain('node:a:letters').style.stroke,'#ff00ff');
      assert.equal(explain('node:a:people').style.stroke,'#ffffff');
      assert.equal(explain('node:b:letters').style.shape,'square');
      assert.equal(explain('node:b:letters').style.stroke,'#ffffff');
      assert.equal(explain('node:b:people').style.shape,'circle');
      await page.getByRole('button',{name:'编辑节点样式',exact:true}).click();await panel.waitFor();
      await panel.getByLabel('节点样式作用范围').selectOption('layer');
      await row('填充').getByLabel('填充值').fill('#6699aa');
      await row('填充').getByRole('button',{name:'设置填充',exact:true}).click();
      await page.screenshot({path:path.join(evidence,`${renderer}-layer-panel.png`)});
      await panel.getByLabel('节点样式作用范围').selectOption('view');
      await row('描边').getByLabel('描边值').fill('#ffff00');
      await row('描边').getByRole('button',{name:'设置描边',exact:true}).click();
      await panel.getByRole('button',{name:'保存节点样式',exact:true}).click();await panel.waitFor({state:'detached'});
      const scopeOps=[
        {type:'view.style.set',viewId,kind:'node',target:{scope:'layer',layerId:'layer:letters'},property:'fill',value:'#6699aa'},
        {type:'view.style.set',viewId,kind:'node',target:{scope:'view'},property:'stroke',value:'#ffff00'},
      ];
      const scopeOpsFile=path.join(evidence,`${renderer}-scope-ops.json`),scopeCliOut=path.join(evidence,`${renderer}-scope-cli.json`);
      fs.writeFileSync(scopeOpsFile,JSON.stringify(scopeOps));
      cli('apply','--workspace',ruleCliOut,'--operations',scopeOpsFile,'--output',scopeCliOut);
      const expectedFinal=JSON.parse(fs.readFileSync(scopeCliOut,'utf8'));
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,expectedFinal,`${renderer}: view and layer GUI must equal V2 CLI`);
      const finalExplain=id=>cli('style','explain','--workspace',scopeCliOut,'--view',viewId,'--node',id,'--stage','detail','--json').resolution;
      assert.equal(finalExplain('node:a:letters').style.fill,'#f05050');
      assert.equal(finalExplain('node:a:letters').style.stroke,'#ff00ff');
      assert.equal(finalExplain('node:b:letters').style.fill,'#6699aa');
      assert.equal(finalExplain('node:b:people').style.fill,'#70c060');
      assert.equal(finalExplain('node:a:people').style.stroke,'#ffff00');
      await page.getByRole('button',{name:'编辑节点样式',exact:true}).click();await panel.waitFor();
      await row('填充').getByLabel('填充值').fill('#112233');
      await page.mouse.move(450,600);await page.mouse.down();
      await page.mouse.move(450,350,{steps:8});await page.mouse.up();await page.waitForTimeout(500);
      p=await position(page,renderer,aPeople,'#48cfe0');
      await page.mouse.click(p.x,p.y);
      await panel.getByRole('alert').filter({hasText:'视图、数据或选中节点已变化'}).waitFor();
      assert.equal(await row('填充').getByLabel('填充值').inputValue(),'#112233');
      assert.equal(await panel.getByRole('button',{name:'保存节点样式',exact:true}).isDisabled(),true);
      await panel.getByRole('button',{name:'取消',exact:true}).click();
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,expectedFinal,'stale input must not overwrite saved state');
      await page.getByRole('button',{name:'编辑节点样式',exact:true}).click();await panel.waitFor();
      await row('填充').getByLabel('填充值').fill('#112233');
      await page.getByLabel('当前视图',{exact:true}).selectOption('view:comparison');
      await panel.getByRole('alert').filter({hasText:'视图、数据或选中节点已变化'}).waitFor();
      assert.equal(await row('填充').getByLabel('填充值').inputValue(),'#112233');
      assert.equal(await panel.getByRole('button',{name:'保存节点样式',exact:true}).isDisabled(),true);
      await panel.getByRole('button',{name:'取消',exact:true}).click();
      await page.getByLabel('当前视图',{exact:true}).selectOption(viewId);
      assert.deepEqual((await exportRaw(page,decodePackArchiveV2)).raw,expectedFinal,'view change must preserve other views and draft isolation');
      await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
      await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
      await page.reload();
      const reopened=await exportRaw(page,decodePackArchiveV2);
      assert.deepEqual(reopened.raw,expectedFinal);
      fs.writeFileSync(path.join(evidence,`${renderer}-saved.zip`),reopened.bytes);
      const reopenedContext=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1,locale:'zh-CN'});
      const reopenedPage=await reopenedContext.newPage();
      await reopenedPage.goto(base+`/?workspace=f09-import-${renderer}&renderer=${renderer}&quality=lite`);
      await reopenedPage.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'reopened.zip',mimeType:'application/zip',buffer:reopened.bytes});
      await reopenedPage.getByRole('status').filter({hasText:'已导入 2 条对象记录'}).waitFor();
      assert.deepEqual((await exportRaw(reopenedPage,decodePackArchiveV2)).raw,expectedFinal,`${renderer}: importing saved ZIP must preserve V2`);
      await reopenedContext.close();
      assert.deepEqual(errors,[]);
      results.push({renderer,zipBytes:reopened.bytes.length,pixels});await context.close();
    }
    fs.writeFileSync(path.join(evidence,'results.json'),JSON.stringify({browser:browser.version(),headed:process.env.MAILUO_HEADED==='1',results},null,2));
    console.log('PASS node symbols, overview/detail/selected labels, display isolation, rules, cancel, stale draft, undo/redo, ZIP and CLI parity');
    console.log('EVIDENCE',evidence);
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
