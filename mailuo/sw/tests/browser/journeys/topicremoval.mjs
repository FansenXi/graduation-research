import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step,dir}=ctx,{center,heading,count}=readingMap(ctx);
  const display=page.getByRole('dialog',{name:'选区删除预览'}),record=page.getByRole('region',{name:'删除确认'});
  const parent='备用装备',lamp='备用灯',leaf='电池型号',map='防水地图',root='夜间徒步';
  const pick=async label=>{await page.mouse.click(...await center(label));await heading(label).waitFor();};
  const undo=async()=>{
    await page.keyboard.press('Control+z');await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();await settle(page);
  };
  const log={};
  const capture=async stage=>{
    await settle(page);
    log[stage]=await page.evaluate(()=>{
      const el=document.activeElement;
      return [el.tagName,el.getAttribute('aria-label'),el.className?.toString()];
    });
    await writeFile(join(dir,'focus.json'),JSON.stringify(log,null,2));
  };
  // Delay a real server response, including across cancellation and reopening.
  async function heldDeletion(action,begin,verify){
    const url='**/api/sessions/*/'+action+'-deletion',release=Promise.withResolvers();
    await page.route(url,async route=>{
      const response=await route.fetch();await release.promise;await route.fulfill({response});
    },{times:1});
    try{
      const [request]=await Promise.all([page.waitForRequest(url),begin()]);
      await verify();
      const late=page.waitForResponse(r=>r.request()===request);
      release.resolve();await late;await settle(page);
    }finally{release.resolve();}
  }
  let original,deleteText;
  const node=(w,title)=>config(w).nodeDisplays.find(n=>w.records.find(r=>r.id===n.entityId)?.fields.name===title);
  await step('从空白建一条三代分支，父主题有两个直接子主题和一个更深的主题',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    await dialog.getByLabel('大纲内容').fill([root,'  '+parent,'    '+lamp,'      '+leaf,'    '+map,'  回程'].join('\n'));
    await button('添加',dialog).click();await heading(root).waitFor();
    await button('适配视图').click();await count(6);await settle(page);
    original=await download(ctx,'建图后');
    assert.equal(node(original,leaf).mailuoParentDisplayId,node(original,lamp).id);
  });
  await step('拖动父主题并确认转为手动排布，记录当前焦点',async()=>{
    const scene=await inspectLayer(page,original,config(original).layers[0].name);
    const point=scene.nodes.find(n=>n.name===parent);
    await page.mouse.move(point.x,point.y);await page.mouse.down();
    await page.mouse.move(point.x+5,point.y+82,{steps:14});await page.mouse.up();
    const approve=button('移动并转为手动排布');
    await page.getByText('移动 1 个节点，2 个子主题留在原位。',{exact:true}).waitFor();
    await approve.click();await approve.waitFor({state:'hidden'});
    await heading(parent).waitFor();await capture('moved');
  });
  await step('用 Ctrl+Z 恢复自动排布，按 Delete 只请求移除本处显示',async()=>{
    await undo();await heading(parent).waitFor();await capture('undo');
    await page.keyboard.press('Delete');await capture('delete');
    await display.waitFor();await button('取消',display).click();await capture('cancelled');
    assert.equal(log.cancelled[0],'CANVAS');
    await heldDeletion('preview',()=>page.keyboard.press('Delete'),async()=>{
      await display.waitFor();await page.keyboard.press('Escape');
      await display.waitFor({state:'hidden',timeout:2400});await capture('escape');
      assert.equal(log.escape[0],'CANVAS');
      await page.keyboard.press('Delete');await button('确认移除显示',display).waitFor({timeout:4500});
      await button('取消',display).click();await display.waitFor({state:'hidden'});
    });
    await capture('late');
    assert.equal(await display.count(),0);assert.equal(log.late[0],'CANVAS');
  });
  await step('选中父主题，检查删除整条记录的实际影响',async()=>{
    await pick(parent);
    const remove=button('删除记录');
    await heldDeletion('preview',()=>remove.click(),async()=>{
      await record.waitFor();await page.keyboard.press('Escape');
      await record.waitFor({state:'hidden',timeout:2400});
      assert.ok(await remove.evaluate(el=>el===document.activeElement));
    });
    assert.equal(await record.count(),0);
    await remove.click();
    await button('确认删除',record).waitFor();
    deleteText=await record.innerText();await capture('record');
    await writeFile(join(dir,'deletion.txt'),deleteText);
  });
  await step('确认删除父主题，核对两个子主题仍在，更深一层继续归属于备用灯',async()=>{
    await heldDeletion('commit',()=>button('确认删除',record).click(),async()=>{
      assert.ok(await button('取消',record).isDisabled());
      await page.keyboard.press('Escape');assert.ok(await record.isVisible());
    });
    await record.waitFor({state:'hidden'});await settle(page);
    const w=await download(ctx,'删除后');
    assert.equal(w.records.length,5);assert.equal(config(w).nodeDisplays.length,5);
    assert.equal(node(w,parent),undefined);
    for(const name of [lamp,map])assert.equal(node(w,name).mailuoParentDisplayId,undefined);
    assert.equal(node(w,leaf).mailuoParentDisplayId,node(w,lamp).id);
    assert.equal(w.relations.length,0);
  });
  await step('撤销删除，检查每个父子归属和确认提示',async()=>{
    await undo();const actual=await download(ctx,'撤销后');
    assert.deepEqual(config(actual).nodeDisplays,config(original).nodeDisplays);
    assert.equal(log.delete[1],'选区删除预览','撤销拖动后 Delete 应交给画布');
    assert.match(deleteText,/2 个子主题将成为独立主题/);
    assert.ok(deleteText.includes(lamp)&&deleteText.includes(map)&&!deleteText.includes(leaf));
    assert.doesNotMatch(deleteText,/0 个相关节点保留|0 条二元关系|0 条多角色关系/);
  });
}
