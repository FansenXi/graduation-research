'use strict';

// Exercise V2 project resources and read-only recovery in the actual App.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const target=process.env.MAILUO_TARGET_SW,base=process.env.MAILUO_BASE_URL,out=process.env.MAILUO_BROWSER_EVIDENCE;
if(!target||!base||!out)throw Error('Set MAILUO_TARGET_SW, MAILUO_BASE_URL and MAILUO_BROWSER_EVIDENCE');
const hash=value=>createHash('sha256').update(value).digest('hex');
const clone=value=>structuredClone(value);
const results=[];

async function run(){
  const codec=await import(pathToFileURL(path.join(target,'dist/project-files/src/index.js')).href);
  const workspace=JSON.parse(fs.readFileSync(path.join(out,'fixtures/workspace-v2.json'),'utf8'));
  workspace.contexts=[{format:'mailuo-research-context',formatVersion:'0.1',
    context:{id:'context:qa',typeId:'research.context',label:'验收语境',focusRecordIds:['person:a'],activityRecordIds:[],claimIds:['claim:qa'],
      sourceIds:['source:letter'],sectionIds:[],pathIds:[],viewIds:[],anchorIds:[],macroAnchorIds:['person:a','person:b'],
      status:'draft',author:'验收',version:1,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',revisionHistory:[]},
    sections:[],memberships:[],anchors:[],paths:[],views:[],
    claims:[{id:'claim:qa',contextId:'context:qa',subjectIds:['person:a'],activityIds:[],statement:'验收断言',
      evidence:{sourceIds:['source:letter'],relationIds:['relation:letter']},reviewStatus:'inference',author:'验收',createdAt:'2026-01-01T00:00:00Z'}]}];
  const workspaceBytes=Buffer.from(JSON.stringify(workspace));
  fs.writeFileSync(path.join(out,'fixtures/project-workspace-input.json'),workspaceBytes);
  const document=await codec.decodeProject(await codec.convertWorkspaceToProject(workspaceBytes,{name:'独立验收项目',sourceName:'original-v2.json'}));
  assert.deepEqual(document.workspace,workspace);
  document.manifest.unknownMetadata={retain:[0,null,'额外元数据']};
  const attachment=Buffer.from([0,255,128,13,10,42]),opaque=Buffer.from([9,0,8,255,10]);
  for(const [kind,name,bytes] of [['attachment','attachments/original.bin',attachment],['vendor-data','extensions/opaque.bin',opaque]]){
    document.manifest.resources.push({kind,path:name,size:bytes.length,sha256:hash(bytes),extra:{retained:true}});
    document.resources.set(name,new Uint8Array(bytes));
  }
  const project=Buffer.from(await codec.encodeProject(document)),projectPath=path.join(out,'fixtures/independent-v2.mlproj');
  fs.writeFileSync(projectPath,project);
  const snapshot=fs.readFileSync(path.join(target,'tests/runtime/fixtures/named-snapshot-gui.json'));
  const readonlyDocument=await codec.decodeProject(project);
  readonlyDocument.manifest.resources.push({kind:'snapshot',path:'snapshots/named.json',size:snapshot.length,sha256:hash(snapshot)});
  readonlyDocument.resources.set('snapshots/named.json',new Uint8Array(snapshot));
  const readonlyProject=Buffer.from(await codec.encodeProject(readonlyDocument,{verifySnapshot:async bytes=>assert.deepEqual(Buffer.from(bytes),snapshot)}));
  const readonlyPath=path.join(out,'fixtures/independent-readonly.mlproj');fs.writeFileSync(readonlyPath,readonlyProject);
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  async function newContext(){
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',acceptDownloads:true,reducedMotion:'reduce'});
    await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    return context;
  }
  async function open(page,file){
    await page.getByRole('button',{name:'项目文件',exact:true}).click();
    await page.getByRole('button',{name:'打开项目',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'未保存的修改'}),chooser=page.waitForEvent('filechooser');
    if(await dialog.isVisible())await dialog.getByRole('button',{name:'切换并打开'}).click();
    await(await chooser).setFiles(file);
    await page.getByText('独立验收项目',{exact:true}).waitFor();
  }
  const readCache=page=>page.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    try{return await new Promise((resolve,reject)=>{const r=db.transaction('workspaces').objectStore('workspaces').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}finally{db.close();}});
  function inspect(saved,expected){
    assert.deepEqual(saved.workspace,expected,'workspace fields including citations and unknown data');
    assert.deepEqual(Buffer.from(saved.resources.get('original/input')),workspaceBytes);
    assert.deepEqual(Buffer.from(saved.resources.get('attachments/original.bin')),attachment);
    assert.deepEqual(Buffer.from(saved.resources.get('extensions/opaque.bin')),opaque);
    assert.deepEqual(saved.manifest.unknownMetadata,{retain:[0,null,'额外元数据']});
    for(const p of ['attachments/original.bin','extensions/opaque.bin'])assert.deepEqual(saved.manifest.resources.find(x=>x.path===p).extra,{retained:true});
    const stripped=value=>{const x=clone(value),d=x.resources.find(r=>r.kind==='workspace');delete d.size;delete d.sha256;return x;};
    assert.deepEqual(stripped(saved.manifest),stripped(document.manifest),'all other manifest fields and resources must remain unchanged');
  }
  try{
    let context,page;const result={case:'project-copy-and-recovery',projectSha256:hash(project),workspaceSha256:hash(workspaceBytes)};
    try{
      context=await newContext();page=await context.newPage();page.setDefaultTimeout(8000);
      await page.goto(new URL('?renderer=2d',base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
      await page.getByRole('button',{name:'记录',exact:true}).click();await page.getByPlaceholder('未命名节点').fill('旧缓存保留节点');
      await page.getByRole('button',{name:'创建新记录',exact:true}).click();await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
      await page.getByRole('button',{name:'关闭编辑面板'}).click();await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
      await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
      await page.getByRole('button',{name:'版本快照',exact:true}).click();await page.getByLabel('快照名称').fill('旧缓存快照');
      await page.getByRole('button',{name:'保存命名快照'}).click();await page.getByRole('status').filter({hasText:'已保存「旧缓存快照」'}).waitFor();
      await page.getByRole('button',{name:'版本快照',exact:true}).click();const oldUrl=page.url();
      await open(page,projectPath);assert.notEqual(page.url(),oldUrl);
      await page.getByRole('button',{name:'版本快照',exact:true}).click();
      assert.equal(await page.getByRole('button',{name:'预览恢复 旧缓存快照'}).count(),0);
      await page.getByRole('button',{name:'版本快照',exact:true}).click();
      const old=await context.newPage();old.setDefaultTimeout(8000);await old.goto(oldUrl);
      await old.getByLabel('搜索知识对象').fill('旧缓存保留节点');await old.getByRole('button',{name:'旧缓存保留节点',exact:true}).waitFor();
      await old.getByRole('button',{name:'版本快照',exact:true}).click();await old.getByRole('button',{name:'预览恢复 旧缓存快照'}).waitFor();await old.close();
      await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
      await page.getByRole('status').filter({hasText:'已保存到本地缓存；项目文件请在“项目文件”面板保存或下载副本。'}).waitFor();
      await page.getByLabel('搜索知识对象').fill('甲');await page.getByRole('button',{name:'甲',exact:true}).click();
      await page.getByRole('button',{name:'记录',exact:true}).click();await page.getByRole('button',{name:'载入当前节点',exact:true}).click();
      await page.locator('#field-name').fill('甲-项目验收');await page.getByRole('button',{name:'更新当前记录',exact:true}).click();
      await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();await page.getByRole('button',{name:'关闭编辑面板'}).click();
      await page.getByRole('button',{name:'项目文件',exact:true}).click();
      const pending=page.waitForEvent('download');await page.getByRole('button',{name:'下载项目副本',exact:true}).click();
      const copy=fs.readFileSync(await(await pending).path());fs.writeFileSync(path.join(out,'project-copy.mlproj'),copy);
      const expected=clone(workspace);expected.records.find(r=>r.id==='person:a').fields.name='甲-项目验收';expected.records.find(r=>r.id==='person:a').revision=1;
      inspect(await codec.decodeProject(copy),expected);
      await page.getByText('有未保存修改',{exact:true}).waitFor();
      await page.screenshot({path:path.join(out,'independent-copy-unsaved.png')});
      await page.reload();await page.getByRole('button',{name:'项目文件',exact:true}).click();
      const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'使用原项目恢复副本',exact:true}).click();
      const recovery=page.waitForEvent('download');await(await chooser).setFiles(projectPath);
      const recoveryBytes=fs.readFileSync(await(await recovery).path());fs.writeFileSync(path.join(out,'project-recovery.mlproj'),recoveryBytes);
      inspect(await codec.decodeProject(recoveryBytes),expected);
      assert.equal(hash(fs.readFileSync(projectPath)),hash(project),'original project file must remain unchanged');
      result.status='PASS';result.copySha256=hash(copy);result.recoverySha256=hash(recoveryBytes);
      result.preserved=['full V2 workspace','citations','source versions','origin bytes','attachment bytes','unknown resources','manifest metadata','original project','old cache and snapshot slot'];
    }catch(error){result.status='FAIL';result.error=String(error.stack||error);if(page)await page.screenshot({path:path.join(out,'independent-roundtrip-fail.png')}).catch(()=>{});}
    finally{results.push(result);if(context)await context.close();fs.writeFileSync(path.join(out,'roundtrip-results.json'),JSON.stringify({browser:browser.version(),base,results},null,2));console.log(result.status,result.case,JSON.stringify(result));}

    let context2,page2;const readonlyResult={case:'readonly-refresh',projectSha256:hash(readonlyProject)};
    try{
      context2=await newContext();page2=await context2.newPage();page2.setDefaultTimeout(8000);
      await page2.goto(new URL('?renderer=3d',base).href);await page2.getByRole('heading',{name:'空工作区'}).waitFor();
      await open(page2,readonlyPath);await page2.getByText(/只读：项目中的命名快照尚未验证/).waitFor();
      const initial=await readCache(page2);
      for(const name of ['记录','关系','画布建点','编辑图层','保存到本地缓存'])
        assert.equal(await page2.getByRole('button',{name,exact:true}).isDisabled(),true,`${name} must be disabled`);
      await page2.reload();await page2.getByText('只读项目：来源或命名快照尚未验证。',{exact:true}).waitFor();
      for(const name of ['记录','关系','画布建点','编辑图层','保存到本地缓存'])
        assert.equal(await page2.getByRole('button',{name,exact:true}).isDisabled(),true,`${name} must remain disabled after reload`);
      const canvas=page2.locator('.spatial-canvas-host canvas').first();await canvas.waitFor();const box=await canvas.boundingBox();
      await page2.mouse.click(box.x+box.width*.65,box.y+box.height*.5);await page2.waitForTimeout(1800);
      assert.deepEqual(await readCache(page2),initial,'reload, canvas click and automatic-save interval must not change read-only cache');
      await page2.getByLabel('搜索知识对象').fill('甲');await page2.getByRole('button',{name:'甲',exact:true}).click();
      assert.equal(await page2.getByRole('button',{name:'编辑记录',exact:true}).count(),0);
      assert.equal(await page2.getByRole('button',{name:'删除共享记录',exact:true}).count(),0);
      assert.equal(hash(fs.readFileSync(readonlyPath)),hash(readonlyProject));
      await page2.screenshot({path:path.join(out,'independent-readonly-3d.png')});readonlyResult.status='PASS';
    }catch(error){readonlyResult.status='FAIL';readonlyResult.error=String(error.stack||error);if(page2)await page2.screenshot({path:path.join(out,'independent-readonly-fail.png')}).catch(()=>{});}
    finally{results.push(readonlyResult);if(context2)await context2.close();fs.writeFileSync(path.join(out,'roundtrip-results.json'),JSON.stringify({browser:browser.version(),base,results},null,2));console.log(readonlyResult.status,readonlyResult.case,JSON.stringify(readonlyResult));}
  }finally{await browser.close();}
  if(results.some(result=>result.status!=='PASS'))process.exitCode=1;
}
run().catch(error=>{console.error(error);process.exitCode=1;});
