import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap,viewportCount} from './linked.mjs';
import {expectBusyAction} from './holdedit.mjs';

// A pending dialog owns its command. Unchanged geometry must not keep
// redrawing behind the dialog or reflect an unconfirmed result.
export async function run(ctx){
  const {page,step,button}=ctx,{heading,center,count,fullTitle}=readingMap(ctx);
  const root='出版计划',child='提交审阅',sibling='核对插图';
  const dialog=page.getByRole('dialog',{name:'添加子主题'});
  const input=page.getByLabel('主题名称',{exact:true});
  const path='**/commit',calls=[];
  const frame=()=>page.evaluate(()=>window.__spatialDebug.diagnose().currentFrameSerial);
  await step('新建项目，添加主主题，再从画布按 Tab',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const field=page.getByLabel('名称',{exact:true});
    await field.fill(root);await field.press('Enter');
    await count(1);await button('关闭编辑面板').click();
    await settle(page);await page.mouse.click(...await center(root));await heading(root).waitFor();
    await page.keyboard.press('Tab');await input.fill(child);
    await page.mouse.move(5,90);await settle(page);
  });
  const capture=req=>{if(new URL(req.url()).pathname.endsWith('/commit'))calls.push(req.postDataJSON());};
  page.on('request',capture);
  const release=Promise.withResolvers(),failure='写入前拒绝本次添加';
  await page.route(path,async route=>{await release.promise;await route.fulfill({status:400,json:{error:failure}});},{times:1});
  try{
    await step('暂扣提交，长按回车、Esc 暂停后按 Tab，标题及画布保持原状',async()=>{
      let serial=await frame();
      // Allow the last pointer/overlay transition to settle before the hold.
      for(let i=0;i<10;i++){
        await page.waitForTimeout(250);
        const latest=await frame();
        if(serial===latest)break;
        serial=latest;
      }
      const bounds=await button('添加',dialog).boundingBox();
      await Promise.all([page.waitForRequest(path),page.keyboard.down('Enter')]);
      const saving=button('正在保存…',dialog);
      await saving.waitFor();
      assert.deepEqual(await saving.boundingBox(),bounds,'saving moved the confirmation button');
      await expectBusyAction(saving);
      assert.equal(await saving.evaluate(el=>getComputedStyle(el).opacity),'1');
      // A pending input keeps keyboard focus for intentional follow-up drafts.
      // A held key is auto-repeat, a fresh press would begin the next sibling.
      assert.ok(await input.evaluate(el=>el.readOnly&&el===document.activeElement));
      assert.ok(await saving.isDisabled()&&await button('取消',dialog).isDisabled());
      await page.keyboard.insertText('禁止改写');
      await page.keyboard.down('Enter');await page.keyboard.up('Enter');
      await page.keyboard.press('Escape');await page.keyboard.press('Tab');
      assert.equal(await dialog.getByRole('textbox').count(),1);
      await dialog.getByRole('status').filter({hasText:'草稿已保留'}).waitFor();
      await page.waitForTimeout(250);
      assert.ok(await dialog.isVisible());
      assert.equal(await input.inputValue(),child);assert.equal(calls.length,1);
      assert.equal(await frame(),serial,'changing only the busy state repainted the graph');
    });
    await step('拒绝写入后，原输入可以修改，重试只创建一个子主题',async()=>{
      release.resolve();await dialog.getByText(failure,{exact:false}).waitFor();
      assert.equal(await dialog.locator('[aria-busy=true], [data-edit-pending]').count(),0);
      assert.ok(await input.isEnabled());assert.equal(await input.inputValue(),child);
      await input.fill(child+'稿');await input.press('Enter');await dialog.waitFor({state:'hidden'});
      await heading(child+'稿').waitFor();await count(2);
      assert.equal(calls.length,2);assert.equal(calls[0].expectedRevision,calls[1].expectedRevision);
      assert.notEqual(calls[0].requestId,calls[1].requestId);
      assert.ok(await page.evaluate(()=>document.activeElement?.tagName==='CANVAS'));
    });
    await step('从画布直接按回车创建同级主题，下载核对父级与记录',async()=>{
      await page.keyboard.press('Enter');await input.fill(sibling);await input.press('Enter');
      await heading(sibling).waitFor();
      // Creating a peer should reveal the new selection, keeping the
      // author's scale. Only the explicit overview must fit all three.
      const inside=await viewportCount(page,3);
      await fullTitle(sibling,'selected');
      if(inside<3){
        await button('适配视图').click();
        await count(3);
        assert.equal(await viewportCount(page,3),3);
      }
      assert.equal(calls.length,3);assert.equal(calls[2].expectedRevision,calls[1].expectedRevision+1);
      const w=await download(ctx,'完成重试');
      const nodes=config(w).nodeDisplays;
      const parent=nodes.find(node=>!node.mailuoParentDisplayId);
      assert.deepEqual(w.records.map(r=>r.fields.name).sort(),[root,child+'稿',sibling].sort());
      assert.equal(nodes.length,3);assert.equal(nodes.filter(n=>n.mailuoParentDisplayId===parent.id).length,2);
      await button('关闭项目文件').click();
    });
  }finally{release.resolve();page.off('request',capture);await page.unrouteAll({behavior:'wait'});}
}
