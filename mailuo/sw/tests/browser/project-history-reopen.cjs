'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
async function capture(page){
  return page.evaluate(async()=>{
    const key='workspace:'+new URL(location.href).searchParams.get('workspace');
    const history=await import('/src/workspace-history-cache.ts'),workspace=await import('/src/workspace.ts');
    const pair=await history.readWorkspaceHistoryCache(key);
    return {raw:await workspace.materializeWorkspace(workspace.workspaceFromLocalSession(pair.workspace)),marker:pair.workspace.localProjectCache};
  });
}
async function rename(page,from,to){
  await page.getByRole('textbox',{name:'搜索知识对象'}).fill(from);await button(page,from).click();
  await button(page,'记录').click();await button(page,'载入当前节点').click();
  await page.locator('#field-name').fill(to);await button(page,'更新当前记录').click();
  await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
  await button(page,'关闭编辑面板').click();
}
async function screenshot(page,name){if(evidence){fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,name)});}}
async function main(){
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.formatVersion='0.5.3';fixture.exchange={format:'mailuo-exchange',version:1};
  const bytes=Buffer.from(JSON.stringify(fixture));
  if(evidence)fs.mkdirSync(evidence,{recursive:true});
  const inputDir=fs.mkdtempSync(path.join(evidence||os.tmpdir(),'project-history-source-'));
  const input=path.join(inputDir,'原始工作区.json');fs.writeFileSync(input,bytes,{flag:'wx'});
  const digest=value=>createHash('sha256').update(value).digest('hex'),originalHash=digest(bytes);
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  const page=await context.newPage();page.setDefaultTimeout(15000);
  try{
    await page.goto(base);const chooser=page.waitForEvent('filechooser');await button(page,'导入工作区').click();
    await (await chooser).setFiles(input);
    await button(page.getByRole('dialog',{name:'导入工作区副本'}),'导入副本').click();
    await page.waitForURL(url=>url.searchParams.has('workspace'));
    await page.getByRole('group',{name:'当前视图图层'}).waitFor();
    const before=await capture(page);
    assert.equal(before.raw.formatVersion,'0.5.3');
    assert.equal(before.raw.records.length,2);assert.equal(before.raw.relations.length,1);assert.equal(before.raw.sources.length,1);
    assert.deepEqual(before.marker,{format:'mailuo-project-cache',version:1,readOnly:false});
    await rename(page,'甲','甲修订');
    const edited=await capture(page);
    assert.equal(edited.raw.records.find(r=>r.id==='person:a').fields.name,'甲修订');
    assert.deepEqual(edited.raw.records.find(r=>r.id==='person:b'),before.raw.records.find(r=>r.id==='person:b'));
    for(const key of ['relations','sources','views'])assert.deepEqual(edited.raw[key],before.raw[key]);
    assert.deepEqual(edited.marker,before.marker);assert.equal(digest(fs.readFileSync(input)),originalHash);
    await screenshot(page,'first-tab-edited.png');
    const second=await context.newPage();second.setDefaultTimeout(12000);await second.goto(page.url());
    try{await second.getByRole('group',{name:'当前视图图层'}).waitFor();}
    catch(error){await screenshot(second,'second-tab-failed.png');console.error('second tab status:',await second.locator('[role="status"]').allTextContents());throw error;}
    await second.getByRole('textbox',{name:'搜索知识对象'}).fill('甲修订');await button(second,'甲修订').waitFor();
    const reopened=await capture(second);assert.deepEqual(reopened,edited);
    await rename(second,'乙','乙修订');
    const continued=await capture(second);
    assert.equal(continued.raw.records.find(r=>r.id==='person:a').fields.name,'甲修订');
    assert.equal(continued.raw.records.find(r=>r.id==='person:b').fields.name,'乙修订');
    for(const key of ['relations','sources','views'])assert.deepEqual(continued.raw[key],before.raw[key]);
    assert.deepEqual(continued.marker,before.marker);assert.equal(digest(fs.readFileSync(input)),originalHash);
    await screenshot(second,'second-tab-edited.png');
    console.log(`PASS imported V3 edit, cache reopen, continued edit and original bytes; sha256=${originalHash}`);
  }finally{await context.close();await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
