import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';

// This material is a synthetic cataloguing exercise, separate from the supplied historical sources.
export async function run({page,button,step,dir,openProject}){
  page.setDefaultTimeout(60000);
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(file),{workspace:base}=await decodeProject(bytes);
  const practice=join(dir,'专题练习.mlproj'),copy=join(dir,'研究专题.mlproj');
  await writeFile(practice,bytes,{flag:'wx'});
  const title='皇家学会：《原理》手稿与初版';
  const label=name=>page.getByLabel(name,{exact:true});
  const topic='练习 · 彗星预言',updated='练习 · 彗星与引力';
  const unit='参与者',names=['艾萨克·牛顿','埃德蒙·哈雷'];
  const subject=page.getByRole('combobox',{name:'专题',exact:true});
  await openProject(practice);
  await step('新建练习专题，选取既有馆藏资料作为专题来源',async()=>{
    await chooseCommand(button,'资料','研究语境');
    await button('新建专题').click();
    await label('专题名称').fill(topic);
    await label('专题范围').fill('按人物整理两条阅读线索，仅用于录入练习。');
    await page.getByRole('listbox',{name:'专题来源'}).selectOption({label:title});
  });
  await step('添加研究单元，引用牛顿与哈雷，建立阅读路径',async()=>{
    await button('添加研究单元').click();
    await page.getByRole('textbox',{name:'研究单元 1',exact:true}).fill(unit);
    for(const name of names)await page.getByRole('combobox',{name:'研究单元 1 的成员'}).selectOption({label:name});
    await button('添加阅读路径').click();
    await label('路径名称').fill('人物索引');
    await page.getByRole('combobox',{name:'添加阅读单元'}).selectOption({label:unit});
    await button('保存专题').click();
    const alert=page.getByRole('alert');
    const option=subject.locator('option:checked').filter({hasText:topic});
    await option.or(alert).first().waitFor({state:'attached'});
    assert.deepEqual(await alert.allTextContents(),[],'新建专题不应该使原有专题发生版本冲突');
    assert.equal(await option.count(),1);
  });
  await step('在已保存的专题中改名，核对专题列表同步更新',async()=>{
    await button('编辑专题').click();
    await label('专题名称').fill(updated);
    await label('专题名称').blur();
    await subject.locator('option:checked').filter({hasText:updated}).waitFor({state:'attached'});
    await button('关闭编辑面板').click();
  });
  await step('下载副本，核对新专题、成员、来源及既有材料',async()=>{
    const [download]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
    await download.saveAs(copy);
    const {workspace:w}=await decodeProject(await readFile(copy));
    for(const key of ['records','relations','views','sources','sourceVersions','citations'])assert.deepEqual(w[key],base[key],key);
    assert.equal(w.contexts.length,base.contexts.length+1);
    assert.deepEqual(w.contexts.slice(0,-1),base.contexts);
    const study=w.contexts.at(-1),source=base.sources.find(source=>source.title===title);
    assert.equal(study.context.label,updated);
    assert.deepEqual(study.context.sourceIds,[source.id]);
    assert.equal(study.sections[0].label,unit);
    assert.deepEqual(study.memberships.map(m=>m.subject.id),names.map(name=>base.records.find(r=>r.fields.name===name).id));
    assert.equal(study.paths[0].steps[0].sectionId,study.sections[0].id);
    assert.deepEqual(await readFile(file),bytes);
    assert.deepEqual(await readFile(practice),bytes);
    await button('关闭项目文件').click();
  });
  await step('从工作区返回首页，保留原会话',async()=>{
    await button('返回工作区首页').click();
    await button('返回首页',page.getByRole('dialog',{name:'未保存的修改'})).click();
    await button('新建项目').waitFor();
  });
  await openProject(copy);
  await step('再次进入专题，复查来源、成员和路径',async()=>{
    await chooseCommand(button,'资料','研究语境');
    await subject.selectOption({label:updated});
    await button('编辑专题').click();
    assert.equal(await label('专题名称').inputValue(),updated);
    assert.equal(await label('路径名称').inputValue(),'人物索引');
    const selected=page.getByRole('listbox',{name:'专题来源'}).locator('option:checked');
    assert.deepEqual(await selected.allTextContents(),[title]);
    for(const name of names)await page.getByRole('checkbox',{name:'作为研究活动 · '+name}).waitFor();
  });
}
