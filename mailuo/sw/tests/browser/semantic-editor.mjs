// Run after npm run build:project. Set MAILUO_EDGE to a Chromium executable if Edge is unavailable.
// Pass --compact to test 1024x768 instead of 1440x900.
// MAILUO_BROWSER_EVIDENCE optionally saves screenshots and a demo project outside the disposable server session.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright-core';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {decodeProject} from '../../dist/project-files/src/index.js';

const button=(locator,name)=>locator.getByRole('button',{name,exact:true});
async function seed() {
  const workspace=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  const [correspondence]=workspace.schema.relationTypes;
  workspace.records[0].fields.name='叶宁';
  workspace.records[1].fields.name='陈冬';
  workspace.sources[0].title='来往书信汇编';
  workspace.relations[0].fields.alias='互寄讲义';
  correspondence.fields[0].label='简述';
  correspondence.fields[1].label='来源';
  correspondence.roles={
    sender:{min:1,max:1,label:'发信人'},recipient:{min:1,max:1,label:'收信人'}
  };
  workspace.schema.relationTypes.push({
    id:'fixture.teaching',version:1,label:'师生',
    roles:{teacher:{min:1,max:1,label:'老师'},pupil:{min:1,max:1,label:'学生'}},
    fields:[{id:'alias',label:'简述',dataType:'string'},{id:'source_id',label:'来源',dataType:'source-reference'}]
  });
  delete workspace.relations[0].roles.author;
  workspace.views=workspace.views.slice(0,1);
  const layer=workspace.views[0].authoredDisplay;
  for (const display of layer.relationDisplays) display.branches=display.branches.filter(branch=>branch.role!=='author');
  return Buffer.from(JSON.stringify(workspace));
}

async function importFixture(page) {
  await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'多语义示例.json',mimeType:'application/json',buffer:await seed()});
  const confirm=page.getByRole('dialog',{name:'导入工作区副本'});
  await button(confirm,'导入副本').click();
  await button(page,'下载副本').waitFor();
}

async function inspect(page) {
  await page.getByRole('tab',{name:'搜索'}).click();
  await button(page,'查找可见关系').click();
  const list=page.getByRole('list',{name:'可见关系与分支'});
  await list.getByRole('button').first().click();
  const panel=page.getByRole('region',{name:'关系详情'});
  await panel.waitFor();
  await button(page,'关闭可见关系查找').click();
  return panel;
}

async function reopen(page,url,bytes){
  await page.goto(url);
  await page.locator('input[type=file][accept*=".mlproj"]').setInputFiles({name:'示例.mlproj',mimeType:'application/zip',buffer:bytes});
  await button(page,'下载副本').waitFor();
}

async function download(page) {
  const downloading=page.waitForEvent('download');
  await button(page,'下载副本').click();
  const bytes=await readFile(await (await downloading).path());
  if(await button(page,'关闭项目文件').isVisible())await button(page,'关闭项目文件').click();
  return bytes;
}

async function snapshot(page,alias){
  const bytes=await download(page);
  const {workspace}=await decodeProject(bytes);
  const [relation]=workspace.relations;
  assert.equal(workspace.relations.length,1);
  assert.equal(relation.id,'relation:letter');
  const items=relation.mailuoSemantics.items;
  assert.equal(items.length,alias?2:1);
  const letter=items.find(item=>item.relationTypeId==='fixture.correspondence');
  assert.equal(letter.fields.alias,'互寄讲义');
  assert.equal(letter.fields.source_id,'source:letter');
  if(alias){
    const teaching=items.find(item=>item.relationTypeId==='fixture.teaching');
    assert.equal(teaching.fields.alias,alias);
    assert.equal(teaching.fields.source_id,'source:letter');
    assert.deepEqual(teaching.roles,{teacher:['person:b'],pupil:['person:a']});
  }
  const displays=workspace.views[0].authoredDisplay.relationDisplays;
  assert.equal(displays.length,2);
  for(const display of displays){
    assert.equal(display.relationId,relation.id);
    assert.equal(display.branches.length,items.length*2);
    for(const item of items){
      const branches=display.branches.filter(branch=>branch.semanticId===item.id);
      assert.equal(branches.length,2);
      for(const branch of branches)assert.deepEqual(item.roles[branch.role],[branch.participantId]);
    }
  }
  return bytes;
}
async function capture(page,name) {
  const dir=process.env.MAILUO_BROWSER_EVIDENCE;
  if(!dir)return;
  await mkdir(dir,{recursive:true});
  await page.screenshot({path:join(dir,name+'.png')});
}
async function teachingDetails(panel) {
  const details=panel.locator('details').filter({has:panel.page().locator('summary',{hasText:'师生'})});
  const summary=details.locator('summary');
  await summary.waitFor();
  if(await details.getAttribute('open')===null)await summary.click();
  return details;
}
async function connectPair(page) {
  await button(page,'关闭关系详情').click();
  await button(page,'连线').click();
  await page.getByRole('tab',{name:'搜索'}).click();
  for(const name of ['叶宁','陈冬']) {
    await page.getByLabel('搜索知识对象').fill(name);
    const result=page.getByRole('region',{name:'搜索结果'});
    await result.getByRole('button',{name:new RegExp(name+' · 通信')}).click();
  }
  const choice=page.getByRole('dialog',{name:'选择关系'});
  await choice.getByRole('radio').check();
  assert.equal(await button(choice,'引用已有关系').isDisabled(),true);
  assert.equal(await button(choice,'新建独立关系').count(),0);
  await capture(page,'03-link');
  await button(choice,'添加语义').click();
}
async function fillTeaching(add,alias) {
  await add.getByLabel('语义类型').selectOption('fixture.teaching');
  const reversed=add.getByLabel('角色分配').locator('option').filter({hasText:/老师 · 陈冬/});
  await add.getByLabel('角色分配').selectOption(await reversed.getAttribute('value'));
  await add.getByLabel('简述').fill(alias);
  await add.getByLabel('来源',{exact:true}).selectOption('source:letter');
}
async function save(dialog) {
  await button(dialog,'保存语义').click();
  await dialog.waitFor({state:'hidden'});
}
const site=fileURLToPath(new URL('../../apps/web-react/dist/',import.meta.url));
const root=await mkdtemp(join(tmpdir(),'mailuo-browser-semantics-'));
const server=await createProjectServer({root,site,token:randomUUID()});
let browser,page;
try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const errors=[];
  const viewport=process.argv.includes('--compact')?{width:1024,height:768}:{width:1440,height:900};
  page=await browser.newPage({viewport,locale:'zh-CN',reducedMotion:'reduce'});
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(12000);

  const url='http://127.0.0.1:'+server.address().port;
  await page.goto(url);
  await importFixture(page);
  const panel=await inspect(page);
  await button(panel,'改名').click();
  const legacyRename=page.getByRole('dialog',{name:'编辑语义'});
  assert.equal(await legacyRename.getByLabel('语义名称').inputValue(),'通信');
  await button(legacyRename,'取消').click();await legacyRename.waitFor({state:'hidden'});
  await button(panel,'添加语义').click();
  const add=page.getByRole('dialog',{name:'添加语义'});
  await fillTeaching(add,'初次授课');
  await button(add,'取消').click();
  await button(add,'继续编辑').click();
  assert.equal(await add.getByLabel('简述').inputValue(),'初次授课');
  await capture(page,'01-add');
  await save(add);
  const teaching=await teachingDetails(panel);
  await teaching.locator('summary',{hasText:'初次授课'}).waitFor();
  const badge=page.locator('button[data-semantic-count="2"]:visible').first();
  await badge.hover();
  const tooltip=page.getByRole('tooltip').filter({hasText:'通信'}).filter({hasText:'师生'});
  await tooltip.waitFor();
  await capture(page,'02-summary');
  await snapshot(page,'初次授课');

  await button(teaching,'编辑语义').click();
  const edit=page.getByRole('dialog',{name:'编辑语义'});
  await edit.getByLabel('简述').fill('再次授课');
  await save(edit);
  await snapshot(page,'再次授课');
  await button(page,'撤销').click();
  await page.locator('.toast',{hasText:'已撤销'}).waitFor();
  await snapshot(page,'初次授课');
  await button(page,'重做').click();
  await page.locator('.toast',{hasText:'已重做'}).waitFor();
  const bytes=await snapshot(page,'再次授课');

  await reopen(page,url,bytes);
  await badge.click();
  const reopened=await teachingDetails(panel);
  await reopened.locator('summary',{hasText:'再次授课'}).waitFor();
  await button(reopened,'移除语义').click();
  await button(page,'确认移除').click();
  await reopened.waitFor({state:'hidden'});
  await snapshot(page);
  await button(page,'撤销').click();
  await page.locator('.toast',{hasText:'已撤销'}).waitFor();
  await snapshot(page,'再次授课');
  await button(page,'重做').click();
  await page.locator('.toast',{hasText:'已重做'}).waitFor();
  await snapshot(page);
  await connectPair(page);
  await fillTeaching(add,'讲授天文学');
  await save(add);
  await badge.waitFor();
  await snapshot(page,'讲授天文学');
  await button(panel,'添加语义').click();
  await add.getByLabel('语义类型').selectOption({label:'＋ 新建关系类型'});
  await button(add,'保存语义').click();
  await add.getByRole('alert').filter({hasText:'类型名称'}).waitFor();
  await add.getByLabel('类型名称').fill('共同研究');
  await add.getByText('自定义角色名称',{exact:true}).click();
  await add.getByLabel('起点角色').fill('提议人');
  await add.getByLabel('终点角色').fill('协作者');
  await add.getByLabel('说明').fill('共同整理笔记');
  await add.getByLabel('来源',{exact:true}).selectOption('source:letter');
  await capture(page,'04-new-type');
  await save(add);
  await panel.locator('summary',{hasText:'共同研究'}).waitFor();
  await page.locator('button[data-semantic-count="3"]:visible').first().waitFor();
  const demo=await download(page);
  const {workspace:extended}=await decodeProject(demo);
  const created=extended.schema.relationTypes.find(type=>type.label==='共同研究');
  assert.ok(created);
  assert.equal(extended.relations.length,1);
  const added=extended.relations[0].mailuoSemantics.items;
  assert.equal(added.length,3);
  const quick=added.find(item=>item.relationTypeId===created.id);
  assert.deepEqual(quick.roles,{source:['person:a'],target:['person:b']});
  assert.equal(quick.fields.description,'共同整理笔记');
  assert.equal(quick.fields.source_id,'source:letter');
  assert.equal(created.roles.source.label,'提议人');
  assert.equal(created.roles.target.label,'协作者');
  for(const display of extended.views[0].authoredDisplay.relationDisplays){
    assert.equal(display.branches.filter(branch=>branch.semanticId===quick.id).length,2);
  }
  await button(page,'撤销').click();
  await page.locator('.toast',{hasText:'已撤销'}).waitFor();
  await badge.waitFor();
  const restored=await decodeProject(await snapshot(page,'讲授天文学'));
  assert.equal(restored.workspace.schema.relationTypes.some(type=>type.id===created.id),false);
  await reopen(page,url,demo);
  const triple=page.locator('button[data-semantic-count="3"]:visible').first();
  await triple.click();
  await panel.locator('summary',{hasText:'共同研究'}).click();
  await panel.getByText('共同整理笔记',{exact:true}).waitFor();
  await triple.hover();
  await page.getByRole('tooltip').filter({hasText:'共同研究'}).waitFor();
  await capture(page,'05-three-meanings');
  assert.deepEqual(errors,[]);
  if(process.env.MAILUO_BROWSER_EVIDENCE)
    await writeFile(join(process.env.MAILUO_BROWSER_EVIDENCE,'semantic-demo.mlproj'),demo);
  console.log('PASS semantic editor: add, edit, undo, redo, export, reopen, remove, undo, link existing pair and create type atomically across two layers');
} catch(error) {
  if(page)await capture(page,'failure');
  console.error(await page?.locator('body').innerText());
  throw error;
} finally {
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  await rm(root,{recursive:true,force:true});
}
