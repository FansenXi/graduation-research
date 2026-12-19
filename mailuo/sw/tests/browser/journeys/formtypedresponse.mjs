import {chooseCommand} from '../authoring/menus.mjs';
// Exercise the ordinary number and boolean controls on an existing record.
// The extra fields are authored through the visible type migration first.
import assert from 'node:assert/strict';
import {constants,copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download} from '../authoring/files.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx,measure=edgeResponse(ctx);
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url),copy=join(dir,'字段类型副本.mlproj');
  await copyFile(source,copy,constants.COPYFILE_EXCL);const bytes=await readFile(copy);
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  const committed={kind:'request',operations:['commit','commit-field-intent']},ready={kind:'button',label:'下载副本',enabled:true};
  await openProject(copy);let before,after;
  await step('为人物类型添加数字与是非字段',async()=>{
    await chooseCommand(button,'记录','记录与关系类型');const type=page.getByLabel('记录类型操作');await type.click();await page.keyboard.press('End');await page.keyboard.press('Enter');
    assert.equal(await type.locator('option:checked').innerText(),'修改「人物」');
    for(const [index,label,arrows] of [[2,'评估分',2],[3,'已核对',3]]){
      await button('添加记录字段').click();await page.getByLabel('字段 '+index+' 名称',{exact:true}).fill(label);
      const kind=page.getByRole('group',{name:'字段 '+index,exact:true}).getByRole('combobox');await kind.click();await page.keyboard.press('Home');
      for(let i=0;i<arrows;i++)await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
      assert.equal(await kind.locator('option:checked').innerText(),index===2?'数字':'是／否');
    }
    await button('执行类型迁移').click();await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    await button('关闭编辑面板').click();before=await save('字段编辑前');
  });
  await step('选择叶宁并打开记录字段',async()=>{
    await button('展开「通信」的内容').click();
    await page.getByRole('region',{name:'「通信」的节点和关系'}).getByRole('button',{name:/^叶宁/}).first().click();
    await button('编辑记录',page.getByRole('region',{name:'选中节点操作'})).click();
  });
  await step('输入数字字段并等待写入',async()=>{
    const input=page.getByLabel('评估分',{exact:true});assert.equal(await input.inputValue(),'');await input.click();
    const shown={kind:'triggerValue',value:'7'};
    await measure(input,{name:'记录字段 · 数字',event:'keydown',key:'7',feedback:shown,feedbackName:'input-value',
      complete:{all:[shown,ready,committed]}},()=>page.keyboard.press('7'));
    await input.press('Tab');
  });
  await step('选择是非字段并等待写入',async()=>{
    const input=page.locator('label.field').filter({hasText:'已核对'}).getByRole('combobox'),id=await input.getAttribute('id');assert.ok(id);await input.click();await page.keyboard.press('Escape');
    const shown={kind:'value',selector:'select[id="'+id+'"]',value:'true'};
    await measure(input,{name:'记录字段 · 是非',event:'keydown',key:'ArrowDown',feedback:shown,feedbackName:'selected-value',
      complete:{all:[shown,ready,committed]}},()=>page.keyboard.press('ArrowDown'));
    assert.equal(await input.inputValue(),'true');
  });
  await step('下载并核对数字、布尔值及其余内容',async()=>{
    await button('关闭编辑面板').click();after=await save('字段编辑后');
    const record=before.records.find(item=>item.fields.name==='叶宁'),actual=after.records.find(item=>item.id===record.id);
    const type=before.schema.recordTypes.find(item=>item.id===record.typeId),number=type.fields.find(item=>item.label==='评估分'),flag=type.fields.find(item=>item.label==='已核对');
    assert.equal(number.dataType,'number');assert.equal(flag.dataType,'boolean');assert.ok(actual.revision>(record.revision??0));
    const expected=structuredClone(before),changed=expected.records.find(item=>item.id===record.id);
    changed.fields[number.id]=7;changed.fields[flag.id]=true;changed.revision=actual.revision;assert.deepEqual(after,expected);
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
  });
}
