// The first root is created through the ordinary form, not canvas placement.
import assert from 'node:assert/strict';
import {config,download} from '../authoring/files.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx){
  const {page,button,step}=ctx,measure=edgeResponse(ctx),name='Root';
  const save=async label=>{const result=await download(ctx,label);await button('关闭项目文件').click();return result;};
  let before;
  await step('从首页新建空项目，下载初始内容',async()=>{
    await button('新建项目').click();await button('新建节点').waitFor();
    before=await save('空项目');assert.equal(before.records.length,0);assert.equal(before.relations.length,0);
  });
  await step('打开新建节点表单',async()=>{
    const open=button('新建节点');
    await measure(open,{name:'首个节点 · 打开表单',event:'click',
      complete:{kind:'visible',selector:'input[placeholder="未命名节点"]'}},()=>open.click());
  });
  await step('输入根节点名称，测量最后一键的草稿回显',async()=>{
    const field=page.getByLabel('名称',{exact:true});await field.click();await page.keyboard.type('Roo');
    await measure(field,{name:'首个节点 · 名称键入',event:'keydown',key:'t',
      complete:{kind:'triggerValue',value:name}},()=>page.keyboard.press('t'));
  });
  let after;
  await step('创建根节点，核对完整画布与下载',async()=>{
    const create=button('创建新记录');
    await measure(create,{name:'首个节点 · 创建',event:'click',complete:{all:[
      {kind:'button',label:'下载副本',enabled:true},{kind:'scene',count:1,names:[name],readableNames:true,newFrame:true,newProjection:true}
    ]}},()=>create.click());
    await button('关闭编辑面板').click();after=await save('首个节点');
    assert.equal(after.records.length,1);assert.equal(after.records[0].fields.name,name);
    assert.equal(after.relations.length,0);assert.equal(config(after).nodeDisplays.length,1);
    const display=config(after).nodeDisplays[0];assert.equal(display.entityId,after.records[0].id);
    assert.ok(config(after).layers.some(layer=>layer.id===display.layerId));
    assert.equal(after.schema.recordTypes.length,before.schema.recordTypes.length+1);
    const type=after.schema.recordTypes.find(item=>item.id===after.records[0].typeId);
    assert.equal(type.label,'默认空类型');assert.deepEqual(type.fields,[{id:'name',label:'名称',dataType:'string'}]);
    assert.deepEqual(after.schema.relationTypes,before.schema.relationTypes);
    for(const key of ['sources','sourceVersions','citations'])assert.deepEqual(after[key],before[key],key);
  });
  await step('撤销并重做根节点，下载复核',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const undone=await save('撤销首个节点');assert.equal(undone.records.length,0);
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.deepEqual(await save('重做首个节点'),after);
  });
}
