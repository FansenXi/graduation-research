'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const options={viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true};
async function screenshot(page,name){if(evidence){fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,name)});}}
async function rename(page,from,to){
  await page.getByLabel('搜索知识对象').fill(from);await button(page,from).click();
  await button(page,'记录').click();await button(page,'载入当前节点').click();
  await page.locator('#field-name').fill(to);await button(page,'更新当前记录').click();
  await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();await button(page,'关闭编辑面板').click();
}
async function capture(page){return page.evaluate(async()=>{
  const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),pair=await h.readWorkspaceHistoryCache(key);
  return {key,pair,raw:await w.materializeWorkspace(w.workspaceFromLocalSession(pair.workspace))};
});}
async function download(page,name){
  const event=page.waitForEvent('download',{timeout:15000}).then(value=>({value}),()=>({timeout:true}));
  await button(page,name).click();
  const alert=page.locator('.project-file-controls').getByRole('alert');
  const error=alert.waitFor({timeout:15000}).then(async()=>({message:await alert.innerText()}),()=>({timeout:true}));
  const result=await Promise.race([event,error]);if(result.message)throw Error(`下载被拒绝：${result.message}`);
  if(!result.value)throw Error('下载未开始');return fs.readFileSync(await result.value.path());
}
async function recover(page,buttonName,file){
  const chooser=page.waitForEvent('filechooser');await button(page,buttonName).click();
  const event=page.waitForEvent('download',{timeout:15000}).then(value=>({value}),()=>({timeout:true}));
  await (await chooser).setFiles(file);
  const alert=page.locator('.project-file-controls').getByRole('alert');
  const error=alert.waitFor({timeout:15000}).then(async()=>({message:await alert.innerText()}),()=>({timeout:true}));
  const result=await Promise.race([event,error]);if(result.message)throw Error(`恢复被拒绝：${result.message}`);
  if(!result.value)throw Error('恢复下载未开始');return fs.readFileSync(await result.value.path());
}
async function main(){
  const codec=await import('../mailuo/sw/dist/project-files/src/index.js');
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../mailuo/sw/tests/fixtures/authored-view-two-layers.json'),'utf8'));
  const input=Buffer.from(JSON.stringify(fixture));
  const project=await codec.decodeProject(await codec.convertWorkspaceToCurrentProject(input,{name:'保存恢复测试',sourceName:'原输入.json'}));
  const attachment=Buffer.from([0,9,127,255,18]),extension=Buffer.from('来源扩展\0');
  for(const [kind,resourcePath,bytes] of [['attachment','attachments/a.bin',attachment],['vendor-data','extension/keep.bin',extension]]){
    project.manifest.resources.push({kind,path:resourcePath,size:bytes.length,sha256:hash(bytes),keep:{test:true}});
    project.resources.set(resourcePath,new Uint8Array(bytes));
  }
  const original=Buffer.from(await codec.encodeProject(project));
  const wrong=await codec.decodeProject(original),changed=Buffer.from('不同附件');
  const descriptor=wrong.manifest.resources.find(item=>item.path==='attachments/a.bin');
  descriptor.size=changed.length;descriptor.sha256=hash(changed);wrong.resources.set(descriptor.path,new Uint8Array(changed));
  const wrongBytes=Buffer.from(await codec.encodeProject(wrong));assert.equal(wrong.manifest.projectId,project.manifest.projectId);
  if(evidence)fs.mkdirSync(evidence,{recursive:true});
  const dir=fs.mkdtempSync(path.join(evidence||os.tmpdir(),'saved-source-'));
  const originalFile=path.join(dir,'原项目A.mlproj'),wrongFile=path.join(dir,'错误同ID.mlproj'),inputFile=path.join(dir,'导入工作区.json');
  const importedInput=Buffer.from(JSON.stringify(project.workspace));
  fs.writeFileSync(originalFile,original,{flag:'wx'});fs.writeFileSync(wrongFile,wrongBytes,{flag:'wx'});fs.writeFileSync(inputFile,importedInput,{flag:'wx'});
  const originalHash=hash(original);console.log(`project A sha256=${originalHash}; imported input sha256=${hash(importedInput)}; wrong sha256=${hash(wrongBytes)}`);
  const unchanged=()=>{assert.equal(hash(fs.readFileSync(originalFile)),originalHash);assert.deepEqual(fs.readFileSync(inputFile),importedInput);};
  async function check(bytes,name){
    const result=await codec.decodeProject(bytes);assert.equal(result.workspace.records.find(item=>item.id==='person:a').fields.name,name);
    assert.deepEqual(result.workspace.relations,project.workspace.relations);assert.deepEqual(result.workspace.sources,project.workspace.sources);
    for(const resource of project.manifest.resources.filter(item=>item.kind!=='workspace')){
      assert.deepEqual(result.manifest.resources.find(item=>item.path===resource.path),resource);
      assert.deepEqual(Buffer.from(result.resources.get(resource.path)),Buffer.from(project.resources.get(resource.path)));
    }
    return result;
  }
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext(options);
  await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>[await (await navigator.storage.getDirectory()).getFileHandle('saved-recovery.mlproj')]}));
  const page=await context.newPage();page.setDefaultTimeout(12000);
  try{
    await page.goto(new URL('?renderer=2d',base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await page.evaluate(async data=>{const file=await(await navigator.storage.getDirectory()).getFileHandle('saved-recovery.mlproj',{create:true});
      const writer=await file.createWritable();await writer.write(Uint8Array.from(data));await writer.close();},Array.from(original));
    const currentBytes=async()=>Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await(await(await navigator.storage.getDirectory()).getFileHandle('saved-recovery.mlproj')).getFile().then(file=>file.arrayBuffer())))));
    await button(page,'项目文件').click();await button(page,'打开项目').click();
    const dialog=page.getByRole('dialog',{name:'未保存的修改'});if(await dialog.isVisible())await button(dialog,'切换并打开').click();
    await page.getByText('保存恢复测试',{exact:true}).waitFor();
    await button(page,'项目文件').click();await rename(page,'甲','保存版本B');await button(page,'项目文件').click();
    await button(page,'保存项目').click();await page.getByRole('status').filter({hasText:'已保存项目'}).waitFor();
    const savedB=await currentBytes();await check(savedB,'保存版本B');assert.deepEqual(await download(page,'下载最近保留的备份'),original);
    await button(page,'项目文件').click();await rename(page,'保存版本B','保存版本C');await button(page,'项目文件').click();
    await button(page,'保存项目').click();await page.getByRole('status').filter({hasText:'已保存项目'}).waitFor();
    const savedC=await currentBytes();await check(savedC,'保存版本C');assert.deepEqual(await download(page,'下载最近保留的备份'),savedB);
    const bFile=path.join(dir,'保存版本B.mlproj'),cFile=path.join(dir,'保存版本C.mlproj');fs.writeFileSync(bFile,savedB,{flag:'wx'});fs.writeFileSync(cFile,savedC,{flag:'wx'});
    console.log(`PASS saved B=${hash(savedB)} C=${hash(savedC)}, backups A and B`);
    await button(page,'项目文件').click();await rename(page,'保存版本C','继续编辑D');await page.reload();
    await button(page,'项目文件').click();await button(page,'使用原项目恢复副本').waitFor();
    try{const restored=await recover(page,'使用原项目恢复副本',cFile);await check(restored,'继续编辑D');}
    catch(error){await screenshot(page,'saved-c-rejected.png');if(evidence)fs.writeFileSync(path.join(evidence,'failure.txt'),String(error)+'\n',{flag:'wx'});throw error;}
    assert.deepEqual(fs.readFileSync(cFile),savedC);assert.deepEqual(await currentBytes(),savedC);
    for(const file of [originalFile,bFile]){const restored=await recover(page,'使用原项目恢复副本',file);await check(restored,'继续编辑D');}
    assert.deepEqual(fs.readFileSync(bFile),savedB);unchanged();await screenshot(page,'saved-recovered.png');
    console.log('PASS selected C, opening A and previous backup B restore current D without changing inputs');

    const ordinary=await browser.newContext(options);await ordinary.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    try{const p=await ordinary.newPage();p.setDefaultTimeout(12000);await p.goto(new URL('?renderer=2d',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();
      await button(p,'项目文件').click();let chooser=p.waitForEvent('filechooser');await button(p,'打开项目').click();
      const warning=p.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
      await(await chooser).setFiles(originalFile);await p.getByText('保存恢复测试',{exact:true}).waitFor();await button(p,'项目文件').click();
      await rename(p,'甲','下载版本B');await button(p,'项目文件').click();const copyB=await download(p,'下载项目副本');await check(copyB,'下载版本B');
      const copyFile=path.join(dir,'下载版本B.mlproj');fs.writeFileSync(copyFile,copyB,{flag:'wx'});
      await button(p,'项目文件').click();await rename(p,'下载版本B','下载后编辑');await p.reload();await button(p,'项目文件').click();
      const before=await capture(p);let unexpected=false;p.on('download',()=>{unexpected=true;});
      chooser=p.waitForEvent('filechooser');await button(p,'使用原项目恢复副本').click();await(await chooser).setFiles(wrongFile);
      await p.getByRole('alert').filter({hasText:/摘要不匹配/}).waitFor();assert.equal(unexpected,false);assert.deepEqual(await capture(p),before);
      await check(await recover(p,'使用原项目恢复副本',copyFile),'下载后编辑');assert.deepEqual(fs.readFileSync(copyFile),copyB);unchanged();
      await screenshot(p,'download-recovered.png');console.log('PASS downloaded B recovery; wrong same-ID project rejected');
      // Damage only this isolated test context's prepared-output record, then require rejection.
      await p.evaluate(async ({key,digest})=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
        try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').put({format:'damaged'},'project-prepared-output:v1:'+key+':'+digest);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}}, {key:before.key,digest:hash(copyB)});
      unexpected=false;chooser=p.waitForEvent('filechooser');await button(p,'使用原项目恢复副本').click();await(await chooser).setFiles(copyFile);
      await p.getByRole('alert').filter({hasText:/摘要不匹配/}).waitFor();assert.equal(unexpected,false);assert.deepEqual(await capture(p),before);
      await screenshot(p,'damaged-record-rejected.png');console.log('PASS damaged prepared-output record rejected without changing workspace');
    }finally{await ordinary.close();}

    // A v1 source with no prepared-output records must still accept its original project.
    const legacy=await browser.newContext(options);await legacy.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    try{const p=await legacy.newPage();p.setDefaultTimeout(12000);await p.goto(new URL('?renderer=2d',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();
      await button(p,'项目文件').click();const chooser=p.waitForEvent('filechooser');await button(p,'打开项目').click();
      const warning=p.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
      await(await chooser).setFiles(originalFile);await p.getByText('保存恢复测试',{exact:true}).waitFor();await button(p,'项目文件').click();
      await rename(p,'甲','旧来源编辑');const before=await capture(p);
      const metadata=async()=>p.evaluate(async key=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
        try{return await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces'),source=store.get('project-cache-source:v1:'+key),keys=store.getAllKeys();tx.oncomplete=()=>resolve({source:source.result,outputs:keys.result.filter(item=>typeof item==='string'&&item.startsWith('project-prepared-output:v1:'+key+':'))});tx.onabort=()=>reject(tx.error);});}finally{db.close();}},before.key);
      const originalMetadata=await metadata();assert.equal(originalMetadata.source.version,1);assert.equal(originalMetadata.outputs.length,0);
      await p.reload();await button(p,'项目文件').click();const firstLegacy=await recover(p,'使用原项目恢复副本',originalFile);await check(firstLegacy,'旧来源编辑');
      const after=await metadata();assert.deepEqual(after.source,originalMetadata.source);assert.equal(after.outputs.length,1);unchanged();const legacyFile=path.join(dir,'旧来源首次输出.mlproj');fs.writeFileSync(legacyFile,firstLegacy,{flag:'wx'});await check(await recover(p,'使用原项目恢复副本',legacyFile),'旧来源编辑');console.log('PASS legacy first output reselected for recovery sha256='+hash(firstLegacy));
      await screenshot(p,'legacy-source-recovered.png');console.log('PASS v1 source without output records recovers from original; first output initializes metadata');
      await p.evaluate(async key=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
        try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').put({format:'damaged'},key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}},after.outputs[0]);
      let unexpected=false;p.on('download',()=>{unexpected=true;});const retry=p.waitForEvent('filechooser');await button(p,'使用原项目恢复副本').click();await(await retry).setFiles(originalFile);
      await p.getByRole('alert').filter({hasText:'已准备项目记录损坏或来源不匹配'}).waitFor();assert.equal(unexpected,false);assert.deepEqual(await capture(p),before);unchanged();
      await screenshot(p,'record-write-rejected.png');console.log('PASS mismatched existing record blocks download and preserves cache and input');
    }finally{await legacy.close();}

    const blocked=await browser.newContext(options);
    await blocked.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>[await (await navigator.storage.getDirectory()).getFileHandle('blocked-write.mlproj')]}));
    try{const p=await blocked.newPage();p.setDefaultTimeout(12000);await p.goto(new URL('?renderer=2d',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();
      await p.evaluate(async data=>{const handle=await(await navigator.storage.getDirectory()).getFileHandle('blocked-write.mlproj',{create:true});const writer=await handle.createWritable();await writer.write(Uint8Array.from(data));await writer.close();},Array.from(original));
      const physical=async()=>Buffer.from(await p.evaluate(async()=>Array.from(new Uint8Array(await(await(await navigator.storage.getDirectory()).getFileHandle('blocked-write.mlproj')).getFile().then(file=>file.arrayBuffer())))));
      await button(p,'项目文件').click();await button(p,'打开项目').click();const warning=p.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
      await p.getByText('保存恢复测试',{exact:true}).waitFor();await button(p,'项目文件').click();await rename(p,'甲','记录受损前保存');await button(p,'项目文件').click();
      await button(p,'保存项目').click();await p.getByRole('status').filter({hasText:'已保存项目'}).waitFor();const bytes=await physical(),before=await capture(p);
      await p.evaluate(async ({key,digest})=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
        try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').put({format:'damaged'},'project-prepared-output:v1:'+key+':'+digest);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}},{key:before.key,digest:hash(bytes)});
      await button(p,'保存项目').click();await p.getByRole('alert').filter({hasText:'已准备项目记录损坏或来源不匹配'}).waitFor();
      assert.deepEqual(await physical(),bytes);assert.deepEqual(await capture(p),before);unchanged();await screenshot(p,'record-writeback-rejected.png');
      console.log('PASS mismatched existing record blocks file write and preserves project and cache');
    }finally{await blocked.close();}

    const imported=await browser.newContext(options);await imported.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    try{const p=await imported.newPage();p.setDefaultTimeout(12000);await p.goto(base);const chooser=p.waitForEvent('filechooser');
      await button(p,'导入工作区').click();await(await chooser).setFiles(inputFile);await button(p.getByRole('dialog',{name:'导入工作区副本'}),'导入副本').click();
      await p.waitForURL(url=>url.searchParams.has('workspace'));await p.getByRole('group',{name:'当前视图图层'}).waitFor();
      await rename(p,'甲','导入下载B');await button(p,'项目文件').click();const copy=await download(p,'下载导入项目副本');
      const saved=await codec.decodeProject(copy);assert.equal(saved.workspace.records.find(item=>item.id==='person:a').fields.name,'导入下载B');
      assert.deepEqual(Buffer.from(saved.resources.get('original/input')),importedInput);
      const copyFile=path.join(dir,'导入生成B.mlproj');fs.writeFileSync(copyFile,copy,{flag:'wx'});
      await button(p,'项目文件').click();await rename(p,'导入下载B','导入后编辑');const before=await capture(p);
      await p.evaluate(async key=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
        try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').delete('project-import-bytes:v1:'+key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}},before.key);
      await p.reload();await button(p,'项目文件').click();await button(p,'重选导入原文件').waitFor();
      const output=await recover(p,'重选导入原文件',copyFile),decoded=await codec.decodeProject(output);
      assert.equal(decoded.workspace.records.find(item=>item.id==='person:a').fields.name,'导入后编辑');
      for(const resource of saved.manifest.resources.filter(item=>item.kind!=='workspace')){
        assert.deepEqual(decoded.manifest.resources.find(item=>item.path===resource.path),resource);
        assert.deepEqual(Buffer.from(decoded.resources.get(resource.path)),Buffer.from(saved.resources.get(resource.path)));
      }
      assert.deepEqual(decoded.workspace.relations,saved.workspace.relations);assert.deepEqual(decoded.workspace.sources,saved.workspace.sources);
      assert.deepEqual(Buffer.from(decoded.resources.get('original/input')),importedInput);assert.deepEqual(fs.readFileSync(copyFile),copy);unchanged();
      await screenshot(p,'imported-recovered.png');console.log('PASS imported workspace recovers from registered B after cached original bytes are removed');
    }finally{await imported.close();}
  }finally{await context.close();await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
