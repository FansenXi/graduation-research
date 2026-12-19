import {chooseCommand} from '../authoring/menus.mjs';
// A schema imported through the visible editor supplies a real enum control.
import assert from 'node:assert/strict';
import {constants,copyFile,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download} from '../authoring/files.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx,measure=edgeResponse(ctx);
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url),copy=join(dir,'枚举字段副本.mlproj');
  await copyFile(source,copy,constants.COPYFILE_EXCL);const bytes=await readFile(copy);
  const schema={title:'观测簿',type:'object',required:['name'],properties:{
    name:{title:'簿名',type:'string'},state:{title:'校对',type:'string',enum:['待校','已校'],default:'待校'}
  }};
  const schemaFile=join(dir,'观测簿类型.json');await writeFile(schemaFile,JSON.stringify(schema,null,2),{flag:'wx'});
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  await openProject(copy);let before;
  await step('从类型面板导入含枚举的观测簿类型',async()=>{
    await chooseCommand(button,'记录','记录与关系类型');const input=page.getByLabel('选择 JSON Schema 文件',{exact:true});
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),input.click()]);await chooser.setFiles(schemaFile);
    await button('发布导入类型').click();await page.getByRole('status').filter({hasText:'已导入记录类型'}).waitFor();
    const type=page.getByRole('combobox',{name:'记录类型',exact:true});assert.equal(await type.locator('option:checked').innerText(),'观测簿');
  });
  await step('在现有图层创建待校的观测簿',async()=>{
    await page.getByLabel('簿名 *',{exact:true}).fill('Observation');const state=page.locator('#field-state');
    if(await state.inputValue()!=='待校'){
      await state.click();await page.keyboard.press('Escape');await page.keyboard.press('Home');await page.keyboard.press('ArrowDown');
    }
    assert.equal(await state.inputValue(),'待校');await button('创建新记录').click();
    await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();await button('关闭编辑面板').click();
    before=await save('枚举编辑前');
    const record=before.records.find(item=>item.fields.name==='Observation');assert.ok(record);assert.equal(record.fields.state,'待校');
  });
  await step('重新打开记录，选择已校',async()=>{
    const list=page.getByRole('region',{name:'「通信」的节点和关系'});
    if(!await list.isVisible())await button('展开「通信」的内容').click();
    await list.getByRole('button',{name:/^Observation/}).first().click();
    await button('编辑记录',page.getByRole('region',{name:'选中节点操作'})).click();
    const state=page.locator('#field-state');assert.equal(await state.inputValue(),'待校');await state.click();await page.keyboard.press('Escape');
    const shown={kind:'value',selector:'#field-state',value:'已校'};
    await measure(state,{name:'记录字段 · 枚举',event:'keydown',key:'End',feedback:shown,feedbackName:'selected-value',
      complete:{all:[shown,{kind:'button',label:'下载副本',enabled:true},{kind:'request',operations:['commit','commit-field-intent']}]}},
      ()=>page.keyboard.press('End'));
  });
  await step('下载并核对枚举值及其他数据',async()=>{
    await button('关闭编辑面板').click();const after=await save('枚举编辑后');
    const record=before.records.find(item=>item.fields.name==='Observation'),actual=after.records.find(item=>item.id===record.id);
    const expected=structuredClone(before),changed=expected.records.find(item=>item.id===record.id);
    assert.ok(actual.revision>(record.revision??0));changed.revision=actual.revision;changed.fields.state='已校';assert.deepEqual(after,expected);
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
  });
}
