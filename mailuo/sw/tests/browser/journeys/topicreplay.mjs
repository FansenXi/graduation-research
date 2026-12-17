import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

// Lose the successful reply to an ordinary, non-preview history action.
// A dialog must not strand the only recovery control behind its backdrop.
export async function run(ctx,{peerEdit=false}={}){
  const {page,step,button,dir}=ctx,{heading,center,count}=readingMap(ctx);
  const root='图书编排',child='核对题名与插图';
  const dialog=page.getByRole('dialog',{name:'添加子主题'});
  const input=page.getByLabel('主题名称',{exact:true});
  const recover=button('重新读取项目',dialog);
  const path='**/commit',calls=[],receipts=[];
  const collect=r=>{if(new URL(r.url()).pathname.endsWith('/commit'))calls.push(r.postDataJSON());};
  const save=async name=>{
    const w=await download(ctx,name);await button('关闭项目文件').click();return w;
  };
  let before,after;
  await step('创建空白项目和主主题，保存原始文件',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const name=page.getByLabel('名称',{exact:true});
    await name.fill(root);await name.press('Enter');
    await count(1);await button('关闭编辑面板').click();
    before=await save('只有主主题');
    await settle(page);await page.mouse.click(...await center(root));await heading(root).waitFor();
  });
  page.on('request',collect);
  try{
    if(peerEdit){
      const other='书目索引',removed=peerEdit==='remove';
      await step('添加子主题，请求在到达服务前中断',async()=>{
        await page.route(path,r=>r.abort('failed'),{times:1});
        await page.keyboard.press('Tab');await input.fill(child);await input.press('Enter');
        await recover.waitFor();assert.equal(calls.length,1);assert.equal(await input.isEditable(),false);
      });
      await step(removed?'第二个窗口从首页打开同一项目，撤销首个节点':'第二个窗口从首页打开同一项目，添加另一条记录',async()=>{
        const peer=await page.context().browser().newPage({viewport:page.viewportSize(),locale:'zh-CN'});peer.setDefaultTimeout(10000);
        try{
          await peer.goto(new URL('/',page.url()).href);
          await peer.getByRole('link',{name:'打开项目'+root,exact:true}).click();
          const otherMap=readingMap({...ctx,page:peer});
          await otherMap.count(1);await settle(peer);
          if(removed){
            await button('撤销',peer).click();await button('新建节点',peer).waitFor();
          }else{
            await peer.mouse.click(...await otherMap.center(root));await otherMap.heading(root).waitFor();
            await button('添加同级主题',peer).click();
            const name=peer.getByLabel('主题名称',{exact:true});
            await name.fill(other);await name.press('Enter');
            await otherMap.heading(other).waitFor();await otherMap.count(2);
          }
          await peer.screenshot({path:join(dir,'另一个窗口.png')});
        }finally{await peer.close();}
      });
      await step('核对未提交，保留原话且不自动重试',async()=>{
        const [reply]=await Promise.all([page.waitForResponse(path),recover.click()]);
        receipts.push(await reply.json());
        assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
        assert.equal(reply.status(),409);
        assert.equal(receipts[0].code,'history-not-committed');
        if(removed){
          await dialog.getByText(/原主题已变化/).waitFor();
          assert.equal(await input.inputValue(),child);
          assert.equal(await input.isEditable(),false);
          assert.equal(await button('添加',dialog).count(),0);
          await input.press('Control+a');await input.press('Enter');assert.equal(calls.length,2);
          return;
        }
        await dialog.getByText(/操作未提交/).waitFor();
        assert.equal(await input.inputValue(),child);assert.equal(await input.isEditable(),true);
        await count(2);
      });
      if(removed){
        await step('手动关闭后仍为空项目，重做只恢复主主题',async()=>{
          await button('关闭',dialog).click();await button('新建节点').waitFor();
          await button('重做').click();await count(1);assert.deepEqual(await save('恢复主主题'),before);
          assert.equal(calls.length,3);assert.equal(calls[2].action.kind,'redo');
        });
        return;
      }
      await step('手动修改题名后再添加，保留另一窗口的工作',async()=>{
        await input.fill(child+'稿');await button('添加',dialog).click();
        await heading(child+'稿').waitFor();await count(3);
        assert.equal(calls.length,3);assert.notEqual(calls[2].requestId,calls[1].requestId);
        assert.equal(calls[2].expectedRevision,calls[1].expectedRevision+1);
        const written=await save('确认添加');
        assert.deepEqual(written.records.map(r=>r.fields.name).sort(),[root,other,child+'稿'].sort());
        assert.equal(config(written).nodeDisplays.find(n=>n.mailuoParentDisplayId).mailuoParentDisplayId,config(before).nodeDisplays[0].id);
      });
      await step('一次撤销只移除最后手动提交的子主题',async()=>{
        await button('撤销').click();await count(2);
        assert.deepEqual((await save('撤销后')).records.map(r=>r.fields.name).sort(),[root,other].sort());
      });
      return;
    }
    await step('按 Tab 添加子主题，服务已写入但回复丢失',async()=>{
      await page.route(path,async route=>{
        const response=await route.fetch();
        receipts.push((await response.json()).receipt);
        await route.abort('failed');
      },{times:1});
      await page.keyboard.press('Tab');await input.fill(child);await input.press('Enter');
      await page.getByText(/操作结果尚未确认/).first().waitFor();
      assert.equal(calls.length,1);assert.equal(receipts[0].replayed,false);
      assert.equal(receipts[0].requestId,calls[0].requestId);
    });
    await step('核对时连接再次中断，按回车和 Esc 不重复提交或丢失输入',async()=>{
      const hold=Promise.withResolvers();
      await page.route(path,async route=>{await hold.promise;await route.abort('failed');},{times:1});
      try{
        await Promise.all([page.waitForRequest(path),recover.click()]);
        await button('正在核对…',dialog).waitFor();
        await page.keyboard.press('Enter');await page.keyboard.press('Escape');
        assert.ok(await dialog.isVisible());assert.equal(calls.length,2);
        assert.deepEqual(calls[1],calls[0]);
      }finally{hold.resolve();}
      await recover.waitFor();
      assert.equal(await input.isEditable(),false);assert.equal(await input.inputValue(),child);
      assert.equal(await button('添加',dialog).count(),0);
    });
    await step('直接点击重新读取项目，核对同一请求只产生一个子主题',async()=>{
      const [reply]=await Promise.all([page.waitForResponse(path),recover.click()]);
      receipts.push((await reply.json()).receipt);
      assert.equal(calls.length,3);assert.deepEqual(calls[2],calls[0]);
      assert.deepEqual(receipts[1],{...receipts[0],replayed:true});
      await dialog.waitFor({state:'hidden'});await count(2);
      await heading(child).waitFor();
      await page.waitForFunction(()=>document.activeElement?.tagName==='CANVAS');
      after=await save('恢复后');
      assert.deepEqual(after.records.map(r=>r.fields.name).sort(),[root,child].sort());
      const displays=config(after).nodeDisplays;
      assert.equal(displays.length,2);
      assert.equal(displays.find(n=>n.mailuoParentDisplayId).mailuoParentDisplayId,config(before).nodeDisplays[0].id);
    });
    for(const action of ['撤销','重做'])await step('一次'+action+'核对完整项目',async()=>{
      await button(action).click();
      await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
      await count(action==='撤销'?1:2);
      assert.deepEqual(await save(action+'后'),action==='撤销'?before:after);
      assert.equal(calls.at(-1).action.kind,action==='撤销'?'undo':'redo');
    });
  }finally{
    page.off('request',collect);await page.unrouteAll({behavior:'wait'});
    await writeFile(join(dir,'history.json'),JSON.stringify({calls,receipts},null,2));
  }
}
