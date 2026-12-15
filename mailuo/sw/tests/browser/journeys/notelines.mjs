import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {decodeProject,encodeProject,replaceEditedProjectWorkspace} from '../../../dist/project-files/src/index.js';
import {download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx;
  // A portable project may contain notes prepared on a system using CRLF.
  const file=join(dir,'含不同换行的笔记.mlproj');
  const doc=await decodeProject(await readFile(new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url)));
  const parent=doc.workspace.records.find(r=>r.fields.name==='预言彗星再次回归');
  const sentence='🌙 核对原始记录的日期。';
  parent.mailuoNote='先整理不同年表。\r\n再看观测时间。\r\n'+sentence;
  await writeFile(file,await encodeProject(await replaceEditedProjectWorkspace(doc,doc.workspace)));
  const writing=page.getByRole('dialog',{name:'主题写作'}),body=writing.getByLabel('主题笔记');
  await openProject(file);
  await step('打开带有 Windows 换行的笔记，用键盘选中末行',async()=>{
    await page.getByLabel('搜索知识对象').fill('核对原始记录');
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/^预言彗星再次回归/}).first().click();
    await button('继续写作',page.getByRole('region',{name:'记录内容'})).click();
    await body.press('Control+End');await body.press('Shift+Home');
  });
  await step('检查选中末行的首尾和补充字符',async()=>{
    await button('提炼子主题',writing).click();
    assert.equal(await body.inputValue(),sentence);
    assert.equal(await writing.getByLabel('主题名称').inputValue(),sentence);
  });
  await step('下载核对上级仍保留原始换行',async()=>{
    await button('创建子主题',writing).click();await writing.waitFor({state:'hidden'});
    const project=await download(ctx,'提炼后');
    assert.deepEqual(project.records.find(r=>r.id===parent.id),parent);
    assert.equal(project.records.find(r=>r.fields.name===sentence).mailuoNote,sentence);
  });
}
