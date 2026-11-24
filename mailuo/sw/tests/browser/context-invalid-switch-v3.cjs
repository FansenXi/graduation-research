'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const dir=process.env.MAILUO_BROWSER_EVIDENCE||fs.mkdtempSync(path.join(os.tmpdir(),'mailuo-context-invalid-'));
fs.mkdirSync(dir,{recursive:true});
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');

// Expectations are fixed before execution; no expected value is copied from a transition result.
const EXPECT=Object.freeze({firstProject:'qa:context-regression',secondProject:'qa:context-other-project',
  firstContext:'context:alpha',secondContext:'context:beta',firstView:'view:layers',secondView:'view:second',
  firstLabel:'山川专题',firstDescription:'甲专题原内容',secondLabel:'河流专题',secondDescription:'乙专题原内容',
  otherLabel:'另一项目专题',otherDescription:'另一项目原内容',newLabel:'新研究语境'});
const PREEXPECT=`每个场景打开当前格式合成项目，在已有 past 和 future 时输入空 JSON 或不完整 JSON。
无效输入、发起新建专题/切换专题/切换视图/打开另一项目、继续编辑或取消均不改变完整工作区和完整历史；继续后输入与原项目、视图、专题身份保持。
明确放弃后新建草稿、乙专题、第二视图或另一项目读取各自内容；原工作区、past/future 保持，切项目后原缓存也保持。
专题甲：山川专题/甲专题原内容；专题乙：河流专题/乙专题原内容；另一项目：另一项目专题/另一项目原内容。八个组合各在独立浏览器上下文运行。`;

function context(id,label,description){return {format:'mailuo-research-context',formatVersion:'0.1',context:{id,typeId:'research.context',label,description,
  focusRecordIds:['person:a'],activityRecordIds:[],claimIds:[],sourceIds:[],sectionIds:[],pathIds:[],anchorIds:[],viewIds:[],
  macroAnchorIds:['person:a','person:b'],status:'draft',author:'合成测试',version:1,createdAt:'2026-01-01T00:00:00Z',
  updatedAt:'2026-01-01T00:00:00Z',revisionHistory:[]},sections:[],memberships:[],anchors:[],paths:[],views:[],claims:[]};}

async function prepare(){
  fs.writeFileSync(path.join(dir,'PREEXPECT.md'),PREEXPECT,{flag:'wx'});
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.id=EXPECT.firstProject;fixture.formatVersion='0.5.3';fixture.exchange={format:'mailuo-exchange',version:1};
  fixture.views=[fixture.views[0],{...structuredClone(fixture.views[0]),id:EXPECT.secondView,label:'另一张视图'}];
  fixture.views[1].authoredDisplay.nodeDisplays.find(node=>node.id==='node:a:letters').position={x:450,y:55};
  fixture.contexts=[context(EXPECT.firstContext,EXPECT.firstLabel,EXPECT.firstDescription),context(EXPECT.secondContext,EXPECT.secondLabel,EXPECT.secondDescription)];
  const second=structuredClone(fixture);second.id=EXPECT.secondProject;
  second.contexts[0].context.label=EXPECT.otherLabel;second.contexts[0].context.description=EXPECT.otherDescription;
  const codec=await import('../../dist/project-files/src/index.js');
  async function encode(name,workspace){
    const raw=Buffer.from(JSON.stringify(workspace,null,2));
    const manifest={format:'mailuo-project',formatVersion:1,projectId:workspace.id,name,resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:sha(raw)}]};
    const bytes=Buffer.from(await codec.encodeProject({manifest,resources:new Map([['workspace.json',raw]])}));
    assert.deepEqual((await codec.decodeProject(bytes)).workspace,workspace);
    const filename=path.join(dir,name+'.mlproj');fs.writeFileSync(filename,bytes,{flag:'wx'});
    fs.writeFileSync(path.join(dir,name+'.json'),raw,{flag:'wx'});
    console.log('SAMPLE',name,'project-sha256',sha(bytes),'workspace-sha256',sha(raw));return filename;
  }
  return {input:await encode('专题回归项目',fixture),other:await encode('另一项目',second)};
}

async function read(p,key){return p.evaluate(async requested=>{
  const key=requested??'workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');
  const pair=await h.readWorkspaceHistoryCache(key);
  return {key,workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(pair.workspace)),
    history:pair.history?JSON.parse(pair.history.serialized).state:null};
},key);}
async function capture(p,tag){
  const data={...(await read(p)),view:await p.getByLabel('当前视图',{exact:true}).inputValue(),
    selected:await p.getByLabel('专题',{exact:true}).count()?await p.getByLabel('专题',{exact:true}).inputValue():null,
    textarea:await p.getByLabel('专题资源').count()?await p.getByLabel('专题资源').inputValue():null};
  fs.writeFileSync(path.join(dir,tag+'.json'),JSON.stringify(data,null,2),{flag:'wx'});
  await p.screenshot({path:path.join(dir,tag+'.png')});return data;
}
function same(before,after){assert.equal(after.key,before.key);assert.deepEqual(after.workspace,before.workspace);assert.deepEqual(after.history,before.history);}
async function waitForState(p,predicate){const end=Date.now()+20000;while(Date.now()<end){const data=await read(p);if(predicate(data))return data;await p.waitForTimeout(100);}throw Error('工作区或历史未达到预期状态');}
async function ready(p){await p.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await p.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot()?.animating);}
async function rename(p,original,next,id){
  const search=p.getByLabel('搜索知识对象');await search.fill(original);await button(p,original).click();
  await button(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();await p.locator('#field-name').fill(next);
  await waitForState(p,s=>s.workspace.records.find(r=>r.id===id)?.fields.name===next);
  await button(p,'关闭编辑面板').click();await search.fill('');await ready(p);
}
async function open(p,input){
  await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();
  await button(p,'项目文件').click();const chooser=p.waitForEvent('filechooser');await button(p,'打开项目').click();
  const warning=p.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
  await(await chooser).setFiles(input);await p.getByText('专题回归项目',{exact:true}).waitFor();await button(p,'项目文件').click();await ready(p);
  // Establish both history stacks so comparing entire entries detects redo loss as well as new edits.
  await rename(p,'甲','甲一','person:a');await rename(p,'乙','乙一','person:b');await button(p,'撤销').click();
  await waitForState(p,s=>s.workspace.records.find(r=>r.id==='person:b')?.fields.name==='乙'&&s.history?.past.length===1&&s.history?.future.length===1);
  await button(p,'研究语境').click();await p.getByLabel('专题',{exact:true}).selectOption(EXPECT.firstContext);
  await button(p,'编辑专题 JSON').click();await p.getByLabel('专题资源').waitFor();
}
async function attempt(p,kind){
  if(kind==='new')return button(p,'新建专题').click();
  if(kind==='context')return p.getByLabel('专题',{exact:true}).selectOption(EXPECT.secondContext);
  if(kind==='view')return p.getByLabel('当前视图',{exact:true}).selectOption(EXPECT.secondView);
  await button(p,'项目文件').click();return button(p,'打开项目').click();
}
async function runCase(p,kind,text,files){
  const id=kind+'-'+(text?'invalid':'empty');await open(p,files.input);
  const before=await capture(p,id+'-before');assert.equal(before.workspace.id,EXPECT.firstProject);
  assert.equal(before.view,EXPECT.firstView);assert.equal(before.selected,EXPECT.firstContext);
  assert.ok(before.history.past.length>0&&before.history.future.length>0);
  const initial=JSON.parse(before.textarea);assert.equal(initial.context.id,EXPECT.firstContext);
  assert.equal(initial.context.label,EXPECT.firstLabel);assert.equal(initial.context.description,EXPECT.firstDescription);
  await p.getByLabel('专题资源').fill(text);
  await p.getByText('专题输入尚未生效',{exact:false}).waitFor();
  const typed=await capture(p,id+'-typed');same(before,typed);assert.equal(typed.textarea,text);assert.equal(typed.selected,EXPECT.firstContext);
  await attempt(p,kind);
  const dialog=kind==='project'?p.getByRole('dialog',{name:'未保存的修改'}):p.getByRole('dialog',{name:'未应用的编辑'});
  await dialog.waitFor();const pending=await capture(p,id+'-prompt');same(before,pending);assert.equal(pending.textarea,text);
  await button(dialog,kind==='project'?'取消':'继续编辑').click();
  const continued=await capture(p,id+'-continue');same(before,continued);assert.equal(continued.textarea,text);
  assert.equal(continued.selected,EXPECT.firstContext);assert.equal(continued.view,EXPECT.firstView);
  if(kind==='project')await button(p,'打开项目').click();else await attempt(p,kind);
  await dialog.waitFor();
  if(kind==='project'){
    const chooser=p.waitForEvent('filechooser');await button(dialog,'放弃草稿并打开').click();await(await chooser).setFiles(files.other);
    await p.getByText('另一项目',{exact:true}).waitFor();await ready(p);
    await button(p,'研究语境').click();await p.getByLabel('专题',{exact:true}).selectOption(EXPECT.firstContext);
    await button(p,'编辑专题 JSON').click();const otherDocument=JSON.parse(await p.getByLabel('专题资源').inputValue());
    assert.equal(otherDocument.context.label,EXPECT.otherLabel);assert.equal(otherDocument.context.description,EXPECT.otherDescription);
    const other=await capture(p,id+'-discard');assert.equal(other.workspace.id,EXPECT.secondProject);assert.notEqual(other.key,before.key);
    assert.equal(other.history.past.length,0);assert.equal(other.history.future.length,0);
    const own=other.workspace.contexts.find(item=>item.context.id===EXPECT.firstContext);
    assert.equal(own.context.label,EXPECT.otherLabel);assert.equal(own.context.description,EXPECT.otherDescription);
    const original=await read(p,before.key);same(before,original);
    fs.writeFileSync(path.join(dir,id+'-old-cache.json'),JSON.stringify(original,null,2),{flag:'wx'});
  }else{
    await dialog.getByRole('button',{name:/放弃并/}).click();
    if(kind==='new'){
      await p.getByLabel('专题名称',{exact:true}).waitFor();assert.equal(await p.getByLabel('专题名称',{exact:true}).inputValue(),EXPECT.newLabel);
    }else if(kind==='context'){
      assert.equal(await p.getByLabel('专题',{exact:true}).inputValue(),EXPECT.secondContext);
      await button(p,'编辑专题 JSON').click();const beta=JSON.parse(await p.getByLabel('专题资源').inputValue());
      assert.equal(beta.context.id,EXPECT.secondContext);assert.equal(beta.context.label,EXPECT.secondLabel);assert.equal(beta.context.description,EXPECT.secondDescription);
    }else{
      assert.equal(await p.getByLabel('当前视图',{exact:true}).inputValue(),EXPECT.secondView);await ready(p);
      const renderId=JSON.stringify(['node-display',EXPECT.secondView,'node:a:letters']);
      await p.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId===id),renderId);
      assert.deepEqual(before.workspace.views[1].authoredDisplay.nodeDisplays.find(node=>node.id==='node:a:letters').position,{x:450,y:55});
    }
    const result=await capture(p,id+'-discard');same(before,result);
  }
  console.log('PASS',id);
}

(async()=>{
  const files=await prepare();const browser=await chromium.launch({headless:true,channel:process.env.MAILUO_BROWSER_CHANNEL||'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  console.log('BROWSER',browser.version(),'headless SwiftShader; project filechooser');let failures=0;
  try{for(const text of ['', '{"context":'])for(const kind of ['new','context','view','project']){
    const id=kind+'-'+(text?'invalid':'empty');if(process.env.MAILUO_CONTEXT_CASE&&process.env.MAILUO_CONTEXT_CASE!==id)continue;
    const c=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
    await c.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    const p=await c.newPage();p.setDefaultTimeout(15000);p.on('pageerror',e=>console.error('PAGE_ERROR',id,e.stack));
    try{await runCase(p,kind,text,files);}catch(e){failures++;console.error('FAIL',id,e.stack);
      try{await p.screenshot({path:path.join(dir,id+'-failure.png')});fs.writeFileSync(path.join(dir,id+'-failure-body.txt'),await p.locator('body').innerText(),{flag:'wx'});}
      catch(captureError){console.error('CAPTURE_ERROR',captureError.stack);}}
    finally{await c.close();}
  }}finally{await browser.close();}if(failures)process.exitCode=1;
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
