'use strict';
// Exercises home-page concurrency against a controlled catalog over real tabs.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {chromium}=require('playwright-core');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const wait=async test=>{for(let i=0;i<200;i++){if(await test())return;await sleep(50);}throw Error('condition timed out');};
(async()=>{
 const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'home-refresh-'));
 const server=spawn(process.execPath,['tools/run-project-server.mjs'],{env:{...process.env,MAILUO_SERVICE_ROOT:path.join(root,'sessions'),MAILUO_SERVICE_PORT:'0'},stdio:['ignore','pipe','pipe']});let browser;
 try{
 const address=await new Promise((resolve,reject)=>{let text='';server.stdout.on('data',c=>{text+=c;if(text.includes('\n'))resolve(JSON.parse(text.split('\n')[0]).address)});server.stderr.on('data',c=>process.stderr.write(c));server.on('exit',c=>reject(Error(`server exit ${c}`)));});
 browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'}),peer=await context.newPage();await peer.goto(address);
 const ids=['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],project='home-refresh-project';
 const key='mailuo.last-edited-session.v1:'+project;
 const make=(a,b)=>ids.map((sessionId,i)=>({sessionId,projectId:project,name:'并发目录',revision:i?b:a,createdAt:i?'2024-01-02T00:00:00.000Z':'2024-01-01T00:00:00.000Z',source:{kind:'file'},checkpoints:[]}));
 await peer.evaluate(([k,id])=>localStorage.setItem(k,id),[key,ids[0]]);
 const page=await context.newPage();page.setDefaultTimeout(12000);let listing=make(1,1),gets=0,hold=false,post;
 const held=[];
 await page.route('**/api/sessions',async route=>{
   if(route.request().method()==='POST'){post=route;return;}
   gets++;const body=JSON.stringify(listing);if(hold){held.push({route,body});return;}
   await route.fulfill({status:200,contentType:'application/json',body});
 });
 const signal=async(id,broadcast=false)=>peer.evaluate(([k,value,send])=>{if(value)localStorage.setItem(k,value);if(send){const c=new BroadcastChannel('mailuo.recent-edit.v1');c.postMessage(null);c.close();}},[key,id,broadcast]);
 await page.goto(address);const row=page.locator('.project-row');await row.waitFor();await row.locator('.history-branches > summary').click();
 await row.locator('.history-branches[open] .session-node').first().waitFor();
 await sleep(2300);const before=gets;listing=make(2,1);
 for(let i=0;i<5;i++)await signal(null,true);
 await wait(async()=>await row.locator('.project-priority-session').innerText().then(t=>t.includes('修订 2')));
 await sleep(700);assert.equal(gets-before,1,'a burst of notifications caused multiple catalog reads');
 listing=make(2,2);const pointerBefore=gets,pointerTime=Date.now();await signal(ids[1]);await wait(()=>gets>pointerBefore);assert.ok(Date.now()-pointerTime<1000,'pointer change did not refresh promptly');
 await wait(async()=>await row.locator('.project-priority-session a').getAttribute('href').then(href=>href===`?project-session=${ids[1]}`));
 assert.equal(await row.locator('.history-branches').getAttribute('open'),'');
 // A newer invalidation must prevent a slow older response from replacing it.
 hold=true;listing=make(3,2);await signal(ids[0]);await wait(()=>held.length===1);
 listing=make(3,4);await signal(ids[1]);await wait(()=>held.length===2);
 await held[1].route.fulfill({status:200,contentType:'application/json',body:held[1].body});
 await wait(async()=>await row.locator('.project-priority-session').innerText().then(t=>t.includes('修订 4')));
 await held[0].route.fulfill({status:200,contentType:'application/json',body:held[0].body});await sleep(300);
 assert.match(await row.locator('.project-priority-session').innerText(),/修订 4/);assert.equal(await row.locator('.history-branches').getAttribute('open'),'');
 hold=false;
 // An in-flight home action keeps its busy state and postpones catalog work.
 await page.getByRole('button',{name:'新建项目',exact:true}).click();await wait(()=>!!post);const prior=gets;listing=make(5,4);await signal(ids[0]);await sleep(2400);
 assert.equal(gets,prior);assert.equal(await page.getByRole('button',{name:'新建项目',exact:true}).isDisabled(),true);assert.equal(await row.locator('.history-branches').getAttribute('open'),'');
 await post.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'模拟失败'})});await page.getByRole('alert').waitFor();
 await wait(async()=>await row.locator('.project-priority-session').innerText().then(t=>t.includes('修订 5')));
 assert.equal(await row.locator('.history-branches').getAttribute('open'),'');
 // Visibility/focus refreshes even when the peer cannot notify the home page.
 listing=make(6,4);const last=gets,focusTime=Date.now();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await wait(async()=>gets>last);assert.ok(Date.now()-focusTime<1000,'focus did not refresh promptly');await wait(async()=>await row.locator('.project-priority-session').innerText().then(t=>t.includes('修订 6')));
 console.log('PASS cross-tab burst, stale response, busy action, expanded history and focus refresh');
 await context.close();
 }finally{if(browser)await browser.close();server.kill();}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
