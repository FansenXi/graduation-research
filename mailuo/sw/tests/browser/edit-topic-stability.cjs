'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const {chromium}=require('playwright-core');
const button=(p,name)=>p.getByRole('button',{name,exact:true});

// A deliberately generic tree exercises both sides and wrapped titles.
function workspace(){
  const names=['项目概览','准备工作','时间安排：周六上午出发并确认每位成员的集合地点','资源清单：设备材料与备用物品','参与人员：提前核对人数','实施步骤','第一阶段：完成材料整理与检查','第二阶段：开展现场工作','第三阶段：整理结果并提交','后续工作','反馈记录：收集意见并整理','资料归档：保存记录与附件','复盘会议：讨论需要改进的事项'];
  const parents=[null,0,1,1,1,0,5,5,5,0,9,9,9];
  const records=names.map((name,i)=>({id:`record:${i}`,typeId:'test.type',schemaVersion:1,fields:{name},revision:1}));
  const nodeDisplays=names.map((_,i)=>({id:`node:${i}`,entityId:`record:${i}`,layerId:'layer:test',...(parents[i]!==null?{mailuoParentDisplayId:`node:${parents[i]}`}:{})}));
  return {format:'mailuo-workspace',formatVersion:'0.5.3',id:'test:title-stability',exchange:{format:'mailuo-exchange',version:1},schema:{recordTypes:[{id:'test.type',version:1,label:'测试',fields:[{id:'name',label:'名称',dataType:'string'}]}],relationTypes:[]},records,relations:[],sources:[],views:[{id:'default',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,layers:[{id:'layer:test',name:'图层',visible:true,mailuoLayoutMode:'auto'}],nodeDisplays,relationDisplays:[]}}]};
}
const snapshot=p=>p.evaluate(()=>[...document.querySelectorAll('.spatial-label')].map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e),t=e.querySelector('.spatial-label-text');return {id:e.dataset.renderId,text:t?.textContent,selected:e.dataset.selected,display:s.display,x:r.x,y:r.y,width:r.width,height:r.height,font:s.fontSize,weight:s.fontWeight,opacity:+s.opacity,clipped:e.scrollWidth>e.clientWidth||e.scrollHeight>e.clientHeight||(t?.clientHeight>0&&t.scrollHeight>t.clientHeight)};}).filter(e=>e.display!=='none'));
const overlap=(a,b)=>a.x<b.x+b.width-1&&a.x+a.width-1>b.x&&a.y<b.y+b.height-1&&a.y+a.height-1>b.y;
async function run(address,browser,file,viewport,tag,evidence){
 const context=await browser.newContext({viewport,locale:'zh-CN',reducedMotion:'reduce'});await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
 const p=await context.newPage();p.setDefaultTimeout(30000);
 try{
  await p.goto(address);const chooser=p.waitForEvent('filechooser');await button(p,'打开项目').click();await(await chooser).setFiles(file);await p.locator('.spatial-canvas-host canvas').first().waitFor();await p.waitForFunction(()=>window.__spatialDebug?.ready);await p.waitForTimeout(1800);
  const initial=await snapshot(p);
  // Choose a complete, wrapped title well inside the canvas on either side.
  const target=initial.find(x=>x.text.startsWith('时间安排：')&&!x.clipped&&x.height>25&&x.x>=0&&x.x+x.width<=viewport.width);
  assert.ok(target,`${tag}: complete target needed: ${JSON.stringify(initial)}`);
  if(evidence)await p.screenshot({path:path.join(evidence,`${tag}-before.png`)});
  const cameraBefore=await p.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
  await p.mouse.move(target.x+target.width/2,target.y+target.height/2);await p.waitForTimeout(400);
  const hovered=await snapshot(p),hover=hovered.find(x=>x.id===target.id);assert.ok(hover&&!hover.clipped);
  await p.mouse.click(hover.x+hover.width/2,hover.y+hover.height/2);await p.waitForTimeout(1000);
  const cameraAfterClick=await p.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
  assert.deepEqual(cameraAfterClick,cameraBefore,`${tag}: single click changed camera`);
  const selected=await snapshot(p),active=selected.find(x=>x.id===target.id);assert.ok(active&&active.selected==='true'&&!active.clipped);
  assert.equal(active.font,hover.font);assert.equal(active.weight,hover.weight);
  assert.ok(Math.abs(active.x-hover.x)<1&&Math.abs(active.y-hover.y)<1,`${tag}: selected moved ${JSON.stringify({hover,active})}`);
  assert.equal(active.width,hover.width);assert.equal(active.height,hover.height);
  for(const a of selected)for(const b of selected)if(a.id<b.id)assert.ok(!overlap(a,b),`${tag}: overlap ${a.text} / ${b.text}`);
  const canvasBox=await p.locator('.spatial-canvas-host canvas').first().boundingBox();
  const nodes=await p.evaluate(()=>window.__spatialDebug.diagnose().nodes);
  for(const label of selected)for(const node of nodes){
    if(!node.frame?.visible||!node.screen?.inFront)continue;
    const radius=node.renderId===active.id?15:7;
    const body={x:canvasBox.x+node.screen.x-radius,y:canvasBox.y+node.screen.y-radius,width:2*radius,height:2*radius};
    assert.ok(!overlap(label,body),`${tag}: title ${label.text} covers a marker`);
  }
  const other=selected.find(x=>x.id!==active.id&&x.text==='参与人员：提前核对人数');
  assert.ok(other&&other.opacity>=.70,`${tag}: peer contrast ${JSON.stringify(other)}`);
  if(evidence)await p.screenshot({path:path.join(evidence,`${tag}-selected.png`)});
  // Selecting a different title returns the first title to its prior location.
  await p.mouse.click(other.x+other.width/2,other.y+other.height/2);await p.waitForTimeout(800);
  const restored=(await snapshot(p)).find(x=>x.id===target.id);assert.ok(restored&&!restored.clipped);
  assert.ok(Math.abs(restored.x-target.x)<1&&Math.abs(restored.y-target.y)<1,`${tag}: restored moved ${JSON.stringify({target,restored})}`);
  const marker=async()=>{const canvas=await p.locator('.spatial-canvas-host canvas').first().boundingBox();
    const node=await p.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===id),target.id);
    return {x:canvas.x+node.screen.x,y:canvas.y+node.screen.y};};
  await p.waitForFunction(()=>!window.__spatialDebug.snapshot().animating);
  const point=await marker();await p.mouse.dblclick(point.x,point.y,{delay:30});
  await p.waitForFunction(before=>window.__spatialDebug.snapshot().camera.target.some((n,i)=>Math.abs(n-before[i])>.01),cameraBefore,{timeout:10000});
  await p.waitForFunction(()=>!window.__spatialDebug.snapshot().animating);
  const cameraAfterDouble=await p.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
  assert.ok(cameraAfterDouble.some((n,i)=>Math.abs(n-cameraBefore[i])>.01),`${tag}: double click did not center`);
  if(tag==='wide'){
    const start=await marker();await p.mouse.move(start.x,start.y);await p.mouse.down();
    await p.mouse.move(start.x+50,start.y+30,{steps:10});await p.mouse.up();
    const manual=p.getByRole('button',{name:'移动并转为手动排布'});
    await manual.waitFor();await manual.click();
    await p.getByRole('status').filter({hasText:'已移动 1 个节点显示'}).first().waitFor();
    const end=await marker();assert.ok(Math.hypot(end.x-start.x,end.y-start.y)>15,`${tag}: drag did not move marker`);
  }
  console.log(tag,JSON.stringify({target,hover,active,restored,peerOpacity:other.opacity,cameraBefore,cameraAfterDouble}));
 }finally{await context.close();}
}
(async()=>{
 const evidence=process.env.MAILUO_BROWSER_EVIDENCE;if(evidence)fs.mkdirSync(evidence,{recursive:true});
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mailuo-title-stability-'));const codec=await import('../../dist/project-files/src/index.js');
 const file=path.join(temp,'tree.mlproj'),raw=Buffer.from(JSON.stringify(workspace()));fs.writeFileSync(file,await codec.convertWorkspaceToCurrentProject(raw,{name:'标题布局验证',sourceName:'tree.json'}));
 const server=spawn(process.execPath,['tools/run-project-server.mjs'],{env:{...process.env,MAILUO_SERVICE_ROOT:path.join(temp,'sessions'),MAILUO_SERVICE_PORT:'0'},stdio:['ignore','pipe','pipe']});let browser;
 try{
  const localAddress=await new Promise((resolve,reject)=>{let text='';server.stdout.on('data',c=>{text+=c;if(text.includes('\n'))resolve(JSON.parse(text.split('\n')[0]).address)});server.stderr.on('data',c=>process.stderr.write(c));server.on('exit',c=>reject(Error(`server exit ${c}`)));});
  const address=process.env.MAILUO_TITLE_BASE_URL||localAddress;
  browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  await run(address,browser,file,{width:1440,height:900},'wide',evidence);
  await run(address,browser,file,{width:1000,height:700},'small',evidence);
 }finally{if(browser)await browser.close();server.kill();}
})().catch(error=>{console.error(error);process.exitCode=1});
