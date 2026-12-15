// node tests/browser/journeys/run.mjs outlinereplay /absolute/evidence 1440
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download} from '../authoring/files.mjs';

const outline='周末读书\n  查找资料\n    整理摘录\n  线索问题\n后续计划\n  记录来源';
const expected=[['周末读书',null],['查找资料',0],['整理摘录',1],['线索问题',0],['后续计划',null],['记录来源',4]];

export async function run(ctx){
  const {page,button,step,dir}=ctx;
  const dialog=page.getByRole('dialog',{name:'添加大纲',exact:true});
  const text=dialog.getByRole('textbox',{name:'大纲内容',exact:true});
  const recover=button('重新读取项目',dialog),path='**/commit',calls=[],receipts=[];
  const collect=request=>{if(new URL(request.url()).pathname.endsWith('/commit'))calls.push(request.postDataJSON());};
  async function save(name){const w=await download(ctx,name);await button('关闭项目文件').click();return w;}
  function check(w){
    const nodes=config(w).nodeDisplays,records=new Map(w.records.map(record=>[record.id,record]));
    assert.equal(w.records.length,expected.length);assert.equal(nodes.length,expected.length);
    assert.equal(new Set(nodes.map(node=>node.id)).size,expected.length);
    assert.equal(new Set(nodes.map(node=>node.entityId)).size,expected.length);
    assert.deepEqual(nodes.map(node=>records.get(node.entityId)?.fields.name),expected.map(([name])=>name));
    for(const [i,[name,parent]] of expected.entries())
      assert.equal(nodes[i].mailuoParentDisplayId,parent===null?undefined:nodes[parent].id,name+' 的上级');
    assert.deepEqual(w.relations,[]);assert.deepEqual(config(w).relationDisplays,[]);
    assert.deepEqual(config(w).transitions??[],[]);
  }
  let blank,after,firstStatus;
  await step('首页新建空项目并保存对照',async()=>{
    await button('新建项目').click();await button('从大纲建图').waitFor();
    blank=await save('空白对照');assert.equal(blank.records.length,0);
  });
  page.on('request',collect);
  try{
    await step('粘贴整份大纲，服务提交成功后丢弃回复',async()=>{
      await button('从大纲建图').click();await text.fill(outline);await text.focus();
      await page.keyboard.press('Control+a');await page.keyboard.press('Control+x');
      assert.equal(await text.inputValue(),'');await page.keyboard.press('Control+v');
      assert.equal(await text.inputValue(),outline);
      await page.route(path,async route=>{
        const response=await route.fetch();firstStatus=response.status();
        receipts.push((await response.json()).receipt);await route.abort('failed');
      },{times:1});
      await button('添加',dialog).click();await recover.waitFor();
      await dialog.getByRole('alert').filter({hasText:'操作结果尚未确认'}).waitFor();
      assert.equal(firstStatus,200);assert.equal(calls.length,1);assert.equal(receipts[0].replayed,false);
      assert.equal(receipts[0].requestId,calls[0].requestId);
      assert.equal(calls[0].action.kind,'edit');
      assert.equal(calls[0].action.operations[0].type,'topic.outline');
      assert.equal(await text.inputValue(),outline);assert.equal(await text.isEditable(),false);
      assert.equal(await button('添加',dialog).count(),0);
    });
    await step('在保留草稿的弹窗重读，同一请求返回重放回执且只建一份',async()=>{
      assert.equal(await text.inputValue(),outline);assert.ok(await dialog.isVisible());
      const [reply]=await Promise.all([page.waitForResponse(path),recover.click()]);
      assert.equal(reply.status(),200);
      receipts.push((await reply.json()).receipt);
      assert.equal(calls.length,2);assert.deepEqual(calls[1],calls[0]);
      assert.deepEqual(receipts[1],{...receipts[0],replayed:true});
      await dialog.waitFor({state:'hidden'});
      await page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name:'周末读书',exact:true}).waitFor();
      after=await save('重读后');check(after);
    });
    await step('一次撤销整份大纲，下载确认回到空项目',async()=>{
      await button('撤销').click();await button('从大纲建图').waitFor();
      assert.deepEqual(await save('撤销后'),blank);assert.equal(calls.at(-1).action.kind,'undo');
    });
    await step('一次重做整份大纲，下载确认没有重复',async()=>{
      await button('重做').click();
      await page.locator('main .spatial-label-text').filter({hasText:'周末读书'}).first().waitFor();
      const redone=await save('重做后');check(redone);assert.deepEqual(redone,after);
      assert.equal(calls.at(-1).action.kind,'redo');assert.equal(calls.length,4);
    });
  }finally{
    page.off('request',collect);await page.unroute(path);
    await writeFile(join(dir,'history.json'),JSON.stringify({firstStatus,calls,receipts},null,2));
  }
}
