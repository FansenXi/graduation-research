'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{createHash}=require('node:crypto');
const {chromium}=require('playwright-core');
const out=process.env.MAILUO_BROWSER_EVIDENCE, baseline=process.env.BASELINE==='1';
if(!out)throw Error('MAILUO_BROWSER_EVIDENCE required');
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
(async()=>{
 fs.mkdirSync(out,{recursive:true});const root=fs.mkdtempSync(path.join(out,baseline?'baseline-data-':'fixed-data-'));
 const codec=await import('../../dist/project-files/src/index.js');
 const raw=fs.readFileSync('tests/fixtures/authored-view-two-layers.json');
 const bytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(raw,{name:'续写恢复验证',sourceName:'原稿.json'}));
 const hash=b=>createHash('sha256').update(b).digest('hex'),sourceHash=hash(bytes),file=path.join(root,'原稿.mlproj');fs.writeFileSync(file,bytes);
 const server=spawn(process.execPath,['tools/run-project-server.mjs'],{env:{...process.env,MAILUO_SERVICE_ROOT:path.join(root,'sessions'),MAILUO_SERVICE_PORT:'0'},stdio:['ignore','pipe','pipe']});let browser;
 try{
 const address=await new Promise((resolve,reject)=>{let text='';server.stdout.on('data',c=>{text+=c;if(text.includes('\n'))resolve(JSON.parse(text.split('\n')[0]).address)});server.stderr.on('data',c=>process.stderr.write(c));server.on('exit',c=>reject(Error(`server exit ${c}`)));});
 browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const p=await context.newPage();p.setDefaultTimeout(20000);
 const open=async()=>{const f=p.waitForEvent('filechooser');await button(p,'打开项目').click();await(await f).setFiles(file);await p.locator('.workbench').waitFor();await p.locator('.spatial-canvas-host canvas').first().waitFor();};
 const home=async()=>{await button(p,'返回工作区首页').click();const heading=p.getByRole('heading',{name:'打开项目'}),dialog=p.getByRole('dialog',{name:'未保存的修改'});await heading.or(dialog).first().waitFor();if(await dialog.isVisible())await button(dialog,'返回首页').click();await heading.waitFor();};
 await p.goto(address);await open();const editedId=new URL(p.url()).searchParams.get('project-session');
 await p.waitForFunction(()=>window.__spatialDebug?.ready===true);await p.getByLabel('搜索知识对象').fill('甲');await p.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/甲/}).first().click();await button(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();await p.locator('#field-name').fill('保留的续写');await p.locator('#field-name').blur();
 await p.waitForFunction(async id=>{const token=document.querySelector('meta[name="mailuo-service-token"]').content,client=sessionStorage.getItem(`mailuo.service-client.v1:${id}`);const r=await fetch(`/api/sessions/${id}/snapshot`,{headers:{Authorization:`Bearer ${token}`,'X-Mailuo-Client':client}});const s=await r.json();return s.workspace?.records?.some(x=>x.fields?.name==='保留的续写');},editedId);
 await button(p,'关闭编辑面板').click();await home();await open();const originalId=new URL(p.url()).searchParams.get('project-session');assert.notEqual(originalId,editedId);await home();await p.locator('.project-row').waitFor();
 await p.screenshot({path:path.join(out,baseline?'before-home.png':'after-home.png')});
 if(baseline){assert.equal(await p.locator(`.project-row__open[href*="${originalId}"]`).count(),1);assert.equal(await p.locator(`a[href*="${editedId}"]`).count(),0);console.log('REPRO baseline default opens original, continuation hidden',JSON.stringify({editedId,originalId,sourceHash}));}
 else{
   const edited=p.locator(`.project-row a[href*="${editedId}"]`).first(),original=p.locator(`.project-row a[href*="${originalId}"]`).first();await edited.waitFor();await original.waitFor();assert.match(await p.locator('.project-row').innerText(),/本机上次编辑/);assert.match(await p.locator('.project-row').innerText(),/文件打开时的内容/);
   await edited.click();await p.locator('.workbench').waitFor();assert.equal(new URL(p.url()).searchParams.get('project-session'),editedId);await p.getByLabel('搜索知识对象').fill('保留的续写');await p.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/保留的续写/}).first().waitFor();await p.screenshot({path:path.join(out,'after-continuation.png')});
   await home();await p.locator(`.project-row a[href*="${originalId}"]`).first().click();await p.locator('.workbench').waitFor();await p.getByLabel('搜索知识对象').fill('甲');await p.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/甲/}).first().waitFor();assert.equal(hash(fs.readFileSync(file)),sourceHash);await p.screenshot({path:path.join(out,'after-original.png')});
   await home();
   for(let i=0;i<5;i++){await open();await home();}
   const row=p.locator('.project-row');await p.getByText('滚动查看全部会话').waitFor();assert.equal(await row.locator('.project-current-session').count(),6);assert.equal(await row.locator('.project-priority-session a').getAttribute('href'),`?project-session=${editedId}`);
   await row.locator('.history-branches summary').first().click();await row.locator(`.session-node-content a[href*="${editedId}"]`).waitFor();await row.locator(`.session-node-content a[href*="${originalId}"]`).waitFor();await p.screenshot({path:path.join(out,'after-many-sessions.png')});
   // A rename has no undo revision. It must still promote this particular
   // session on the home page that was left open in the other tab.
   const originalLink=row.locator(`a.project-row__open[href*="${originalId}"]`);
   const next=context.waitForEvent('page');
   await originalLink.click({modifiers:['ControlOrMeta']});
   const peer=await next;
   await peer.getByRole('button',{name:/^修改项目名称/}).click();
   const name=peer.getByRole('textbox',{name:'项目名称'});
   await name.fill('续稿另名');await name.press('Enter');
   await peer.getByRole('button',{name:'修改项目名称：续稿另名'}).waitFor();
   await p.bringToFront();
   await row.locator('.project-row__name').filter({hasText:'续稿另名'}).waitFor();
   const priority=row.locator('.project-priority-session');
   assert.equal(await priority.getByRole('link').getAttribute('href'),`?project-session=${originalId}`);
   assert.match(await priority.innerText(),/本机上次编辑.*修订 0/);
   assert.ok(await row.locator('.history-branches[open] .session-node').first().isVisible());
   await peer.close();
   await open();await home();await row.getByRole('link',{name:'打开项目续稿另名'}).waitFor();
   assert.equal(await priority.getByRole('link').getAttribute('href'),`?project-session=${originalId}`);
   await p.screenshot({path:path.join(out,'after-rename.png')});
   assert.equal(hash(fs.readFileSync(file)),sourceHash);console.log('PASS direct continuation and original sessions; source unchanged',JSON.stringify({editedId,originalId,sourceHash}));
 }
 await context.close();
 }finally{if(browser)await browser.close();server.kill();}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
