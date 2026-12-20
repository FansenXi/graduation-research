import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {readingMap} from './linked.mjs';
import {config,settle,download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,dir}=ctx,{center,heading,count}=readingMap(ctx);
  const list=['档案目录','  一组','    木刻','    票据','  二组','    报纸','    地图','  三组','    信件','    书页'];
  const target='二组',next='待复核',selected=page.locator('main .spatial-label[data-selected=true][data-visible=true]');
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const hud=page.getByLabel('画布状态',{exact:true});
  const bar=page.getByRole('navigation',{name:'工作模式',exact:true});
  const menu=page.getByRole('group',{name:'编辑菜单',exact:true});
  const report={};
  let original;
  async function capture(key){
    await settle(page);
    const picked=await selected.locator('.spatial-label-text').allTextContents();
    const status=await hud.innerText();
    report[key]={picked,status};
    await writeFile(join(dir,'focus.json'),JSON.stringify(report,null,2));
  }
  await step('从大纲建图，选择有下级的「二组」',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    await dialog.getByLabel('大纲内容').fill(list.join('\n'));await button('添加',dialog).click();
    await dialog.waitFor({state:'hidden'});await button('适配视图').click();await count(list.length);
    await page.mouse.click(...await center(target));await heading(target).waitFor();
    original=await download(ctx,'建立新层之前');await capture('original');
    assert.deepEqual(report.original.picked,[target]);
  });
  await step('新建空图层，检查编辑目标和画布中保留的原图',async()=>{
    await button('新建图层').click();await editor.getByLabel('新图层名称').fill(next);
    await button('添加图层',editor).click();await button('隐藏「待复核」').waitFor();
    await editor.getByText(/0 个节点 · 0 条关系 · 另有 1 层可见/).waitFor();
    await count(list.length);await capture('empty');
  });
  await step('关闭图层编辑器，检查改名和移除操作是否仍指向旧图',async()=>{
    await button('关闭编辑面板').click();await button('编辑',bar).click();await menu.waitFor();await capture('closed');
    report.enabled=[];
    for(const name of ['重命名','剪切显示','移除选中显示','全选本层节点']){
      if(await button(name,menu).isEnabled())report.enabled.push(name);
    }
    await writeFile(join(dir,'focus.json'),JSON.stringify(report,null,2));
  });
  await step('在空层尝试改名，不能改到其他图层',async()=>{
    if(report.enabled.includes('重命名')){
      await button('重命名',menu).click();await settle(page);
    }else{
      await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
      await page.keyboard.press('F2');await settle(page);
    }
    const form=page.getByRole('dialog',{name:'重命名节点'});
    report.renameTarget=await form.isVisible()?await form.getByRole('textbox').inputValue():null;
    await capture('rename');
    assert.equal(report.renameTarget,null);assert.deepEqual(report.enabled,[]);
    assert.deepEqual(report.empty.picked,[]);assert.deepEqual(report.closed.picked,[]);
    assert.match(report.empty.status,/待复核\s*· 0 个节点/);
    assert.match(report.empty.status,/画布 10 个可见节点/);
  });
  await step('手动返回原层，再回到新层，每一层恢复自己的选择',async()=>{
    await button('选择「图层0」').click();await settle(page);await capture('back');
    assert.deepEqual(report.back.picked,[target]);
    await button('选择「待复核」').click();await capture('again');
    assert.deepEqual(report.again.picked,[]);
    const after=await download(ctx,'切换两次');
    assert.deepEqual(after.records,original.records);
    assert.deepEqual(config(after).nodeDisplays,config(original).nodeDisplays);
    assert.equal(config(after).layers.length,2);
  });
}
