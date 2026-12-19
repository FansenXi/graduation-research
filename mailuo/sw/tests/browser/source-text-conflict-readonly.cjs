'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5181/',dir=process.env.MAILUO_BROWSER_EVIDENCE;if(!dir)throw Error('MAILUO_BROWSER_EVIDENCE is required');fs.mkdirSync(dir,{recursive:true});
const btn=(page,name)=>page.getByRole('button',{name,exact:true});
(async()=>{
 const codec=await import('../../dist/project-files/src/index.js'),browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE||'/usr/bin/chromium',args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
 const p=await context.newPage();p.setDefaultTimeout(25000);
 try{
  await p.goto(base);await btn(p,'新建项目').click();await btn(p,'资料').click();await btn(p,'管理来源').click();await p.getByLabel('来源标题',{exact:true}).fill('待冲突草稿');await p.getByLabel('正文',{exact:true}).fill('保留的原文。');
  const other=await context.newPage();other.setDefaultTimeout(25000);await other.goto(p.url());await btn(other,'资料').click();await btn(other,'管理来源').click();await other.getByLabel('来源标题',{exact:true}).fill('并发来源');await other.getByLabel('正文',{exact:true}).fill('并发原文。');await btn(other,'创建来源').click();await other.locator('.source-entry').filter({hasText:'并发来源'}).waitFor();
  await p.waitForTimeout(1200);await btn(p,'创建来源').click();await p.waitForTimeout(1200);
  const title=await p.getByLabel('来源标题',{exact:true}).inputValue(),text=await p.getByLabel('正文',{exact:true}).inputValue();
  const conflict=await p.locator('body').innerText();assert.match(conflict,/项目版本已变化/);fs.writeFileSync(path.join(dir,'conflict.txt'),conflict);await p.screenshot({path:path.join(dir,'conflict.png')});
  assert.equal(title,'待冲突草稿');assert.equal(text,'保留的原文。');assert.equal(await p.locator('.source-entry').filter({hasText:'待冲突草稿'}).count(),0);await other.close();
  // A project carrying an unverified named snapshot opens read-only.
  const raw=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  const project=await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(raw)),{name:'只读资料项目',sourceName:'fixture.json'}),document=await codec.decodeProject(project);
  const snapshot=fs.readFileSync(path.join(__dirname,'../runtime/fixtures/named-snapshot-gui.json'));
  document.manifest.resources.push({kind:'snapshot',path:'snapshots/named.json',size:snapshot.length,sha256:crypto.createHash('sha256').update(snapshot).digest('hex')});document.resources.set('snapshots/named.json',new Uint8Array(snapshot));
  const bytes=Buffer.from(await codec.encodeProject(document,{verifySnapshot:async value=>assert.deepEqual(Buffer.from(value),snapshot)}));fs.writeFileSync(path.join(dir,'readonly.mlproj'),bytes);
  const ro=await context.newPage();ro.setDefaultTimeout(25000);await ro.goto(base);const chooser=ro.waitForEvent('filechooser');await btn(ro,'打开项目').click();await(await chooser).setFiles(path.join(dir,'readonly.mlproj'));try{await ro.getByText(/只读项目：来源或命名快照尚未验证/).waitFor();}catch(error){fs.writeFileSync(path.join(dir,'readonly-failure.txt'),await ro.locator('body').innerText());await ro.screenshot({path:path.join(dir,'readonly-failure.png')});throw error;}assert.equal(await btn(ro,'资料').isDisabled(),true);await ro.screenshot({path:path.join(dir,'readonly.png')});await ro.close();
  console.log('PASS concurrent revision preserves source draft and read-only disables source mode');
 }catch(error){fs.writeFileSync(path.join(dir,'failure.txt'),await p.locator('body').innerText());await p.screenshot({path:path.join(dir,'failure.png')});throw error;}finally{await context.close();await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
