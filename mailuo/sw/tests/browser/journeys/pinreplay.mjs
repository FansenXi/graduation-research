// node tests/browser/journeys/run.mjs pinreplay /absolute/evidence 1440
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button,dir}=ctx,{center,heading,panel,count}=readingMap(ctx);
  const other='口述资料',parent='书信资料',child='查找原信';
  const draft='先核对采访录音。',later='已经找到采访提纲。',note='向档案馆索取原信扫描件。';
  const pinned=title=>page.getByRole('region',{name:'锁定编辑 · '+title,exact:true});
  const peer=pinned(other),writer=pinned(parent);
  const body=host=>host.getByRole('textbox',{name:'主题笔记',exact:true});
  const retry=button('重试并核对保存',writer),undo=button('撤销');
  const path='**/commit',calls=[],receipts=[];
  const collect=request=>{if(new URL(request.url()).pathname.endsWith('/commit'))calls.push(request.postDataJSON());};
  async function copy(name){
    const w=await download(ctx,name);await button('关闭项目文件').click();return w;
  }
  let before,original,anchor,undoDisabled,created;
  await step('从首页新建两个独立主题，下载原始项目',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲',exact:true});
    await dialog.getByLabel('大纲内容').fill(other+'\n'+parent);
    await button('添加',dialog).click();await heading(other).waitFor();await count(2);
    before=await copy('原始项目');
    assert.equal(await undo.isEnabled(),true);
    assert.deepEqual(before.records.map(r=>r.fields.name),[other,parent]);
    original=before.records[0];anchor=config(before).nodeDisplays.find(n=>n.entityId===before.records[1].id);
  });
  await step('锁定口述资料并保留未保存的笔记，再锁定书信资料，提炼子主题',async()=>{
    await button('固定窗口',panel).click();await body(peer).fill(draft);
    await button('收起窗口',peer).click();
    await settle(page);await page.mouse.click(...await center(parent));await heading(parent).waitFor();
    await button('固定窗口',panel).click();await button('提炼子主题',writer).click();
    await writer.getByLabel('主题名称').fill(child);await body(writer).fill(note);
    await button('显示锁定窗口 · '+other).click();
    assert.equal(await body(peer).inputValue(),draft);
  });
  page.on('request',collect);
  try{
    await step('服务创建子主题后，另一个客户端更新口述资料，截断首次创建的成功回执',async()=>{
      await page.route(path,async route=>{
        const result=await route.fetch();
        receipts.push((await result.json()).receipt);
        const next=route.request().postDataJSON();
        next.requestId=randomUUID();next.expectedRevision=receipts[0].committedRevision;
        next.action={kind:'edit',operations:[{type:'record.upsert',expectedRevision:original.revision,
          value:{...original,mailuoNote:later}}]};
        const update=await route.fetch({postData:next});
        receipts.push((await update.json()).receipt);
        await route.abort('failed');
      },{times:1});
      await button('创建子主题',writer).click();await retry.waitFor();
      assert.equal(calls.length,1);assert.equal(receipts[0].replayed,false);
      assert.equal(receipts[0].requestId,calls[0].requestId);
      const [op]=calls[0].action.operations;
      assert.equal(op.type,'topic.edit');assert.equal(op.action,'child');assert.equal(op.displayId,anchor.id);
      assert.equal(receipts[1].committedRevision,receipts[0].committedRevision+1);
      assert.equal(await body(writer).isEditable(),false);
      assert.equal(await body(writer).inputValue(),note);
      assert.equal(await body(peer).inputValue(),draft);
      undoDisabled=await undo.isDisabled();
    });
    await step('确认待核对期间不能撤销，原请求重放成功后关闭创建窗口，保留另一份草稿',async()=>{
      const [reply]=await Promise.all([page.waitForResponse(path),retry.click()]);
      receipts.push((await reply.json()).receipt);
      assert.deepEqual(receipts[2],{...receipts[0],replayed:true});
      assert.equal(calls.length,2);assert.deepEqual(calls[1],calls[0]);
      await retry.waitFor({state:'hidden'});
      assert.deepEqual({undoDisabled,writerClosed:await writer.isHidden()},{undoDisabled:true,writerClosed:true});
      assert.equal(await body(peer).inputValue(),draft);
      assert.equal(await button('保存笔记',peer).isDisabled(),true);
    });
    await step('明确放弃口述资料的本地草稿，下载核对远端修改、唯一子主题和上级',async()=>{
      await button('关闭',peer).click();await button('放弃修改',peer).click();
      const after=await copy('核对后'),op=calls[0].action.operations[0];
      created=structuredClone(before);
      created.records.push({...original,id:op.recordId,fields:{name:child},revision:1,mailuoNote:note});
      // The first child of an independent automatic root takes the right side.
      config(created).nodeDisplays.push({id:op.nodeId,entityId:op.recordId,layerId:anchor.layerId,
        mailuoParentDisplayId:anchor.id,mailuoTopicSide:'right'});
      const expected=structuredClone(created);
      expected.records[0].mailuoNote=later;expected.records[0].revision++;
      assert.deepEqual(after,expected);
      assert.equal(calls.length,2);
    });
    await step('分别撤销另一处更新和创建子主题，核对项目完整恢复',async()=>{
      for(let i=0;i<2;i++){
        await undo.click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
        const w=await copy('撤销'+(i+1));
        assert.deepEqual(w,i===0?created:before);
        assert.equal(calls.at(-1).action.kind,'undo');
      }
    });
  }finally{
    page.off('request',collect);await page.unrouteAll({behavior:'wait'});
    await writeFile(join(dir,'history.json'),JSON.stringify({calls,receipts,undoDisabled},null,2));
  }
}
