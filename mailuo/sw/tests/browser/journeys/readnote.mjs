import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject,encodeProject,replaceEditedProjectWorkspace} from '../../../dist/project-files/src/index.js';
import {download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,openProject,dir}=ctx;
  const original=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(original),doc=await decodeProject(bytes);
  const title='牛顿致哈雷：传递《原理》勘误',old='原有笔记：检查勘误的出处。',note=old+'\n补记：核对书信日期。';
  const record=doc.workspace.records.find(item=>item.fields.name===title);
  assert.ok(record);record.mailuoNote=old;
  const input=join(dir,'带笔记的项目.mlproj');
  await writeFile(input,await encodeProject(await replaceEditedProjectWorkspace(doc,doc.workspace)));
  const reader=page.getByRole('region',{name:'记录内容'}),writing=page.getByRole('dialog',{name:'主题写作'});
  const body=writing.getByLabel('主题笔记',{exact:true});
  const current=()=>new URL(page.url()).searchParams.get('project-session');
  await openProject(input,{read:true});
  const session=current();
  await step('在阅读中查找记录并打开原有笔记',async()=>{
    await button('层级').click();await page.getByLabel('搜索知识对象').fill(title);
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:new RegExp('^'+title)}).first().click();
    await reader.getByRole('heading',{level:2,name:title}).waitFor();
    assert.equal(await button('继续写作',reader).count(),1);
    assert.ok(await reader.getByText(old,{exact:true}).isVisible());
    await button('继续写作',reader).click();
    assert.equal(await body.inputValue(),old);
    assert.equal(await button('提炼子主题',writing).count(),0);
    assert.equal(await button('浮窗写作',writing).count(),0);
  });
  await step('取消未保存修改并回到同一阅读位置',async()=>{
    await body.fill('临时草稿');await button('关闭',writing).click();
    await button('返回写作',writing).click();assert.equal(await body.inputValue(),'临时草稿');
    await button('关闭',writing).click();await button('放弃修改',writing).click();
    await reader.getByRole('heading',{level:2,name:title}).waitFor();
    assert.ok(await button('进入编辑').isVisible());
    await button('继续写作',reader).click();assert.equal(await body.inputValue(),old);
  });
  await step('保存笔记，保留阅读视图和正文',async()=>{
    await body.fill(note);await button('保存笔记',writing).click();
    await writing.getByText('已存本机',{exact:true}).waitFor();await button('关闭',writing).click();
    await reader.getByText(note,{exact:true}).waitFor();
    assert.ok(await button('进入编辑').isVisible());
    const saved=await download(ctx,'笔记副本');await button('关闭项目文件').click();
    const after=saved.records.find(item=>item.id===record.id);
    assert.equal(after.mailuoNote,note);
    const actual=structuredClone(after),expected=structuredClone(record);
    delete actual.revision;delete expected.revision;actual.mailuoNote=old;
    assert.deepEqual(actual,expected);
    assert.deepEqual(await readFile(original),bytes);
  });
  await step('转到另一视图中同一记录并核对笔记',async()=>{
    const location=reader.getByRole('button',{name:'在「《原理》从手稿到初版」中查看 · 十月十八日的校改信'});
    if(!await location.isVisible())await reader.locator('summary').filter({hasText:'其他位置'}).click();
    await location.click();
    await reader.getByRole('heading',{level:2,name:title}).waitFor();
    await reader.getByText(note,{exact:true}).waitFor();
    await button('继续写作',reader).click();assert.equal(await body.inputValue(),note);
    await button('关闭',writing).click();
  });
  const home=button('返回首页 · 最近项目'),positions=[];
  async function recordTarget(){
    const rect=await home.boundingBox();assert.ok(rect);
    const local=await page.locator('#project-files').boundingBox();
    positions.push({left:rect.x-local.x,top:rect.y-local.y,width:rect.width,height:rect.height});
    await writeFile(join(dir,'file-menu.json'),JSON.stringify(positions,null,2));
  }
  await step('查看原文件、本机笔记和下载副本，记录最近项目入口的位置',async()=>{
    await button('项目文件').click();await home.waitFor();await recordTarget();
    await page.getByRole('status',{name:'文件状态'}).getByText('未写回',{exact:true}).waitFor();
  });
  await step('从文件菜单返回首页并重新打开同一本机会话',async()=>{
    await home.click();
    const leave=button('返回首页');await leave.or(button('新建项目')).first().waitFor();
    if(await leave.isVisible())await leave.click();
    await page.locator('.project-row__open[href*="'+session+'"]').click();
    await reader.getByRole('heading',{level:2,name:title}).waitFor({timeout:30000});
    await reader.getByText(note,{exact:true}).waitFor();
    await button('继续写作',reader).click();assert.equal(await body.inputValue(),note);
    await button('关闭',writing).click();
  });
  await step('续读后区分本机副本与原文件，不推断原文件写回结果',async()=>{
    await page.locator('.project-unsaved-state').filter({hasText:'已存本机 · 原文件未连接'}).waitFor();
    await button('项目文件').click();
    const status=page.getByRole('status',{name:'文件状态'});
    await status.getByText('本机 · 最近项目',{exact:true}).waitFor();
    await status.getByText('未连接',{exact:true}).waitFor();
    assert.equal(await button('写回原文件').count(),0);
    assert.equal(await button('下载项目副本').isEnabled(),true);
    await recordTarget();assert.deepEqual(positions[1],positions[0],'文件状态行数改变不应挪动最近项目入口');
  });
  await step('沿用第一次点过的位置返回首页，不能误触导出画布',async()=>{
    const box=await page.locator('#project-files').boundingBox();
    const {left,top,width,height}=positions[0];
    const x=box.x+left+width/2,y=box.y+top+height/2;
    assert.ok(await home.evaluate((button,{x,y})=>button.contains(document.elementFromPoint(x,y)),{x,y}));
    await page.mouse.click(x,y);
    const leave=button('返回首页');await leave.or(button('新建项目')).first().waitFor();
    if(await leave.isVisible())await leave.click();await button('新建项目').waitFor();
  });
}
