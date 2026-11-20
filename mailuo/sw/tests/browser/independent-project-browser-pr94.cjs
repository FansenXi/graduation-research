'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:19277/';
const candidate=process.env.MAILUO_CANDIDATE_SW;
if(!candidate)throw Error('MAILUO_CANDIDATE_SW is required');
const evidence=process.env.MAILUO_QA_EVIDENCE||path.join(__dirname,'../../../docs/acceptance/independent-project-file-pr94/browser');
const python=process.env.MAILUO_PYTHON||'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe';

async function run(){
  fs.mkdirSync(evidence,{recursive:true});
  const browser=await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext({viewport:{width:1100,height:720},acceptDownloads:true});
  const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(String(error)));
  await page.route('**/__qa_project_pr94__',route=>route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>项目文件独立测试页</title><body><main><h1>项目文件接口测试页</h1><p>此页面只测试文件接口，不是脉络 App。</p><button id="download">下载测试副本</button><p id="result">等待操作</p><button id="download-unbound">下载未绑定项目</button><p id="unbound-result">等待操作</p></main></body></html>`}));
  try{
    await page.goto(new URL('/__qa_project_pr94__',base).href);
    const modulePath='/@fs/'+path.join(candidate,'packages/project-files/src/index.ts').replaceAll('\\','/');
    const setup=await page.evaluate(async modulePath=>{
      const p=await import(modulePath),enc=new TextEncoder();
      const base=await p.createEmptyProject('独立浏览器项目'),doc=await p.decodeProject(base);
      const draft=structuredClone(doc.workspace);draft.qaNote='未保存草稿';
      const draftBytes=await p.encodeProject(await p.replaceProjectWorkspace(doc,enc.encode(JSON.stringify(draft))));
      const external=structuredClone(doc.workspace);external.qaNote='外部修改';
      const externalBytes=await p.encodeProject(await p.replaceProjectWorkspace(doc,enc.encode(JSON.stringify(external))));
      const root=await navigator.storage.getDirectory(),handle=await root.getFileHandle('source.mlproj',{create:true});
      const write=async value=>{const writer=await handle.createWritable();await writer.write(value);await writer.close();};
      await write(base);
      const backupDb=await p.openProjectBackupDatabase('independent-pr94-backup');
      const validate=async value=>{await p.validateProjectForWrite(value);};
      const session=await p.openProjectSession(base,{validate,source:p.browserProjectFileTarget(handle,backupDb)});
      await session.setDraft(draftBytes,0);
      const prepared=await p.prepareBrowserProjectDownload(session,'独立副本.mlproj');
      const unbound=await p.openProjectSession(draftBytes,{validate});
      const unboundPrepared=await p.prepareBrowserProjectDownload(unbound,'未绑定副本.mlproj');
      Object.assign(window,{qaProject:{p,base,draftBytes,externalBytes,handle,backupDb,validate,session,prepared,write,unbound,unboundPrepared}});
      document.querySelector('#download').addEventListener('click',()=>{
        const result=p.downloadPreparedProjectCopy(session,prepared);window.qaDownload=result;
        const state=session.read();
        document.querySelector('#result').textContent=`${result.status} / ${result.binding} / dirty=${state.dirty} / revision=${state.revision}`;
      });
      document.querySelector('#download-unbound').addEventListener('click',()=>{
        const result=p.downloadPreparedProjectCopy(unbound,unboundPrepared);window.qaUnboundDownload=result;
        const state=unbound.read();
        document.querySelector('#unbound-result').textContent=`${result.status} / ${result.binding} / dirty=${state.dirty} / revision=${state.revision}`;
      });
      return {dirty:session.read().dirty,revision:session.read().revision,source:await session.checkSource()};
    },modulePath);
    assert.equal(setup.dirty,true);assert.equal(setup.source.status,'unchanged');
    const event=page.waitForEvent('download');
    await page.getByRole('button',{name:'下载测试副本'}).click();
    const download=await event;
    assert.equal(download.suggestedFilename(),'独立副本.mlproj');
    const downloaded=fs.readFileSync(await download.path());
    const observed=await page.evaluate(async()=>{
      const q=window.qaProject;
      return {result:window.qaDownload,dirty:q.session.read().dirty,revision:q.session.read().revision,
        source:await q.session.checkSource(),sourceBytes:Array.from(new Uint8Array(await (await q.handle.getFile()).arrayBuffer())),
        base:Array.from(q.base),draft:Array.from(q.draftBytes)};
    });
    assert.deepEqual(observed.result,{status:'download-requested',binding:'unbound-download',revision:1});
    assert.equal(observed.dirty,true);assert.equal(observed.revision,1);assert.equal(observed.source.status,'unchanged');
    assert.deepEqual(observed.sourceBytes,observed.base);assert.deepEqual(downloaded,Buffer.from(observed.draft));
    const copy=path.join(evidence,'downloaded-copy.mlproj');fs.writeFileSync(copy,downloaded);
    const inspector=spawnSync(python,['-c','import json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z: print(json.dumps(json.loads(z.read("workspace.json")),ensure_ascii=True))',copy],{encoding:'utf8'});
    assert.equal(inspector.status,0,inspector.stderr);assert.equal(JSON.parse(inspector.stdout).qaNote,'未保存草稿');
    const unboundEvent=page.waitForEvent('download');
    await page.getByRole('button',{name:'下载未绑定项目'}).click();
    const unboundDownload=await unboundEvent;
    assert.equal(unboundDownload.suggestedFilename(),'未绑定副本.mlproj');
    assert.deepEqual(fs.readFileSync(await unboundDownload.path()),Buffer.from(observed.draft));
    const unbound=await page.evaluate(async()=>({result:window.qaUnboundDownload,dirty:window.qaProject.unbound.read().dirty,
      source:await window.qaProject.unbound.checkSource()}));
    assert.deepEqual(unbound.result,{status:'download-requested',binding:'unbound-download',revision:0});
    assert.equal(unbound.dirty,true);assert.deepEqual(unbound.source,{status:'unbound'});
    await page.screenshot({path:path.join(evidence,'download-state.png')});
    const failure=await page.evaluate(async()=>{
      const q=window.qaProject,p=q.p;
      // A second real OPFS writer changes the source after the session was opened.
      await q.write(q.externalBytes);
      let conflict;try{await q.session.save();}catch(error){conflict={name:error.name,message:error.message,expected:error.expected,actual:error.actual};}
      const current=new Uint8Array(await (await q.handle.getFile()).arrayBuffer()),state=q.session.read();
      const recovery=await q.session.exportDraft();
      const recovered=await p.restoreProjectDraft(recovery,{validate:q.validate,source:p.browserProjectFileTarget(q.handle,q.backupDb)});
      const recoveredSource=await recovered.checkSource();
      await q.write(q.base);
      // The underlying stream is a real OPFS writer; the wrapper injects failure after writing and before close.
      const interrupted={getFile:()=>q.handle.getFile(),createWritable:async options=>{
        const writer=await q.handle.createWritable(options);
        return {write:async bytes=>{await writer.write(bytes);throw Error('QA injected write failure');},
          abort:()=>writer.abort(),close:()=>writer.close()};
      }};
      const failing=await p.openProjectSession(q.base,{validate:q.validate,source:p.browserProjectFileTarget(interrupted,q.backupDb)});
      await failing.setDraft(q.draftBytes,0);
      let failure;try{await failing.save();}catch(error){failure={name:error.name,message:error.message,outcome:error.outcome,backup:error.backup};}
      const backup=await p.readProjectBackup(q.backupDb,failure.backup),after=new Uint8Array(await (await q.handle.getFile()).arrayBuffer());
      const failureState=failing.read();
      // Close succeeds in the real OPFS stream, but its acknowledgement is lost.
      // The adapter must report an unknown outcome and retain the old backup.
      const uncertainHandle={getFile:()=>q.handle.getFile(),createWritable:async options=>{
        const writer=await q.handle.createWritable(options);
        return {write:bytes=>writer.write(bytes),abort:()=>writer.abort(),
          close:async()=>{await writer.close();throw Error('QA injected post-close acknowledgement loss');}};
      }};
      const uncertain=await p.openProjectSession(q.base,{validate:q.validate,source:p.browserProjectFileTarget(uncertainHandle,q.backupDb)});
      await uncertain.setDraft(q.draftBytes,0);
      let uncertainError;try{await uncertain.save();}catch(error){uncertainError={name:error.name,message:error.message,outcome:error.outcome,backup:error.backup};}
      const uncertainSource=new Uint8Array(await (await q.handle.getFile()).arrayBuffer());
      const uncertainBackup=await p.readProjectBackup(q.backupDb,uncertainError.backup);
      const uncertainState=uncertain.read(),uncertainStatus=await uncertain.checkSource();
      // A prepared download must stop being usable after the draft revision changes.
      const old=await p.prepareBrowserProjectDownload(failing,'过期副本.mlproj');
      await failing.setDraft(q.base,1);let stale='';try{p.downloadPreparedProjectCopy(failing,old);}catch(error){stale=error.message;}
      return {conflict,externalPreserved:JSON.stringify([...current])===JSON.stringify([...q.externalBytes]),dirty:state.dirty,
        draftPreserved:JSON.stringify([...state.bytes])===JSON.stringify([...q.draftBytes]),recoveredDirty:recovered.read().dirty,recoveredSource,
        failure,backupPreserved:JSON.stringify([...backup])===JSON.stringify([...q.base]),
        sourcePreserved:JSON.stringify([...after])===JSON.stringify([...q.base]),failureDirty:failureState.dirty,
        failureDraftPreserved:JSON.stringify([...failureState.bytes])===JSON.stringify([...q.draftBytes]),
        uncertain:{error:uncertainError,sourceIsDraft:JSON.stringify([...uncertainSource])===JSON.stringify([...q.draftBytes]),
          backupPreserved:JSON.stringify([...uncertainBackup])===JSON.stringify([...q.base]),dirty:uncertainState.dirty,
          draftPreserved:JSON.stringify([...uncertainState.bytes])===JSON.stringify([...q.draftBytes]),source:uncertainStatus},stale};
    });
    assert.equal(failure.conflict.name,'ProjectSourceChangedError');assert.equal(failure.externalPreserved,true);
    assert.equal(failure.dirty,true);assert.equal(failure.draftPreserved,true);assert.equal(failure.recoveredDirty,true);
    assert.equal(failure.recoveredSource.status,'changed');
    assert.equal(failure.failure.name,'ProjectWriteError');assert.equal(failure.failure.outcome,'not-committed');
    assert.match(failure.failure.message,/QA injected write failure/);assert.equal(failure.backupPreserved,true);assert.equal(failure.sourcePreserved,true);
    assert.equal(failure.failureDirty,true);assert.equal(failure.failureDraftPreserved,true);
    assert.equal(failure.uncertain.error.name,'ProjectWriteError');assert.equal(failure.uncertain.error.outcome,'unknown');
    assert.equal(failure.uncertain.sourceIsDraft,true);assert.equal(failure.uncertain.backupPreserved,true);
    assert.equal(failure.uncertain.dirty,true);assert.equal(failure.uncertain.draftPreserved,true);assert.equal(failure.uncertain.source.status,'changed');
    assert.match(failure.stale,/draft changed since download/);assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(evidence,'browser-results.json'),JSON.stringify({browser:browser.version(),download:observed.result,
      afterDownload:{dirty:observed.dirty,revision:observed.revision,source:observed.source},unbound,failure,errors},null,2));
    console.log('PASS real download remains unbound and dirty; OPFS conflict, recovery, staged write failure and stale download');
  }catch(error){
    await page.screenshot({path:path.join(evidence,'failure.png')}).catch(()=>{});
    fs.writeFileSync(path.join(evidence,'failure.json'),JSON.stringify({error:String(error.stack||error),errors},null,2));throw error;
  }finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
