import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const {heading,count}=readingMap(ctx);
  const title='观鸟路线',text='日出前在浅滩观察白鹭，记下潮位。';
  const editor=page.getByRole('region',{name:'锁定编辑 · '+title,exact:true});
  const role=(name,host=page)=>host.getByRole('group',{name,exact:true});
  const box=async locator=>{const rect=await locator.boundingBox();assert.ok(rect);return rect;};
  const move=async (x,y,x2,y2)=>{
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x2,y2,{steps:8});await page.mouse.up();
  };
  const dock=name=>page.getByRole('complementary',{name,exact:true});
  const layer=dock('层级面板'),properties=dock('属性');
  const note=host=>host.getByRole('textbox',{name:'主题笔记',exact:true});
  const saved=async name=>{
    const w=await download(ctx,name);return w;
  };
  let original,placed;
  await step('新建两组主题，下载项目作为对照',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dlg=page.getByRole('dialog',{name:'添加大纲'});
    await dlg.getByLabel('大纲内容').fill([title,'  近郊树林','  湿地公园','鸟类资料','  珠颈斑鸠','  白鹭'].join('\n'));
    await button('添加',dlg).click();await heading(title).waitFor();
    await button('适配视图').click();await count(6);await settle(page);
    original=await saved('布局调整前');
  });
  await step('把左右面板分别浮出，两窗互不遮挡',async()=>{
    for(const side of ['属性','层级']){
      await button('窗口').click();await button('浮动',role(side+'面板布局')).click();
    }
    await settle(page);
    const left=await box(layer),right=await box(properties);
    assert.ok(left.x+left.width<right.x);
    assert.ok(await button('停靠左侧',layer).isVisible());
    assert.ok(await button('停靠右侧',properties).isVisible());
  });
  await step('移动层级浮窗，关闭后从窗口菜单恢复到同一位置',async()=>{
    const handle=await box(layer.locator('.floating-frame-handle'));
    await move(handle.x+45,handle.y+12,handle.x+101,handle.y+50);
    await settle(page);
    const moved=await box(layer);assert.ok(moved.x>handle.x+42);
    await button('关闭层级面板').click();await layer.waitFor({state:'hidden'});
    await button('窗口').click();await button('浮动',role('层级面板布局')).click();
    await layer.waitFor();await settle(page);
    const reopened=await box(layer);
    for(const key of ['x','y','width','height'])assert.ok(Math.abs(moved[key]-reopened[key])<2,key);
    assert.ok(await button('停靠左侧',layer).isVisible());
  });
  await step('关闭左右面板后恢复默认布局，下载内容不变',async()=>{
    await button('关闭属性面板').click();await button('关闭层级面板').click();
    await properties.waitFor({state:'hidden'});await layer.waitFor({state:'hidden'});
    await button('窗口').click();await button('恢复默认布局').click();
    await layer.waitFor();await properties.waitFor();await settle(page);
    assert.deepEqual(await saved('恢复布局后'),original);
  });
  await step('先写草稿，再切为浮窗，拖动并改变大小',async()=>{
    await button('写笔记').click();
    const dialog=page.getByRole('dialog',{name:'主题写作'});
    await note(dialog).fill(text);await button('浮窗写作',dialog).click();
    const from=await box(editor);
    await move(from.x+40,from.y+16,from.x+100,from.y+62);
    const moved=await box(editor);
    assert.equal(moved.x-from.x,60);assert.equal(moved.y-from.y,46);
    const x=moved.x+moved.width-8,y=moved.y+moved.height-8;
    await move(x,y,x+65,y+32);placed=await box(editor);
    assert.equal(placed.width-moved.width,65);assert.equal(placed.height-moved.height,32);
    assert.equal(await note(editor).inputValue(),text);
  });
  await step('拖到右边缘停靠，切到来源面板，再从标签找回未保存笔记',async()=>{
    await move(placed.x+42,placed.y+18,page.viewportSize().width-5,220);
    await button('浮动窗口',editor).waitFor();
    await chooseCommand(button,'资料','管理来源');await editor.waitFor({state:'hidden'});
    await button('显示锁定窗口 · '+title).click();
    assert.equal(await note(editor).inputValue(),text);
  });
  await step('浮出时保留手调的位置和大小，保存只改变原记录的笔记',async()=>{
    await button('浮动窗口',editor).click();
    assert.deepEqual(await box(editor),placed);
    await note(editor).press('Control+s');await editor.getByText('已存本机',{exact:true}).waitFor();
    const expected=structuredClone(original),record=expected.records.find(r=>r.fields.name===title);
    record.revision++;record.mailuoNote=text;
    assert.deepEqual(await saved('窗口笔记'),expected);
  });
}
