'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const port=process.env.MAILUO_IMPORT_PRESERVATION_PORT||'19837';
const base=process.env.MAILUO_BASE_URL||`http://127.0.0.1:${port}/`;
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

async function run(){
  const packages=await import('../../dist/package-io/src/index.js');
  const codec=await import('../../dist/project-files/src/index.js');
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  const binary=Buffer.from([0,255,128,13,10,42]);
  const old={...fixture,unknownRoot:{note:'未知根字段',nested:[1,null]},exchange:{legacy:'保留'},
    sourceVersions:[{sourceId:'source:letter',versionId:'old',pages:[{pageId:'1',text:'旧版原文'}]}],
    citations:[{id:'old-citation',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'1'}}]};
  const v2={...fixture,formatVersion:'0.5.2',unknownRoot:{note:'V2 未知字段'},
    sourceVersions:[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'1',text:'原文'}]}],
    citations:[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'1'},status:'unverified'}],
    exchange:{format:'mailuo-exchange',version:1,origin:{kind:'archive',name:'旧附件.zip',size:binary.length,sha256:sha(binary),base64:binary.toString('base64')},vendor:{keep:true}}};
  const pendingBase=structuredClone(v2);pendingBase.schema.relationTypes[0].roles.recipient={min:1,max:1};
  const v3=await packages.migrateWorkspaceV2ToV3(pendingBase);
  const {prepareAnyWorkspaceBatch}=await import('../../tools/workspace-batch.mjs');
  const pending=(await prepareAnyWorkspaceBatch(v3,[{type:'record.delete-linked',id:'person:b',expectedRevision:0}])).workspace;
  const cases=[
    {label:'V1 JSON',name:'旧工作区.json',bytes:Buffer.from(JSON.stringify(old,null,2)),workspace:old,home:true},
    {label:'V1 ZIP',name:'旧工作区.zip',bytes:Buffer.from(packages.exportPackArchive(fixture)),workspace:fixture},
    {label:'V2 JSON',name:'工作区 V2.json',bytes:Buffer.from(JSON.stringify(v2,null,2)),workspace:v2,home:true},
    {label:'V2 ZIP',name:'工作区 V2.zip',bytes:Buffer.from(await packages.encodePackArchiveV2(v2)),workspace:v2},
    {label:'V3 JSON',name:'当前工作区.json',bytes:Buffer.from(JSON.stringify(pending,null,2)),workspace:pending,home:true},
  ];
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mailuo-import-'));
  const evidence=process.env.MAILUO_IMPORT_EVIDENCE;
  if(evidence)fs.mkdirSync(evidence,{recursive:true});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const failures=[];
  try{
    for(const item of cases){
      const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',acceptDownloads:true,reducedMotion:'reduce'});
      try{
        await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
        const page=await context.newPage();page.setDefaultTimeout(6000);
        const inputFile=path.join(root,item.name);fs.writeFileSync(inputFile,item.bytes);const inputSha=sha(fs.readFileSync(inputFile));
        if(item.home){
          await page.goto(base);await button(page,'导入工作区').waitFor();
          const chooser=page.waitForEvent('filechooser');await button(page,'导入工作区').click();await(await chooser).setFiles(inputFile);
          await page.getByRole('dialog',{name:'导入工作区副本'}).getByRole('button',{name:'导入副本'}).click();
        }else{
          await page.goto(new URL('?renderer=2d',base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
          const oldUrl=page.url();
          await button(page,'记录').click();await page.getByPlaceholder('未命名节点').fill('原缓存节点');
          await button(page,'创建新记录').click();await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
          await button(page,'关闭编辑面板').click();await button(page,'保存到本地缓存').click();
          await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
          await button(page,'导入到新工作区').click();
          const chooser=page.waitForEvent('filechooser');
          const dialog=page.getByRole('dialog',{name:'未保存的修改'});
          if(await dialog.isVisible())await dialog.getByRole('button',{name:'保留草稿并继续'}).click();
          await(await chooser).setFiles(inputFile);
          await page.getByRole('dialog',{name:'导入工作区副本'}).getByRole('button',{name:'导入副本'}).click();await page.waitForURL(url=>url.href!==oldUrl);
          const previous=await context.newPage();await previous.goto(oldUrl);await previous.getByLabel('搜索知识对象').fill('原缓存节点');
          await button(previous,'原缓存节点').waitFor();await previous.close();
        }
        await page.getByLabel('搜索知识对象').fill('甲');await button(page,'甲').click();
        await button(page,'记录').click();await button(page,'载入当前节点').click();
        const edited=`甲修订 ${item.label}`;await page.locator('#field-name').fill(edited);await button(page,'更新当前记录').click();
        await button(page,'关闭编辑面板').click();await button(page,'保存到本地缓存').click();
        await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
        await page.reload();await page.getByLabel('搜索知识对象').fill(edited);await button(page,edited).waitFor();
        await button(page,'项目文件').click();
        await button(page,'下载导入项目副本').waitFor();
        if(evidence&&item.label==='V1 JSON')await page.screenshot({path:path.join(evidence,'imported-copy.png')});
        const download=page.waitForEvent('download',{timeout:6000});
        await button(page,'下载导入项目副本').click();
        const saved=fs.readFileSync(await(await download).path()),project=await codec.decodeProject(saved);
        assert.equal(project.workspace.formatVersion,'0.5.3',`${item.label}: migrated to current workspace`);
        assert.equal(project.workspace.records.find(record=>record.id==='person:a').fields.name,edited);
        for(const key of ['schema','relations','sources','views','unknownRoot','sourceVersions','citations'])
          if(Object.hasOwn(item.workspace,key))assert.deepEqual(project.workspace[key],item.workspace[key],`${item.label}: ${key}`);
        if(item.workspace.formatVersion==='0.5.2'||item.workspace.formatVersion==='0.5.3')assert.deepEqual(project.workspace.exchange,item.workspace.exchange);
        if(item.workspace===old)assert.deepEqual(project.workspace.exchange.displacedRoot,{exchange:old.exchange});
        assert.deepEqual(Buffer.from(project.resources.get('original/input')),item.bytes,`${item.label}: exact original`);
        assert.equal(sha(fs.readFileSync(inputFile)),inputSha,`${item.label}: source unchanged`);
        await page.getByText(/未绑定可写项目文件/).first().waitFor();
        if(item.label==='V1 JSON'){
          await page.evaluate(async()=>{
            const key='workspace:'+new URL(location.href).searchParams.get('workspace');
            const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('mailuo-v05-workspace',1);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
            try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').delete('project-import-bytes:v1:'+key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}
          });
          let extraDownloads=0;page.on('download',()=>extraDownloads++);
          await button(page,'下载导入项目副本').click();
          await page.getByRole('alert').filter({hasText:'原文件缓存缺失或损坏'}).waitFor();assert.equal(extraDownloads,0);
          if(evidence)await page.screenshot({path:path.join(evidence,'missing-source.png')});
          const wrong=page.waitForEvent('filechooser');await button(page,'重选导入原文件').click();
          await(await wrong).setFiles({name:'不匹配.json',mimeType:'application/json',buffer:Buffer.from('{}')});
          await page.getByRole('alert').filter({hasText:'摘要不匹配'}).waitFor();assert.equal(extraDownloads,0);
          const reselect=page.waitForEvent('filechooser');await button(page,'重选导入原文件').click();
          const recoveredDownload=page.waitForEvent('download');await(await reselect).setFiles(inputFile);
          const recovered=await codec.decodeProject(fs.readFileSync(await(await recoveredDownload).path()));
          assert.deepEqual(Buffer.from(recovered.resources.get('original/input')),item.bytes);
          assert.equal(recovered.workspace.records.find(record=>record.id==='person:a').fields.name,edited);
        }
        const reopened=await context.newPage();reopened.setDefaultTimeout(6000);
        await reopened.goto(new URL(`?workspace=reopen-${sha(item.bytes).slice(0,12)}&renderer=2d`,base).href);await reopened.getByRole('heading',{name:'空工作区'}).waitFor();
        await button(reopened,'项目文件').click();await button(reopened,'打开项目').click();
        const chooser=reopened.waitForEvent('filechooser');
        const dialog=reopened.getByRole('dialog',{name:'未保存的修改'});
        if(await dialog.isVisible())await dialog.getByRole('button',{name:'切换并打开'}).click();
        await(await chooser).setFiles({name:'导入副本.mlproj',mimeType:'application/zip',buffer:saved});
        await reopened.getByLabel('搜索知识对象').fill(edited);await button(reopened,edited).waitFor();await reopened.close();
        console.log(`PASS ${item.label}: import, edit, reload, download, source bytes and reopen`);
      }catch(error){failures.push({label:item.label,error});console.error(`FAIL ${item.label}: ${error.stack||error}`);}
      finally{await context.close();}
    }
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',acceptDownloads:true,reducedMotion:'reduce'});
    try{
      await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
      const originalProject=await codec.decodeProject(await codec.convertWorkspaceToProject(Buffer.from(JSON.stringify(v2)),{name:'旧研究项目',sourceName:'旧工作区.json'}));
      for(const [kind,path,bytes] of [['attachment','attachments/source.bin',binary],['vendor-data','vendor/data.bin',Buffer.from([255,0,42])]]){
        originalProject.manifest.resources.push({kind,path,size:bytes.length,sha256:sha(bytes),unknown:'保留'});originalProject.resources.set(path,bytes);
      }
      originalProject.manifest.unknownManifest={keep:true};
      const oldBytes=Buffer.from(await codec.encodeProject(originalProject)),oldPath=path.join(root,'旧项目.mlproj');fs.writeFileSync(oldPath,oldBytes);
      const page=await context.newPage();page.setDefaultTimeout(6000);
      await page.goto(new URL('?workspace=legacy-project-migration&renderer=2d',base).href);
      await page.getByRole('heading',{name:'空工作区'}).waitFor();const before=page.url();
      async function selectOldProject(){
        await button(page,'打开项目').click();const chooser=page.waitForEvent('filechooser');
        const confirm=page.getByRole('dialog',{name:'未保存的修改'});
        if(await confirm.isVisible())await confirm.getByRole('button',{name:'切换并打开'}).click();
        await(await chooser).setFiles(oldPath);await page.getByRole('dialog',{name:'迁移旧项目'}).waitFor();
      }
      await button(page,'项目文件').click();await selectOldProject();
      if(evidence)await page.screenshot({path:path.join(evidence,'project-migration-confirm.png')});
      await page.getByRole('dialog',{name:'迁移旧项目'}).getByRole('button',{name:'取消'}).click();
      assert.equal(page.url(),before);await selectOldProject();
      await page.getByRole('dialog',{name:'迁移旧项目'}).getByRole('button',{name:'创建迁移副本并打开'}).click();
      await page.getByText(/迁移后的项目副本尚未绑定文件/).waitFor();
      await button(page,'项目文件').click();await page.getByLabel('搜索知识对象').fill('甲');await button(page,'甲').click();
      await button(page,'记录').click();await button(page,'载入当前节点').click();
      await page.locator('#field-name').fill('旧项目迁移后修改');await button(page,'更新当前记录').click();
      await button(page,'关闭编辑面板').click();await button(page,'保存到本地缓存').click();
      await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();await page.reload();
      await page.getByLabel('搜索知识对象').fill('旧项目迁移后修改');await button(page,'旧项目迁移后修改').waitFor();
      await button(page,'项目文件').click();const download=page.waitForEvent('download');await button(page,'下载导入项目副本').click();
      const migrated=await codec.decodeProject(fs.readFileSync(await(await download).path()));
      assert.equal(migrated.workspace.formatVersion,'0.5.3');assert.equal(migrated.workspace.records.find(record=>record.id==='person:a').fields.name,'旧项目迁移后修改');
      assert.deepEqual(migrated.manifest.unknownManifest,{keep:true});assert.deepEqual(Buffer.from(migrated.resources.get('attachments/source.bin')),binary);
      assert.deepEqual(Buffer.from(migrated.resources.get('vendor/data.bin')),Buffer.from([255,0,42]));
      const oldDescriptor=migrated.manifest.resources.find(item=>item.kind==='original'&&item.sourceName==='旧项目.mlproj');
      assert.ok(oldDescriptor);assert.deepEqual(Buffer.from(migrated.resources.get(oldDescriptor.path)),oldBytes);
      assert.equal(sha(fs.readFileSync(oldPath)),sha(oldBytes));
      await page.evaluate(async()=>{
        const key='workspace:'+new URL(location.href).searchParams.get('workspace');
        const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('mailuo-v05-workspace',1);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
        try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').delete('project-import-bytes:v1:'+key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}
      });
      await button(page,'下载导入项目副本').click();await page.getByRole('alert').filter({hasText:'原文件缓存缺失或损坏'}).waitFor();
      const reselect=page.waitForEvent('filechooser');await button(page,'重选导入原文件').click();
      const recoveredDownload=page.waitForEvent('download');await(await reselect).setFiles(oldPath);
      const recovered=await codec.decodeProject(fs.readFileSync(await(await recoveredDownload).path()));
      assert.equal(recovered.workspace.records.find(record=>record.id==='person:a').fields.name,'旧项目迁移后修改');
      assert.deepEqual(Buffer.from(recovered.resources.get(oldDescriptor.path)),oldBytes);
      console.log('PASS V2 project: explicit copy migration, edit, reload, resources and original project bytes');
    }catch(error){failures.push({label:'V2 project',error});console.error(`FAIL V2 project: ${error.stack||error}`);}
    finally{await context.close();}
  }finally{await browser.close();}
  if(failures.length)throw Error(`${failures.length} import preservation scenario(s) failed`);
}
async function main(){
  const root=path.resolve(__dirname,'../..');
  const server=process.env.MAILUO_BASE_URL?undefined:spawn(process.execPath,
    [path.join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',port,'--strictPort'],
    {cwd:path.join(root,'apps/web-react'),stdio:'ignore',windowsHide:true});
  try{
    if(server){let ready=false;for(let i=0;i<100;i++){
      if(server.exitCode!==null)throw Error('Vite exited');
      if(await fetch(base).then(response=>response.ok).catch(()=>false)){ready=true;break;}
      await new Promise(resolve=>setTimeout(resolve,100));
    }if(!ready)throw Error('Vite did not start');}
    await run();
  }finally{if(server&&server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
