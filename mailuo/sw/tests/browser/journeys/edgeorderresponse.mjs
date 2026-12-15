// Reorder three populated layers through the sidebar menu. A disappearing
// menu item cannot be counted as a pending button; the changed order is the
// fallback feedback. Downloads and history independently verify the outcome.
import assert from 'node:assert/strict';
import {constants,copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx){
  const {page,step,button,openProject,dir}=ctx,measure=edgeResponse(ctx);
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url),copy=join(dir,'通信项目副本.mlproj');
  await copyFile(source,copy,constants.COPYFILE_EXCL);const bytes=await readFile(copy),newLayer='现场笔记';
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const label=name=>'选择「'+name+'」';
  const order=async()=>page.locator('.authoring-layer-list__select').evaluateAll(items=>items.map(el=>el.getAttribute('aria-label')));
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  async function choose(control,label){
    const options=await control.locator('option:enabled').allTextContents(),index=options.indexOf(label);assert.ok(index>=0);
    await control.click();await page.keyboard.press('Home');for(let i=0;i<index;i++)await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');assert.equal(await control.locator('option:checked').innerText(),label);
  }
  await openProject(copy);
  await step('新建现场笔记层，引用已有对象形成第三个有内容的图层',async()=>{
    await button('新建图层').click();await editor.getByLabel('新图层名称').fill(newLayer);await button('添加图层',editor).click();
    await button(label(newLayer)).waitFor();await choose(editor.getByLabel('引用已有对象'),'叶宁');await button('添加节点显示',editor).click();
    await button('关闭编辑面板').click();await button('适配视图').click();await settle(page);
    assert.deepEqual(await order(),['通信','人物',newLayer].map(label));
  });
  let base;
  await step('下载三层初始内容，确认共享对象与关系',async()=>{
    base=await save('重排前');assert.equal(config(base).layers.length,3);assert.equal(config(base).nodeDisplays.length,5);
    assert.equal(base.relations.length,1);
  });
  const cases=[['上移',['通信',newLayer,'人物']],['上移',[newLayer,'通信','人物']],
    ['下移',['通信',newLayer,'人物']],['下移',['通信','人物',newLayer]]];
  for(const [direction,expected] of cases)await step('将现场笔记'+direction+'，核对目录与画布',async()=>{
    await button('「'+newLayer+'」的更多操作').click();
    const command=page.getByRole('menuitem',{name:direction,exact:true});
    const arranged={kind:'order',names:expected};
    await measure(command,{name:'图层'+direction+' · '+expected.join(' / '),event:'click',
      pendingSelector:'button.authoring-layer-list__more[aria-label="「'+newLayer+'」的更多操作"]',feedback:arranged,feedbackName:'layer-order',
      complete:{all:[arranged,{kind:'text',selector:'[role="status"]',text:'已调整「'+newLayer+'」的顺序'},
        {kind:'scene',count:5,newFrame:true,newProjection:true}]}},()=>command.click());
    assert.deepEqual(await order(),expected.map(label));
  });
  await step('下载最终顺序并验证撤销重做',async()=>{
    const final=await save('四次重排后');assert.deepEqual(final,base);
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const undone=await save('撤销重排');assert.deepEqual(config(undone).layers.map(x=>x.name),['通信',newLayer,'人物']);
    const expected=structuredClone(base);const layers=config(expected).layers;layers.splice(1,0,layers.pop());assert.deepEqual(undone,expected);
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();assert.deepEqual(await save('重做重排'),base);
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
  });
}
