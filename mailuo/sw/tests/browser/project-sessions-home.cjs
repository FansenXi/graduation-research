'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

async function main(){
  const root=process.cwd(),evidence=process.env.MAILUO_BROWSER_EVIDENCE;
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mailuo-session-home-'));
  const {LocalProjectAuthority}=await import('../../tools/local-project-authority.mjs');
  const {createEmptyProject}=await import('../../dist/project-files/src/project-codec.js');
  const authority=new LocalProjectAuthority(dir),aBytes=await createEmptyProject('同名项目'),bBytes=await createEmptyProject('同名项目');
  const first=await authority.open(aBytes),second=await authority.open(aBytes),other=await authority.open(bBytes),legacy=await authority.open(bBytes),orphan=await authority.open(bBytes);
  const snapshot=await authority.createCheckpoint(first.sessionId,first.clientId,{expectedRevision:0,requestId:crypto.randomUUID(),name:'初稿快照'});
  const fork=await authority.restoreCheckpoint(first.sessionId,first.clientId,{id:snapshot.id,expectedRevision:0});
  const legacyFile=path.join(dir,legacy.sessionId,'session.json'),legacyMetadata=JSON.parse(await fs.readFile(legacyFile,'utf8'));
  await fs.writeFile(legacyFile,JSON.stringify({version:1,projectId:legacyMetadata.projectId,sha256:legacyMetadata.sha256}));
  const orphanFile=path.join(dir,orphan.sessionId,'session.json'),orphanMetadata=JSON.parse(await fs.readFile(orphanFile,'utf8'));
  orphanMetadata.source={kind:'checkpoint',parentSessionId:crypto.randomUUID(),checkpointId:'missing-checkpoint',sourceRevision:0};
  await fs.writeFile(orphanFile,JSON.stringify(orphanMetadata));
  const server=spawn(process.execPath,['tools/run-project-server.mjs'],{cwd:root,env:{...process.env,MAILUO_SERVICE_ROOT:dir,MAILUO_SERVICE_PORT:'0'},windowsHide:true,stdio:['ignore','pipe','pipe']});
  let browser;
  try{
    const address=await new Promise((resolve,reject)=>{let text='';const timer=setTimeout(()=>reject(Error('service start timeout')),15000);
      server.stdout.on('data',chunk=>{text+=chunk;if(text.includes('\n')){clearTimeout(timer);try{resolve(JSON.parse(text.split('\n')[0]).address)}catch(e){reject(e)}}});
      server.on('exit',code=>reject(Error(`service exited ${code}`)));server.stderr.on('data',chunk=>process.stderr.write(chunk));});
    browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],
      ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(address);await page.getByRole('heading',{name:'项目会话'}).waitFor();
    const groups=page.locator('.project-group');assert.equal(await groups.count(),2);
    const groupA=groups.filter({has:page.locator(`a[href*="${first.sessionId}"]`)}),groupB=groups.filter({has:page.locator(`a[href*="${other.sessionId}"]`)});
    assert.notEqual(first.projectId,other.projectId);assert.equal(await groupA.count(),1);assert.equal(await groupB.count(),1);
    await groupA.locator(':scope > summary').click();await groupB.locator(':scope > summary').click();
    assert.match(await groupB.innerText(),/时间未知/);assert.match(await groupB.innerText(),/来源未知/);assert.match(await groupB.innerText(),/来源快照不可用/);
    await page.getByText('滚动查看更多项目和会话',{exact:true}).waitFor();
    const scroll=page.locator('.project-groups');await scroll.evaluate(element=>{element.scrollTop=element.scrollHeight});
    assert.ok(await scroll.evaluate(element=>element.scrollTop)>0);await page.locator(`a[href*="${legacy.sessionId}"]`).scrollIntoViewIfNeeded();
    await scroll.evaluate(element=>{element.scrollTop=0});
    for(const session of [first,second,other,legacy,orphan,fork])assert.equal(await page.locator(`.session-node-content a[href*="${session.sessionId}"]`).count(),1);
    assert.equal(await page.getByRole('link',{name:'打开会话查看快照 初稿快照'}).getAttribute('href'),`?project-session=${encodeURIComponent(first.sessionId)}`);
    const ancestry=async session=>page.locator(`.session-node-content a[href*="${session.sessionId}"]`).evaluate(a=>({container:a.closest('.session-node').parentElement.className,checkpoint:a.closest('.checkpoint-node')?.querySelector('strong')?.textContent}));
    assert.equal((await ancestry(first)).container,'session-roots');assert.equal((await ancestry(second)).container,'session-roots');
    assert.equal((await ancestry(orphan)).container,'session-roots');
    assert.deepEqual(await ancestry(fork),{container:'session-branches',checkpoint:'初稿快照'});
    if(evidence){await fs.mkdir(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,'home-1440.png')});await page.setViewportSize({width:1024,height:768});await page.screenshot({path:path.join(evidence,'home-1024.png')});}
    await page.getByRole('link',{name:'打开会话查看快照 初稿快照'}).click();await page.locator('.workbench').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('project-session'),first.sessionId);
    for(const session of [first,second,other,legacy,orphan,fork]){
      await page.goto(address);const group=page.locator('.project-group').filter({has:page.locator(`a[href*="${session.sessionId}"]`)});await group.locator(':scope > summary').click();
      await page.locator(`.session-node-content a[href*="${session.sessionId}"]`).click();await page.locator('.workbench').waitFor();
      assert.equal(new URL(page.url()).searchParams.get('project-session'),session.sessionId);
      const snapshot=await page.evaluate(async id=>{const token=document.querySelector('meta[name="mailuo-service-token"]').content,client=sessionStorage.getItem(`mailuo.service-client.v1:${id}`);
        const response=await fetch(`/api/sessions/${id}/snapshot`,{headers:{Authorization:`Bearer ${token}`,'X-Mailuo-Client':client}});return response.json();},session.sessionId);
      assert.equal(snapshot.projectId,session.projectId);assert.equal(snapshot.revision,session.revision);
    }
    assert.deepEqual(errors,[]);console.log('PASS distinct projects, independent openings, real snapshot lineage, legacy metadata and all session links');
  }finally{if(browser)await browser.close();server.kill();}
}
main().catch(error=>{console.error(error);process.exitCode=1});
