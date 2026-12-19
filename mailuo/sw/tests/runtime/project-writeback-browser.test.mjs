import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build as bundle} from 'esbuild';
import {build as buildSite} from 'vite';
import {decodeZipBytes,encodeZipBytes} from '../../dist/archive-engine/src/index.js';
import {convertWorkspaceToCurrentProject,decodeProject,encodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';
import {createProjectServer} from '../../tools/local-project-server.mjs';

const require=createRequire(import.meta.url),{chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const old=await readFile(join(root,'tests/fixtures/authored-view-two-layers.json'));
const project=await decodeProject(await convertWorkspaceToCurrentProject(old,{name:'浏览器写回',sourceName:'old.json'}));
const attachment=Uint8Array.of(0,253,17,225,255,0);
const attachmentPath='attachments/扫描原件.bin';
project.resources.set(attachmentPath,attachment);
project.manifest.resources.push({kind:'attachment',path:attachmentPath,size:attachment.length,sha256:createHash('sha256').update(attachment).digest('hex')});
const initial=await encodeProject(project),base=await decodeProject(initial);
const modified=structuredClone(base.workspace);modified.records[0].fields.name='浏览器保存';
const changed=await encodeProject(await replaceProjectWorkspace(base,new TextEncoder().encode(JSON.stringify(modified))));
const tempBase=await realpath(tmpdir()),profile=await mkdtemp(join(tempBase,'mailuo-write-browser-'));
const actual=await realpath(profile);assert.equal(dirname(actual),tempBase);assert.ok(basename(actual).startsWith('mailuo-write-browser-'));
const site=join(actual,'site'),module='/opfs-test.js';
let server,origin,context;
async function start(){
  context=await chromium.launchPersistentContext(join(actual,'chromium'),{headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const page=context.pages()[0]??await context.newPage();
  await page.route('**/__project-writeback__',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html>'}));
  await page.goto(origin+'/__project-writeback__');return page;
}
try{
  const web=join(root,'apps/web-react');
  await buildSite({root:web,configFile:join(web,'vite.config.ts'),configLoader:'runner',cacheDir:join(actual,'vite-cache'),logLevel:'error',build:{outDir:site}});
  await bundle({entryPoints:[join(root,'packages/project-files/src/index.ts')],outfile:join(site,module.slice(1)),bundle:true,format:'esm',platform:'browser'});
  server=await createProjectServer({root:join(actual,'sessions'),site,token:randomUUID()});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(Number(process.env.MAILUO_PROJECT_WRITE_TEST_PORT||0),'127.0.0.1',resolve);});
  origin='http://127.0.0.1:'+server.address().port;
  const page=await start();
  const downloadPromise=page.waitForEvent('download',{timeout:30000});downloadPromise.catch(()=>{});
  const first=await page.evaluate(async({module,initial,changed})=>{
    const p=await import(module),base=Uint8Array.from(initial),draft=Uint8Array.from(changed);
    const root=await navigator.storage.getDirectory(),handle=await root.getFileHandle('working.mlproj',{create:true});
    const set=async bytes=>{const writer=await handle.createWritable();await writer.write(bytes);await writer.close();};
    await set(base);
    const backupDb=await p.openProjectBackupDatabase('browser-backup-test');
    const validate=async bytes=>{await p.decodeProject(bytes);};
    try{
      const target=p.browserProjectFileTarget(handle,backupDb),session=await p.openProjectSession(base,{validate,source:target});
      await session.setDraft(draft,0);
      const prepared=await p.prepareBrowserProjectDownload(session,'研究副本.mlproj');
      const downloaded=p.downloadPreparedProjectCopy(session,prepared);
      const copyState={dirty:session.read().dirty,revision:session.read().revision,source:await session.checkSource()};
      const sourceAfterCopy=new Uint8Array(await (await handle.getFile()).arrayBuffer());
      const saved=await session.save();
      const backup=await p.readProjectBackup(backupDb,saved.backup);
      const savedBytes=new Uint8Array(await (await handle.getFile()).arrayBuffer());
      await session.setDraft(base,1);await set(base);let conflict='';
      try{await session.save();}catch(error){conflict=error.message;}
      const externalRetained=new Uint8Array(await (await handle.getFile()).arrayBuffer());
      // The underlying writer is real; a controlled failure after its write
      // tests abort before close and retains the verified backup.
      const interruptedHandle={getFile:()=>handle.getFile(),createWritable:async options=>{
        const writer=await handle.createWritable(options);
        return {write:async bytes=>{await writer.write(bytes);throw Error('simulated interruption');},
          abort:()=>writer.abort(),close:()=>writer.close()};
      }};
      const interrupted=await p.openProjectSession(base,{validate,source:p.browserProjectFileTarget(interruptedHandle,backupDb)});
      await interrupted.setDraft(draft,0);let failure='',failureBackup,failureOutcome;
      try{await interrupted.save();}catch(error){failure=error.message;failureBackup=error.backup;failureOutcome=error.outcome;}
      const failedBackup=await p.readProjectBackup(backupDb,failureBackup);
      const afterInterrupt=new Uint8Array(await (await handle.getFile()).arrayBuffer());
      await set(draft);
      const staleSession=await p.openProjectSession(base,{validate});await staleSession.setDraft(draft,0);
      const stalePrepared=await p.prepareBrowserProjectDownload(staleSession,'过期.mlproj');await staleSession.setDraft(base,1);
      let staleError='';try{p.downloadPreparedProjectCopy(staleSession,stalePrepared);}catch(error){staleError=error.message;}
      return {downloaded,copyState,sourceAfterCopy:Array.from(sourceAfterCopy),capability:saved.capability,backup:saved.backup,backupBytes:Array.from(backup),savedBytes:Array.from(savedBytes),
        conflict,externalRetained:Array.from(externalRetained),draftRetained:Array.from(session.read().bytes),
        failure,failureOutcome,failedBackup:Array.from(failedBackup),interruptedDirty:interrupted.read().dirty,afterInterrupt:Array.from(afterInterrupt),
        staleError};
    }finally{backupDb.close();}
  },{module,initial:Array.from(initial),changed:Array.from(changed)});
  const download=await downloadPromise;
  assert.equal(download.suggestedFilename(),'研究副本.mlproj');assert.deepEqual(await readFile(await download.path()),Buffer.from(changed));
  assert.deepEqual(first.downloaded,{status:'download-requested',binding:'unbound-download',revision:1});
  assert.equal(first.copyState.dirty,true);assert.equal(first.copyState.revision,1);assert.equal(first.copyState.source.status,'unchanged');
  assert.deepEqual(first.sourceAfterCopy,Array.from(initial));
  assert.equal(first.capability,'optimistic-check');assert.equal(typeof first.backup,'string');
  assert.deepEqual(first.backupBytes,Array.from(initial));assert.deepEqual(first.savedBytes,Array.from(changed));
  assert.match(first.conflict,/source file changed/);assert.deepEqual(first.externalRetained,Array.from(initial));assert.deepEqual(first.draftRetained,Array.from(initial));
  assert.match(first.failure,/simulated interruption/);assert.equal(first.failureOutcome,'not-committed');assert.deepEqual(first.failedBackup,Array.from(initial));
  assert.equal(first.interruptedDirty,true);assert.deepEqual(first.afterInterrupt,Array.from(initial));
  assert.match(first.staleError,/draft changed since download/);
  await context.close();context=undefined;
  const reopened=await start();
  const second=await reopened.evaluate(async({module,backup})=>{
    const p=await import(module),root=await navigator.storage.getDirectory(),handle=await root.getFileHandle('working.mlproj');
    const source=new Uint8Array(await (await handle.getFile()).arrayBuffer());
    const raw=(await p.decodeProject(source)).workspace;
    const db=await p.openProjectBackupDatabase('browser-backup-test');
    try{return {name:raw.records[0].fields.name,source:Array.from(source),backup:Array.from(await p.readProjectBackup(db,backup))};}finally{db.close();}
  },{module,backup:first.backup});
  assert.equal(second.name,'浏览器保存');assert.deepEqual(second.backup,Array.from(initial));
  assert.deepEqual(second.source,Array.from(changed));
  await verifyNamedSnapshot(reopened,Buffer.from(second.source));
  console.log('PASS browser download, OPFS writeback, backup, conflict, abort, restart and named checkpoint round trip');
}finally{
  await context?.close();
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  await rm(actual,{recursive:true,force:true});
}

async function verifyNamedSnapshot(page,sourceFile){
  const pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
  await page.goto(origin);
  await page.locator('input[type=file][accept=".mlproj"]').setInputFiles({name:'已保存.mlproj',mimeType:'application/zip',buffer:sourceFile});
  await page.waitForURL(/project-session=/);
  const sourceUrl=page.url(),name='写回后的研究副本';
  await page.getByRole('button',{name:'项目文件',exact:true}).click();
  await page.getByRole('button',{name:'版本快照',exact:true}).click();
  const menu=page.getByRole('region',{name:'版本快照'});
  await menu.getByLabel('快照名称').fill(name);
  const created=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/checkpoint-create'));
  await menu.getByRole('button',{name:'保存命名快照',exact:true}).click();
  const response=await created;
  assert.equal(response.status(),200);
  const checkpoint=await response.json();
  assert.equal(checkpoint.name,name);assert.ok(checkpoint.id);assert.equal(checkpoint.revision,0);
  // The accessible name includes revision/time metadata; locate the snapshot by its semantic prefix.
  const exportButton=menu.getByRole('button',{name:new RegExp('^导出快照 '+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+' ·')});
  try{await exportButton.waitFor({timeout:10000});}
  catch(error){console.error(JSON.stringify({menu:await menu.innerText(),pageErrors,url:page.url()}));throw error;}
  assert.equal(await exportButton.count(),1,'one named snapshot export button');
  const exportLabel=await exportButton.getAttribute('aria-label');
  const downloadEvent=page.waitForEvent('download');
  await exportButton.click();
  let download;
  try{download=await downloadEvent;}
  catch(error){console.error(JSON.stringify({exportLabel,pageErrors,url:page.url()}));throw error;}
  const bytes=await readFile(await download.path()),saved=await decodeProject(bytes);
  assert.equal(saved.manifest.name,'浏览器写回');assert.deepEqual(saved.workspace,modified);
  for(const resource of base.manifest.resources.filter(item=>item.kind!=='workspace'))
    assert.deepEqual(saved.resources.get(resource.path),base.resources.get(resource.path));

  const input=menu.getByLabel('选择快照文件');
  const opened=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/sessions');
  await input.setInputFiles({name:download.suggestedFilename(),mimeType:'application/zip',buffer:bytes});
  const restored=await (await opened).json();
  assert.deepEqual(restored.workspace,modified);
  assert.notEqual(restored.sessionId,new URL(sourceUrl).searchParams.get('project-session'));
  const link=menu.getByRole('link',{name:'打开导入的工作区（新标签页）'});
  assert.equal(new URL(await link.getAttribute('href'),origin).searchParams.get('project-session'),restored.sessionId);

  // Each compressed member is valid; the service must detect a changed attachment
  // by comparing its contents against the project manifest on import.
  const entries=decodeZipBytes(bytes);
  entries.get(attachmentPath)[0]^=255;
  await input.setInputFiles({name:'损坏的快照.mlproj',mimeType:'application/zip',buffer:Buffer.from(encodeZipBytes(entries))});
  const error=menu.getByRole('alert');await error.waitFor();
  assert.match(await error.innerText(),/project resource checksum mismatch/);
  assert.equal(await link.count(),0);assert.equal(page.url(),sourceUrl);
  const previewEvent=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/checkpoint-preview'));
  await menu.getByRole('button',{name:new RegExp('^预览快照 '+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+' ·')}).click();
  const previewResponse=await previewEvent,preview=await previewResponse.json();
  assert.equal(previewResponse.status(),200);assert.deepEqual(preview.snapshot,checkpoint);
  assert.deepEqual(preview.changes,[]);
}
