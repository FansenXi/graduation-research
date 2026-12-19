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
  const authority=new LocalProjectAuthority(dir),aBytes=await createEmptyProject('同名项目'),bBytes=await createEmptyProject('同名项目'),cBytes=await createEmptyProject('同名项目'),dBytes=await createEmptyProject('独立项目');
  const first=await authority.open(aBytes),second=await authority.open(aBytes),other=await authority.open(bBytes),legacy=await authority.open(bBytes),legacy2=await authority.open(bBytes),orphan=await authority.open(bBytes),equalProject=await authority.open(cBytes);
  const uniqueFirst=await authority.open(dBytes),uniqueSecond=await authority.open(dBytes);
  const snapshot=await authority.createCheckpoint(first.sessionId,first.clientId,{expectedRevision:0,requestId:crypto.randomUUID(),name:'初稿快照'});
  const fork=await authority.restoreCheckpoint(first.sessionId,first.clientId,{id:snapshot.id,expectedRevision:0});
  for(const item of [legacy,legacy2]){const legacyFile=path.join(dir,item.sessionId,'session.json'),legacyMetadata=JSON.parse(await fs.readFile(legacyFile,'utf8'));
    await fs.writeFile(legacyFile,JSON.stringify({version:1,projectId:legacyMetadata.projectId,sha256:legacyMetadata.sha256}));}
  const orphanFile=path.join(dir,orphan.sessionId,'session.json'),orphanMetadata=JSON.parse(await fs.readFile(orphanFile,'utf8'));
  orphanMetadata.source={kind:'checkpoint',parentSessionId:crypto.randomUUID(),checkpointId:'missing-checkpoint',sourceRevision:0};
  await fs.writeFile(orphanFile,JSON.stringify(orphanMetadata));
  async function setCreated(item,createdAt){const file=path.join(dir,item.sessionId,'session.json'),metadata=JSON.parse(await fs.readFile(file,'utf8'));metadata.createdAt=createdAt;await fs.writeFile(file,JSON.stringify(metadata));}
  await setCreated(first,'2020-01-01T00:00:04.111Z');await setCreated(second,'2020-01-01T00:00:04.222Z');
  for(const item of [other,orphan,equalProject])await setCreated(item,'2020-01-01T00:00:04.333Z');
  await setCreated(uniqueFirst,'2020-01-01T00:00:08.701Z');await setCreated(uniqueSecond,'2020-01-01T00:00:08.702Z');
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
    await page.goto(address);await page.getByRole('heading',{name:'最近项目'}).waitFor();
    const groups=page.locator('.project-row');assert.equal(await groups.count(),4);
    const groupA=groups.filter({has:page.locator(`a.project-row__open[href*="${first.sessionId}"]`)}),groupB=groups.filter({has:page.locator(`a.project-row__open[href*="${other.sessionId}"]`)}),groupC=groups.filter({has:page.locator(`a.project-row__open[href*="${equalProject.sessionId}"]`)});
    const uniqueGroup=groups.filter({has:page.locator(`a.project-row__open[href*="${uniqueFirst.sessionId}"]`)});assert.match(await uniqueGroup.locator('.project-row__heading').innerText(),/\.701/);
    assert.notEqual(first.projectId,other.projectId);assert.equal(await groupA.count(),1);assert.equal(await groupB.count(),1);
    await groupA.locator('.history-branches > summary.project-row__summary').click();await groupB.locator('.history-branches > summary.project-row__summary').click();await groupC.locator('.history-branches > summary.project-row__summary').click();
    const localSecond=await page.evaluate(()=>new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date('2020-01-01T00:00:04.000Z')));
    const summaryA=await groupA.locator('.project-row__heading').innerText(),summaryB=await groupB.locator('.project-row__heading').innerText(),summaryC=await groupC.locator('.project-row__heading').innerText();
    assert.ok(summaryA.includes(`${localSecond}.111`));assert.ok(summaryB.includes(`${localSecond}.333`));assert.ok(summaryC.includes(`${localSecond}.333`));
    assert.match(summaryB,new RegExp(other.projectId.slice(-8)));assert.match(summaryC,new RegExp(equalProject.projectId.slice(-8)));
    const sessionText=async item=>page.locator(`.session-node-content a[href*="${item.sessionId}"]`).evaluate(a=>a.closest('.session-node-content').innerText);
    assert.match(await sessionText(first),/\.111/);assert.match(await sessionText(second),/\.222/);assert.match(await sessionText(equalProject),/\.333/);
    assert.match(await sessionText(other),new RegExp(other.sessionId.slice(-8)));assert.match(await sessionText(orphan),new RegExp(orphan.sessionId.slice(-8)));
    assert.match(await sessionText(legacy),new RegExp(legacy.sessionId.slice(-8)));assert.match(await sessionText(legacy2),new RegExp(legacy2.sessionId.slice(-8)));
    assert.match(await groupB.innerText(),/时间未知/);assert.match(await groupB.innerText(),/来源未知/);assert.match(await groupB.innerText(),/来源快照不可用/);
    const scroll=page.locator('.project-groups');
    if(await scroll.evaluate(element=>element.scrollHeight>element.clientHeight+1)){
      await scroll.evaluate(element=>{element.scrollTop=element.scrollHeight});
      assert.ok(await scroll.evaluate(element=>element.scrollTop)>0);
      await scroll.evaluate(element=>{element.scrollTop=0});
    }
    for(const session of [first,second,other,legacy,legacy2,orphan,equalProject,fork,uniqueFirst,uniqueSecond]){
      assert.equal(await page.locator(`a.project-row__open[href="?project-session=${encodeURIComponent(session.sessionId)}"]`).count(),1);
    }
    await uniqueGroup.locator('.history-branches > summary.project-row__summary').click();
    for(const session of [first,second,other,legacy,legacy2,orphan,equalProject,fork,uniqueFirst,uniqueSecond])assert.equal(await page.locator(`.session-node-content a[href*="${session.sessionId}"]`).count(),1);
    assert.equal(await page.getByRole('link',{name:/^预览快照 初稿快照/}).getAttribute('href'),`?project-session=${encodeURIComponent(first.sessionId)}&checkpoint=${encodeURIComponent(snapshot.id)}`);
    const ancestry=async session=>page.locator(`.session-node-content a[href*="${session.sessionId}"]`).evaluate(a=>({container:a.closest('.session-node').parentElement.className,checkpoint:a.closest('.checkpoint-node')?.querySelector('strong')?.textContent}));
    assert.equal((await ancestry(first)).container,'session-roots');assert.equal((await ancestry(second)).container,'session-roots');
    assert.equal((await ancestry(orphan)).container,'session-roots');
    assert.deepEqual(await ancestry(fork),{container:'session-branches',checkpoint:'初稿快照'});
    if(evidence){await fs.mkdir(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,'home-1440.png')});await page.setViewportSize({width:1024,height:768});await page.screenshot({path:path.join(evidence,'home-1024.png')});}
    const later=await authority.open(await createEmptyProject('同名项目'));await setCreated(later,'2020-01-01T00:00:04.555Z');
    const laterDistinct=await authority.open(await createEmptyProject('同名项目'));await setCreated(laterDistinct,'2020-01-01T00:00:05.555Z');
    await page.reload();await page.getByRole('heading',{name:'最近项目'}).waitFor();
    assert.equal(await groupA.locator('.project-row__heading').innerText(),summaryA);assert.equal(await groupB.locator('.project-row__heading').innerText(),summaryB);assert.equal(await groupC.locator('.project-row__heading').innerText(),summaryC);
    const laterGroup=groups.filter({has:page.locator(`a.project-row__open[href*="${later.sessionId}"]`)}),distinctGroup=groups.filter({has:page.locator(`a.project-row__open[href*="${laterDistinct.sessionId}"]`)});
    assert.ok((await laterGroup.locator('.project-row__heading').innerText()).includes(`${localSecond}.555`));
    assert.doesNotMatch(await distinctGroup.locator('.project-row__heading').innerText(),/\.555/);
    await groupA.locator('.history-branches > summary.project-row__summary').click();await groupB.locator('.history-branches > summary.project-row__summary').click();
    assert.match(await sessionText(first),/\.111/);assert.match(await sessionText(second),/\.222/);assert.match(await sessionText(legacy),new RegExp(legacy.sessionId.slice(-8)));
    await laterGroup.locator('.history-branches > summary.project-row__summary').click();await distinctGroup.locator('.history-branches > summary.project-row__summary').click();
    assert.match(await sessionText(later),/\.555/);assert.doesNotMatch(await sessionText(laterDistinct),/\.555/);
    const sameProjectLater=await authority.open(aBytes);await setCreated(sameProjectLater,'2020-01-01T00:00:06.777Z');
    await page.reload();await page.getByRole('heading',{name:'最近项目'}).waitFor();
    assert.ok((await groupA.locator('.project-row__heading').innerText()).includes(`${localSecond}.111`));
    await groupA.locator('.history-branches > summary.project-row__summary').click();
    await page.getByRole('link',{name:/^预览快照 初稿快照/}).click();await page.locator('.workbench').waitFor();
    await page.getByRole('heading',{name:'快照预览（只读）'}).waitFor();assert.match(await page.locator('.checkpoint-restoration').innerText(),/初稿快照/);
    assert.equal(new URL(page.url()).searchParams.get('project-session'),first.sessionId);
    for(const session of [first,second,other,legacy,legacy2,orphan,equalProject,fork,later,laterDistinct,sameProjectLater,uniqueFirst,uniqueSecond]){
      await page.goto(address);const group=page.locator('.project-row').filter({has:page.locator(`a.project-row__open[href*="${session.sessionId}"]`)});
      const direct=group.locator(`a.project-row__open[href="?project-session=${encodeURIComponent(session.sessionId)}"]`);
      await direct.waitFor();assert.equal(await direct.count(),1);await direct.click();await page.locator('.workbench').waitFor();
      assert.equal(new URL(page.url()).searchParams.get('project-session'),session.sessionId);
      const snapshot=await page.evaluate(async id=>{const token=document.querySelector('meta[name="mailuo-service-token"]').content,client=sessionStorage.getItem(`mailuo.service-client.v1:${id}`);
        const response=await fetch(`/api/sessions/${id}/snapshot`,{headers:{Authorization:`Bearer ${token}`,'X-Mailuo-Client':client}});return response.json();},session.sessionId);
      assert.equal(snapshot.projectId,session.projectId);assert.equal(snapshot.revision,session.revision);
    }
    assert.deepEqual(errors,[]);console.log('PASS subsecond collisions, stable dates after later additions, equal/unknown times, snapshot lineage and all session links');
  }finally{if(browser)await browser.close();server.kill();}
}
main().catch(error=>{console.error(error);process.exitCode=1});
