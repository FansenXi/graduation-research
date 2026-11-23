'use strict';
const assert=require('node:assert/strict'), path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE);
const button=(s,n)=>s.getByRole('button',{name:n,exact:true});
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
 await context.addInitScript(()=>{
   Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});
   const p=CanvasRenderingContext2D.prototype,paths=new WeakMap(),o={clear:p.clearRect,begin:p.beginPath,move:p.moveTo,line:p.lineTo,stroke:p.stroke};
   const atlas=c=>!!c.canvas.dataset.atlasCanvas;
   const point=(c,x,y)=>{const m=c.getTransform(),d=Math.min(2,devicePixelRatio||1);return {x:(m.a*x+m.c*y+m.e)/d,y:(m.b*x+m.d*y+m.f)/d}};
   p.clearRect=function(...a){if(atlas(this))window.__qaLines=[];return o.clear.apply(this,a)};
   p.beginPath=function(...a){if(atlas(this))paths.set(this,[]);return o.begin.apply(this,a)};
   p.moveTo=function(x,y){if(atlas(this))paths.get(this)?.push(point(this,x,y));return o.move.call(this,x,y)};
   p.lineTo=function(x,y){if(atlas(this))paths.get(this)?.push(point(this,x,y));return o.line.call(this,x,y)};
   p.stroke=function(...a){const ps=paths.get(this);if(atlas(this)&&ps?.length===2)window.__qaLines.push({points:ps,color:this.strokeStyle,alpha:this.globalAlpha});return o.stroke.apply(this,a)};
 });
 const page=await context.newPage();page.setDefaultTimeout(12000);
 try {
  await page.goto(new URL('?renderer=2d',process.env.MAILUO_BASE_URL).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
  await button(page,'项目文件').click();const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
  const warn=page.getByRole('dialog',{name:'未保存的修改'});if(await warn.isVisible())await button(warn,'切换并打开').click();
  await(await chooser).setFiles(path.join(__dirname,'independent-output.mlproj'));await page.getByText('关系引用测试',{exact:true}).waitFor();
  await button(page,'项目文件').click();const layers=page.getByRole('group',{name:'当前视图图层'});
  async function active(name,other) {
   await button(layers,'隐藏「'+other+'」').click();await button(layers,'显示「'+other+'」').waitFor();await button(layers,'选择「'+name+'」').click();
   await button(layers,'收起图层列表').click();await button(page,'总体').click();await page.waitForTimeout(500);
   const finder=page.locator('details.visible-relation-finder');if(!await finder.evaluate(e=>e.open))await page.getByText('查找可见关系',{exact:true}).click();
   await page.getByLabel('按名称查找可见关系').fill('通信别名 '+name+' 发件人');
   await page.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();
  }
  async function setColor(color) {
   await button(page,'编辑线条样式').click();const panel=page.getByRole('complementary',{name:'关系线样式'});await panel.getByLabel('作用范围').selectOption('display');
   for(const [name,value] of [['颜色',color],['线宽','8'],['不透明度','100']]){const row=panel.getByRole('group',{name:name+'属性'});await row.getByLabel(name+'值').fill(value);await button(row,'设置'+name).click();}
   await button(panel,'保存样式').click();await panel.waitFor({state:'hidden'});
  }
  async function check(color,expected,name){
   await page.waitForFunction(c=>window.__qaLines?.some(l=>l.color===c&&l.alpha===1),color);
   const pixel=await page.evaluate(c=>{const l=window.__qaLines.find(v=>v.color===c&&v.alpha===1&&Math.hypot(v.points[1].x-v.points[0].x,v.points[1].y-v.points[0].y)>20);if(!l)return null;const d=Math.min(2,devicePixelRatio||1),x=Math.round((l.points[0].x*.55+l.points[1].x*.45)*d),y=Math.round((l.points[0].y*.55+l.points[1].y*.45)*d);return Array.from(document.querySelector('canvas.atlas-canvas').getContext('2d').getImageData(x,y,1,1).data)},color);
   assert.deepEqual(pixel,expected);await page.screenshot({path:path.join(__dirname,name)});console.log('PASS actual canvas pixel '+color+' '+pixel.join(','));
  }
  await active('通信','人物');await setColor('#d95015');await check('#d95015',[217,80,21,255],'independent-red.png');
  await button(layers,'展开图层列表，共 2 层').click();await button(layers,'显示「人物」').click();await button(layers,'隐藏「人物」').waitFor();
  await active('人物','通信');await setColor('#147acd');await check('#147acd',[20,122,205,255],'independent-blue.png');
  const result=await page.evaluate(async()=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),s=await h.readWorkspaceHistoryCache('workspace:'+new URL(location.href).searchParams.get('workspace'));return w.materializeWorkspace(w.workspaceFromLocalSession(s.workspace))});
  const edge=result.views[0].authoredStyles.edge.displays;assert.equal(edge.find(d=>d.displayId==='display:letter:letters').style.color,'#d95015');
  const added=result.views[0].authoredDisplay.relationDisplays.find(d=>d.layerId==='layer:people');assert.equal(edge.find(d=>d.displayId===added.id).style.color,'#147acd');
  console.log('PASS separate display colors in persisted workspace');
  await button(page,'项目文件').click();const pending=page.waitForEvent('download');await button(page,'下载项目副本').click();
  await(await pending).saveAs(path.join(__dirname,'independent-colored-output.mlproj'));
  const fresh=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  await fresh.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  try{
   const p=await fresh.newPage();p.setDefaultTimeout(12000);await p.goto(new URL('?renderer=2d',process.env.MAILUO_BASE_URL).href);
   await p.getByRole('heading',{name:'空工作区'}).waitFor();await button(p,'项目文件').click();const q=p.waitForEvent('filechooser');
   await button(p,'打开项目').click();const warn=p.getByRole('dialog',{name:'未保存的修改'});if(await warn.isVisible())await button(warn,'切换并打开').click();
   await(await q).setFiles(path.join(__dirname,'independent-colored-output.mlproj'));await p.getByText('关系引用测试',{exact:true}).waitFor();
   const restored=await p.evaluate(async()=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),s=await h.readWorkspaceHistoryCache('workspace:'+new URL(location.href).searchParams.get('workspace'));return w.materializeWorkspace(w.workspaceFromLocalSession(s.workspace))});
   assert.deepEqual(restored.views,result.views);assert.deepEqual(restored.relations,result.relations);
   assert.deepEqual(restored.sources,result.sources);assert.deepEqual(restored.citations,result.citations);
   console.log('PASS both local colors and identities retained after downloaded project reopened in fresh context');
  } finally{await fresh.close()}
 } catch(e){await page.screenshot({path:path.join(__dirname,'independent-colors-failure.png')});throw e}finally{await context.close();await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
