'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {chromium}=require('C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core');
const root=path.resolve(__dirname,'../mailuo/sw');
const hash=x=>createHash('sha256').update(x).digest('hex');
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
async function main(){
 const codec=await import(require('node:url').pathToFileURL(path.join(root,'dist/project-files/src/index.js')).href);
 const fixture=JSON.parse(fs.readFileSync(path.join(root,'tests/fixtures/authored-view-two-layers.json')));
 fixture.unknownRoot={note:'独立保存验收'};
 const input=Buffer.from(JSON.stringify(fixture));
 const project=await codec.decodeProject(await codec.convertWorkspaceToCurrentProject(input,{name:'独立保存项目',sourceName:'独立输入.json'}));
 const attachment=Buffer.from([13,0,199,255,4,10]);
 project.manifest.resources.push({kind:'attachment',path:'attachments/qa.bin',size:attachment.length,sha256:hash(attachment),extra:{test:'independent'}});
 project.resources.set('attachments/qa.bin',new Uint8Array(attachment));
 const unknown=Buffer.from([0,33,244,20]); project.manifest.resources.push({kind:'vendor-data',path:'vendor/data.bin',size:unknown.length,sha256:hash(unknown),extra:{retain:true}});project.resources.set('vendor/data.bin',new Uint8Array(unknown));
 const original=Buffer.from(await codec.encodeProject(project));fs.writeFileSync(path.join(__dirname,'independent-original.mlproj'),original,{flag:'wx'});
 console.log('original',hash(original),'input',hash(input));
 const browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const context=await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true});
 await context.addInitScript(()=>{Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>[await (await navigator.storage.getDirectory()).getFileHandle('qa-save.mlproj')]});});
 const p=await context.newPage();p.setDefaultTimeout(12000);
 async function bytes(){return Buffer.from(await p.evaluate(async()=>Array.from(new Uint8Array(await(await(await navigator.storage.getDirectory()).getFileHandle('qa-save.mlproj')).getFile().then(f=>f.arrayBuffer())))));}
 async function rename(from,to){await p.getByLabel('搜索知识对象').fill(from);await button(p,from).click();await button(p,'记录').click();await button(p,'载入当前节点').click();await p.locator('#field-name').fill(to);await button(p,'更新当前记录').click();await p.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();await button(p,'关闭编辑面板').click();}
 async function download(name){const event=p.waitForEvent('download');await button(p,name).click();return fs.readFileSync(await(await event).path());}
 function check(b,name){return codec.decodeProject(b).then(d=>{assert.equal(d.workspace.records.find(r=>r.id==='person:a').fields.name,name);assert.deepEqual(d.workspace.relations,project.workspace.relations);assert.deepEqual(d.workspace.sources,project.workspace.sources);for(const r of project.manifest.resources.filter(r=>r.kind!=='workspace')){assert.deepEqual(d.manifest.resources.find(x=>x.path===r.path),r);assert.deepEqual(Buffer.from(d.resources.get(r.path)),Buffer.from(project.resources.get(r.path)));}});}
 try{
  await p.goto('http://127.0.0.1:5196/?renderer=2d');await p.getByRole('heading',{name:'空工作区'}).waitFor();
  await p.evaluate(async data=>{const h=await(await navigator.storage.getDirectory()).getFileHandle('qa-save.mlproj',{create:true});const w=await h.createWritable();await w.write(Uint8Array.from(data));await w.close();},Array.from(original));
  await button(p,'项目文件').click();await button(p,'打开项目').click();const dialog=p.getByRole('dialog',{name:'未保存的修改'});if(await dialog.isVisible())await button(dialog,'切换并打开').click();await p.getByText('独立保存项目',{exact:true}).waitFor();
  await button(p,'项目文件').click();await rename('甲','独立第一次');await button(p,'项目文件').click();await button(p,'保存项目').click();await p.getByRole('status').filter({hasText:'已保存项目'}).waitFor();const first=await bytes();await check(first,'独立第一次');assert.deepEqual(await download('下载最近保留的备份'),original);console.log('PASS first save and original backup',hash(first));
  await button(p,'项目文件').click();await rename('独立第一次','独立第二次');await button(p,'项目文件').click();await button(p,'保存项目').click();await p.getByRole('status').filter({hasText:'已保存项目'}).waitFor();const second=await bytes();await check(second,'独立第二次');assert.deepEqual(await download('下载最近保留的备份'),first);fs.writeFileSync(path.join(__dirname,'independent-saved-second.mlproj'),second);console.log('PASS second save and first-save backup',hash(second));
  await button(p,'项目文件').click();await rename('独立第二次','独立冲突草稿');await button(p,'项目文件').click();
  await p.evaluate(async data=>{const h=await(await navigator.storage.getDirectory()).getFileHandle('qa-save.mlproj');const w=await h.createWritable();await w.write(Uint8Array.from(data));await w.close();},Array.from(first));
  await button(p,'保存项目').click();await p.getByRole('alert').filter({hasText:'源文件已被其他程序修改'}).waitFor();assert.deepEqual(await bytes(),first);await p.screenshot({path:path.join(__dirname,'independent-conflict.png')});console.log('PASS external conflict, modified file preserved');
  const recoverBefore=await download('下载项目副本');await check(recoverBefore,'独立冲突草稿');console.log('PASS conflict draft downloadable');
  await p.reload();await button(p,'项目文件').click();await button(p,'使用原项目恢复副本').waitFor();
  for(const [label,selected] of [['C',second],['A',original],['B',first]]){
   const chooser=p.waitForEvent('filechooser');await button(p,'使用原项目恢复副本').click();const download=p.waitForEvent('download');
   await(await chooser).setFiles({name:label+'.mlproj',mimeType:'application/zip',buffer:selected});
   const recovered=fs.readFileSync(await(await download).path());await check(recovered,'独立冲突草稿');
   fs.writeFileSync(path.join(__dirname,'recovered-'+label+'.mlproj'),recovered,{flag:'wx'});
   assert.deepEqual(await bytes(),first); console.log('PASS recovered D using',label,'input',hash(selected),'output',hash(recovered),'OPFS remains',hash(await bytes()));
  }
  assert.equal(hash(fs.readFileSync(path.join(__dirname,'independent-original.mlproj'))),hash(original));
 }catch(e){await p.screenshot({path:path.join(__dirname,'independent-save-failure.png')});throw e;}finally{await context.close();await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
