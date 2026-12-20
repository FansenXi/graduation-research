// Exercise command feedback with the actual toolbar and a keyboard shortcut.
// The server has not seen either request when the pending screenshot is taken.
import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';
import {expectBusyAction} from './holdedit.mjs';

export async function run(ctx){
  const {page,button,step}=ctx,{count,center,heading}=readingMap(ctx);
  const root='实地考察',child='记录天气',path='**/commit';
  const requests=[];
  const capture=req=>{if(new URL(req.url()).pathname.endsWith('/commit'))requests.push(req.postDataJSON());};
  const select=async name=>{
    await settle(page);await page.mouse.click(...await center(name));await heading(name).waitFor();
  };
  await step('新建考察项目，创建一对父子主题',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const field=page.getByLabel('名称',{exact:true});
    await field.fill(root);await field.press('Enter');await count(1);
    await button('关闭编辑面板').click();await select(root);
    await page.keyboard.press('Tab');
    const title=page.getByLabel('主题名称',{exact:true});
    await title.fill(child);await title.press('Enter');await count(2);await select(root);
  });
  async function hold(name,action,extra,expectedCount,fail){
    const control=button(name),gate=Promise.withResolvers(),n=requests.length;
    const bounds=await control.boundingBox();
    const failure='暂时无法保存所选分支';
    await page.route(path,async route=>{
      await gate.promise;
      if(fail)await route.fulfill({status:400,json:{error:failure}});
      else await route.continue();
    },{times:1});
    try{
      await step('暂扣「'+name+'」，重复操作并核对原分支与按钮位置',async()=>{
        await Promise.all([page.waitForRequest(path),action()]);
        await page.locator('.topic-actions button[data-edit-pending][aria-busy="true"]').waitFor({timeout:5000});
        assert.equal(await page.locator('button[data-edit-pending]').count(),1);
        assert.equal(await control.getAttribute('aria-busy'),'true');
        await expectBusyAction(control);
        assert.deepEqual(await control.boundingBox(),bounds);
        assert.ok(await button('复制副本').isDisabled());
        await extra(control);
        await settle(page);await count(expectedCount);
        assert.equal(requests.length,n+1);
      });
    }finally{gate.resolve();}
    if(fail)await page.getByText(failure,{exact:false}).first().waitFor();
    await page.locator('button[data-edit-pending]').waitFor({state:'hidden'});
    assert.equal(requests.length,n+1);
  }
  page.on('request',capture);
  try{
    await hold('折叠分支',()=>button('折叠分支').click(),async control=>{
      assert.ok(await control.evaluate(el=>el===document.activeElement));
      await page.keyboard.press('Enter');await page.keyboard.press('Space');
    },2,false);
    await step('确认折叠后重新展开，复制含子项的整个分支',async()=>{
      await count(1);await button('展开分支').click();await count(2);await settle(page);
      // Branch shortcuts are scoped to the canvas. Keep keyboard focus
      // there through both copy and paste, as in the normal keyboard route.
      await select(root);
      await page.keyboard.press('Control+c');await button('粘贴副本').waitFor();
      assert.ok(await page.evaluate(()=>document.activeElement?.tagName==='CANVAS'));
    });
    const paste=()=>page.keyboard.press('Control+v');
    await hold('粘贴副本',paste,paste,2,true);
    await step('拒绝粘贴后使用同一份副本重试，再撤销和重做',async()=>{
      await count(2);assert.ok(await button('粘贴副本').isEnabled());
      await paste();await count(4);
      assert.equal(requests.length,4);
      assert.equal(requests[2].expectedRevision,requests[3].expectedRevision);
      assert.notEqual(requests[2].requestId,requests[3].requestId);
      await button('撤销').click();await count(2);await button('重做').click();await count(4);
      const w=await download(ctx,'重试后');
      assert.deepEqual(w.records.map(r=>r.fields.name).sort(),[root,root,child,child].sort());
      const nodes=config(w).nodeDisplays;
      assert.equal(nodes.length,4);
      const parents=nodes.filter(n=>!n.mailuoParentDisplayId);
      assert.equal(parents.length,2);
      for(const parent of parents)assert.equal(nodes.filter(n=>n.mailuoParentDisplayId===parent.id).length,1);
      await button('关闭项目文件').click();
    });
    const search=page.getByLabel('搜索知识对象');
    await select(root);await button('复制副本').click();
    await hold('粘贴副本',()=>button('粘贴副本').click(),async()=>{
      await search.click();assert.ok(await search.evaluate(el=>document.activeElement===el));
    },4,false);
    await step('粘贴完成后保留用户主动移到搜索框的焦点',async()=>{
      await settle(page);
      assert.ok(await search.evaluate(el=>document.activeElement===el));
      await page.keyboard.insertText('天气');assert.equal(await search.inputValue(),'天气');
      assert.equal(requests.length,7);
    });
  }finally{page.off('request',capture);await page.unrouteAll({behavior:'wait'});}
}
