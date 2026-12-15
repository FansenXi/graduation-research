// Create a typed record in an existing layer through its sidebar menu.
import assert from 'node:assert/strict';
import {constants,copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download} from '../authoring/files.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx,measure=edgeResponse(ctx),name='Mira';
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url),copy=join(dir,'通信项目副本.mlproj');
  await copyFile(source,copy,constants.COPYFILE_EXCL);const bytes=await readFile(copy);
  const save=async label=>{const result=await download(ctx,label);await button('关闭项目文件').click();return result;};
  const layer=page.getByRole('region',{name:'「通信」的节点和关系'});
  await openProject(copy);
  let before,after,firstGeometryMs;
  await step('下载两层原始项目并展开通信层',async()=>{
    before=await save('创建前');await button('展开「通信」的内容').click();
    await layer.getByText('节点 · 2',{exact:true}).waitFor();
  });
  await step('从通信层菜单打开新建对象表单',async()=>{
    await button('「通信」的更多操作').click();const open=page.getByRole('menuitem',{name:'在此层新建对象',exact:true});
    await measure(open,{name:'图层对象 · 打开表单',event:'click',complete:{all:[
      {kind:'text',selector:'[role="status"]',text:'目标图层：通信'},
      {kind:'visible',selector:'select'}]}},()=>open.click());
    const type=page.getByRole('combobox',{name:'记录类型',exact:true});
    const labels=await type.locator('option:enabled').allTextContents(),index=labels.indexOf('人物');assert.ok(index>=0);
    await type.click();await page.keyboard.press('Home');for(let i=0;i<index;i++)await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');assert.equal(await type.locator('option:checked').innerText(),'人物');
  });
  await step('填写人物名称，测量最后一键',async()=>{
    const field=page.getByRole('textbox',{name:'name *',exact:true});await field.click();await page.keyboard.type('Mir');
    await measure(field,{name:'图层对象 · 名称键入',event:'keydown',key:'a',
      complete:{kind:'triggerValue',value:name}},()=>page.keyboard.press('a'));
  });
  await step('创建人物并检查图层与可编辑表单',async()=>{
    const create=button('创建新记录');
    const sample=await measure(create,{name:'图层对象 · 创建',event:'click',complete:{all:[
      {kind:'text',selector:'[aria-label="「通信」的节点和关系"]',text:'节点 · 3'},
      {kind:'text',selector:'[aria-label="「通信」的节点和关系"]',text:name},
      {kind:'value',selector:'#field-name',value:name},
      {kind:'button',label:'下载副本',enabled:true},{kind:'scene',count:5,newFrame:true,newProjection:true}
    ]},observation:{kind:'scene',count:5,names:[name],readableNames:true,newFrame:true,newProjection:true},observeForMs:1500},()=>create.click());
    firstGeometryMs=sample.observationMs??null;
  });
  await step('适配视图后检查画布中的新人物并下载',async()=>{
    await button('关闭编辑面板').click();const fit=button('适配视图');
    const readable={kind:'scene',count:5,names:[name],readableNames:true,newFrame:true};
    const fitted=await measure(fit,{name:'图层对象 · 适配视图',event:'click',feedback:readable,feedbackName:'readable-node',
      complete:{...readable,stable:true}},()=>fit.click());
    assert.equal(fitted.feedback.ms,fitted.resultMs,'编辑器适配后第一个可读帧仍在移动');
    after=await save('创建后');
    const added=after.records.find(record=>record.fields.name===name),layerId=config(before).layers.find(item=>item.name==='通信').id;
    assert.ok(added);assert.equal(added.typeId,'fixture.person');assert.equal(after.records.length,before.records.length+1);
    const displays=config(after).nodeDisplays.filter(item=>item.entityId===added.id);assert.equal(displays.length,1);assert.equal(displays[0].layerId,layerId);
    assert.deepEqual(after.records.filter(record=>record.id!==added.id),before.records);
    const expected=structuredClone(before);config(expected).nodeDisplays.push(displays[0]);expected.records.push(added);
    assert.deepEqual(after,expected);
  });
  await step('撤销并重做图层中的新对象',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();assert.deepEqual(await save('撤销创建'),before);
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();assert.deepEqual(await save('重做创建'),after);
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
  });
  await step('检查新建后无需适配即可看到完整对象名称',async()=>{
    assert.notEqual(firstGeometryMs,null,'创建后未在画布内观察到新对象的可读名称和几何');
  });
}
