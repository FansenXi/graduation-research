// node tests/browser/journeys/run.mjs pinnededit /absolute/evidence 1440
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {previewProject} from '../../../dist/project-files/src/index.js';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button,dir}=ctx;
  const {center,heading,panel,count}=readingMap(ctx);
  const root='周末观星',first='观测地点',second='观测时间',renamed='山顶观测点';
  const location='北坡没有路灯。\n先确认步道能否通行。',time='月落后再开始观测。';
  const revised=location+'\n从南门上山。',discarded=time+'\n这句还需要核对。';
  const pinned=title=>page.getByRole('region',{name:'锁定编辑 · '+title,exact:true});
  const note=host=>host.getByRole('textbox',{name:'主题笔记',exact:true});
  const a=pinned(first),b=pinned(second),updated=pinned(renamed);
  async function pin(title){
    await settle(page);
    await page.mouse.click(...await center(title));
    await heading(title).waitFor();
    await button('固定窗口',panel).click();
    await note(pinned(title)).waitFor();
  }
  async function save(host){
    await button('保存笔记',host).click();
    await host.getByText('已存本机',{exact:true}).waitFor();
  }
  async function exported(name){
    const workspace=await download(ctx,name);
    await button('关闭项目文件').click();
    // download decodes and verifies each resource. Only workspace size and
    // checksum in the manifest may change when the record contents change.
    const {manifest}=await previewProject(await readFile(join(dir,name+'.mlproj')));
    const descriptor=manifest.resources.find(r=>r.kind==='workspace');
    delete descriptor.size;
    delete descriptor.sha256;
    return {workspace,manifest};
  }
  let expected,recordA,recordB;
  await step('从首页新建项目，用大纲创建观星计划和两个子主题，下载编辑前的副本',async()=>{
    await button('新建项目').click();
    await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲',exact:true});
    // The first child is laid out on the right, clear of the floating editor.
    await dialog.getByLabel('大纲内容',{exact:true}).fill([root,'  '+second,'  '+first].join('\n'));
    await button('添加',dialog).click();
    await heading(root).waitFor({timeout:30000});
    await button('适配视图').click();
    await count(3);
    expected=await exported('编辑前');
    const {records}=expected.workspace;
    assert.deepEqual(records.map(r=>r.fields.name),[root,second,first]);
    [,recordB,recordA]=records;
    assert.notEqual(recordA.id,recordB.id);
  });
  await step('在画布上选择观测地点，锁定后写笔记，收起并再次显示时保留同一份草稿',async()=>{
    await pin(first);
    await note(a).fill(location);
    await button('收起窗口',a).click();
    await note(a).waitFor({state:'hidden'});
    await button('显示固定窗口',panel).click();
    assert.equal(await a.count(),1);
    assert.equal(await note(a).inputValue(),location);
  });
  await step('在画布上改选观测时间，锁定第二个窗口并分别核对两份草稿',async()=>{
    await pin(second);
    assert.equal(await note(b).inputValue(),'');
    await note(b).fill(time);
    assert.equal(await note(a).inputValue(),location);
    assert.equal(await note(b).inputValue(),time);
  });
  await step('将时间停靠到右侧，切回当前选择，再从右栏找回未保存的笔记',async()=>{
    await button('停靠右侧',b).click();
    await button('浮动窗口',b).waitFor();
    assert.equal(await note(b).inputValue(),time);
    await page.getByRole('button',{name:/^当前选择/}).click();
    await heading(second).waitFor();
    await note(b).waitFor({state:'hidden'});
    await button('显示锁定窗口 · '+second).click();
    await button('浮动窗口',b).waitFor();
    await button('浮动窗口',b).click();
    await button('停靠右侧',b).waitFor();
    assert.equal(await note(b).inputValue(),time);
    assert.equal(await note(a).inputValue(),location);
    await button('停靠右侧',b).click();
    await button('浮动窗口',b).waitFor();
  });
  await step('先保存未选中的地点，再保存时间，下载核对两个记录和其余项目内容',async()=>{
    await save(a);
    assert.equal(await note(b).inputValue(),time);
    await save(b);
    recordA.mailuoNote=location;recordA.revision++;
    recordB.mailuoNote=time;recordB.revision++;
    assert.deepEqual(await exported('两份笔记'),expected);
  });
  await step('仅修改地点的名称，核对锁定标题、画布和下载副本',async()=>{
    await button('属性',a).click();
    const name=a.getByLabel('名称',{exact:true});
    assert.equal(await name.inputValue(),first);
    await name.fill(renamed);
    await button('保存属性',a).click();
    await updated.waitFor();
    await a.waitFor({state:'hidden'});
    await page.locator('main .spatial-label').getByText(renamed,{exact:true}).waitFor();
    assert.equal(await note(b).inputValue(),time);
    recordA.fields.name=renamed;recordA.revision++;
    assert.deepEqual(await exported('地点改名'),expected);
  });
  await step('分别续写两份笔记，关闭时间窗口后选择返回写作，保留两份新内容',async()=>{
    await button('笔记',updated).click();
    assert.equal(await note(updated).inputValue(),location);
    await note(updated).fill(revised);
    await note(b).fill(discarded);
    await button('关闭',b).click();
    await button('返回写作').click();
    assert.equal(await note(b).inputValue(),discarded);
    assert.equal(await note(updated).inputValue(),revised);
  });
  await step('只放弃时间草稿，重新锁定后仍显示已保存的时间，地点续写可单独保存',async()=>{
    await button('关闭',b).click();
    await button('放弃修改').click();
    await b.waitFor({state:'hidden'});
    assert.equal(await note(updated).inputValue(),revised);
    await save(updated);
    await heading(second).waitFor();
    await button('固定窗口',panel).click();
    assert.equal(await note(b).inputValue(),time);
    recordA.mailuoNote=revised;recordA.revision++;
    assert.deepEqual(await exported('只续写地点'),expected);
  });
}
