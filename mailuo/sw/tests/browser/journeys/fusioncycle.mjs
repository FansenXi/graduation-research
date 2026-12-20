import assert from 'node:assert/strict';
import {constants,copyFile,readFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {semanticInspector} from './semantic-inspector.mjs';

export async function run({page,button,dir,openProject,step}){
  page.setDefaultTimeout(40000);
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const input=join(dir,'同名人物核对.mlproj');
  await copyFile(source,input,constants.COPYFILE_EXCL);
  const bytes=await readFile(input),{workspace:baseline}=await decodeProject(bytes);
  const original=baseline.records.find(r=>r.fields.name==='叶宁');
  const letters=page.getByRole('region',{name:'「通信」的节点和关系'});
  const people=page.getByRole('region',{name:'「人物」的节点和关系'});
  const names=letters.getByRole('button',{name:/^叶宁/});
  const likely=page.getByRole('button',{name:/^可能相似：叶宁/});
  const panel=page.getByRole('complementary',{name:'比较与融合对象'});
  const preview=panel.getByRole('region',{name:'融合预览'});
  const overview=panel.getByRole('group',{name:'名称',exact:true});
  const position=panel.getByLabel('使用的位置');
  async function checkComparison(host){
    const text=await host.innerText();
    assert.doesNotMatch(text,/未命名字段|人物 · 通信 · 人物/);
    assert.match(text,/1 条关系 · 3 项判断/);
    for(const [name,...labels] of [
      ['通信','发信人 A · 叶宁','收信人 陈冬','互寄讲义'],
      ['师生','老师 陈冬','学生 A · 叶宁','讲授天文学'],
      ['共同研究','提议人 A · 叶宁','协作者 陈冬','共同整理笔记']
    ]){
      const detail=await host.getByRole('region',{name,exact:true}).innerText();
      for(const value of [...labels,'来往书信汇编'])assert.ok(detail.includes(host===preview?value.replace('A · ',''):value),detail);
    }
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth),'比较面板不能横向溢出');
  }
  const {badge,checkTeaching}=semanticInspector(page,button);
  const compare=async count=>{
    for(const [name,host] of [['通信',letters],['人物',people]]){
      if(!await host.isVisible())await button('展开「'+name+'」的内容').click();
      await host.getByText('节点 · '+(name==='人物'?2:count),{exact:true}).waitFor();
      await host.getByText('关系 · 1',{exact:true}).waitFor();
    }
    assert.equal(await names.count(),count-1);
    assert.equal(await people.getByRole('button',{name:/^叶宁/}).count(),1);
  };
  async function download(label){
    const file=join(dir,label+'.mlproj');
    const [result]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
    await result.saveAs(file);
    const {workspace}=await decodeProject(await readFile(file));
    assert.deepEqual(workspace.sources,baseline.sources);
    assert.deepEqual(workspace.relations,baseline.relations);
    const before=baseline.views[0].authoredDisplay,after=workspace.views[0].authoredDisplay;
    assert.deepEqual(after.relationDisplays,before.relationDisplays);
    assert.deepEqual(after.nodeDisplays.filter(d=>d.layerId==='layer:people'),before.nodeDisplays.filter(d=>d.layerId==='layer:people'));
    return {file,workspace};
  }
  async function reopen(file){
    await button('项目文件').click();
    const choosing=page.waitForEvent('filechooser');
    await button('打开项目').click();
    const guard=page.getByRole('dialog',{name:'未保存的修改'});
    if(await guard.isVisible())await button('切换并打开',guard).click();
    await (await choosing).setFiles(file);
    await page.getByRole('region',{name:'项目文件'}).getByText(basename(file),{exact:true}).waitFor();
    await button('关闭项目文件').click();
  }

  let separated,duplicate,unmarked,fused;
  await openProject(input);
  await step('核对两个图层，从通信图层新建另一名叶宁',async()=>{
    await compare(2);
    await button('「通信」的更多操作').click();
    await page.getByRole('menuitem',{name:'在此层新建对象'}).click();
    await page.getByRole('combobox',{name:'记录类型',exact:true}).selectOption({label:'人物'});
    await page.getByRole('textbox',{name:'name *',exact:true}).fill('叶宁');
    await button('创建新记录').click();
    await letters.getByText('节点 · 3',{exact:true}).waitFor();
    await button('关闭编辑面板').click();
  });
  await step('选择同名人物，从相似对象建议打开比较',async()=>{
    await compare(3);
    await names.first().click();
    await likely.click();
    await panel.waitFor();
    assert.equal(await panel.getByLabel('保留的对象').inputValue(),original.id);
    assert.ok(await overview.getByRole('radio',{name:/^使用/}).isChecked());
    const first=panel.getByRole('region',{name:'A · 叶宁',exact:true});
    const second=panel.getByRole('region',{name:'B · 叶宁',exact:true});
    assert.match(await first.innerText(),/通信、人物/);
    assert.match(await second.innerText(),/0 条关系/);
    await checkComparison(panel);
  });
  await step('选择保持分开，再点叶宁确认相似提示消失',async()=>{
    await button('保持分开',panel).click();
    await button('取消保持分开',panel).waitFor();
    await button('关闭比较',panel).click();
    await names.first().click();
    await page.getByRole('button',{name:/^共享记录 · \d+ 处$/}).click();
    await button('删除共享记录').waitFor();
    assert.equal(await likely.count(),0);
    separated=await download('保持分开');
    duplicate=separated.workspace.records.find(r=>r.fields.name==='叶宁'&&r.id!==original.id);
    assert.ok(duplicate);
    assert.deepEqual(separated.workspace.mailuoRecordSeparation.pairs,[[original.id,duplicate.id].sort()]);
  });
  await step('重开副本，分别选择同名对象核对分开标记',async()=>{
    await reopen(separated.file);
    await compare(3);
    await names.first().click();
    await page.getByRole('button',{name:/^共享记录 · \d+ 处$/}).click();
    await button('删除共享记录').waitFor();
    assert.equal(await likely.count(),0);
    await names.last().click({modifiers:['Control']});
    await button('比较并融合').click();
    await button('取消保持分开',panel).waitFor();
  });
  await step('取消保持分开，再从相似建议进入比较',async()=>{
    await button('取消保持分开',panel).click();
    await button('保持分开',panel).waitFor();
    await button('关闭比较',panel).click();
    await names.first().click();
    await likely.waitFor();
    unmarked=await download('取消保持分开');
    assert.deepEqual(unmarked.workspace.mailuoRecordSeparation?.pairs??[],[]);
    await likely.click();
  });
  const originalDisplay=baseline.views[0].authoredDisplay.nodeDisplays.find(n=>n.entityId===original.id&&n.layerId==='layer:letters');
  const alternate=unmarked.workspace.views[0].authoredDisplay.nodeDisplays.find(n=>n.entityId===duplicate.id);
  await step('改用另一处位置，预览时核对保留对象与显示来源各自独立',async()=>{
    await position.selectOption(alternate.id);
    await button('预览融合',panel).click();
    await preview.waitFor();
    await preview.getByRole('img',{name:'图层内相对位置，保留 B 的位置'}).waitFor();
    const text=await preview.innerText();
    assert.ok(text.includes('B · 叶宁 → A · 叶宁')&&text.includes('保留 A 的显示'),text);
    assert.ok(text.includes('位置　B · ('+alternate.position.x+', '+alternate.position.y+')'),text);
  });
  await step('返回调整，核对上一轮选择仍在，恢复原位置',async()=>{
    await button('返回调整',panel).click();
    assert.equal(await position.inputValue(),alternate.id);
    await position.selectOption(originalDisplay.id);
    assert.equal(await button('确认融合',panel).count(),0);
  });
  await step('检查保留对象及融合预览，核对同名对象的显示位置',async()=>{
    await button('预览融合',panel).click();
    await preview.waitFor();
    assert.equal(await button('确认融合',preview).isEnabled(),true,await preview.innerText());
    await preview.getByRole('img',{name:'图层内相对位置，保留 A 的位置'}).waitFor();
    assert.ok((await preview.innerText()).includes('位置　A · (10, 20)'));
    await checkComparison(preview);
    await button('确认融合',preview).scrollIntoViewIfNeeded();
  });
  await step('确认融合，核对身份映射、两个图层和全部角色',async()=>{
    await button('确认融合',preview).click();
    await panel.waitFor({state:'hidden'});
    await compare(2);
    fused=await download('确认融合');
    const {workspace:w}=fused;
    assert.deepEqual(w.records.map(r=>r.id),baseline.records.map(r=>r.id));
    assert.deepEqual(w.records.find(r=>r.id===original.id).fields,original.fields);
    assert.deepEqual(w.views[0].authoredDisplay.nodeDisplays,baseline.views[0].authoredDisplay.nodeDisplays);
    assert.deepEqual(w.mailuoRecordFusionAliases.aliases.map(a=>[a.from,a.to]),[[duplicate.id,original.id]]);
  });
  for(const [action,count,expected] of [['撤销',3,unmarked],['重做',2,fused]]){
    await step(action+'融合，核对完整下载内容',async()=>{
      await button(action).click();
      await compare(count);
      assert.deepEqual((await download(action+'融合')).workspace,expected.workspace);
    });
  }
  await step('重开融合副本，从人物层查看三条语义和师生来源',async()=>{
    await reopen(fused.file);
    await compare(2);
    await button('选择「人物」').click();
    await badge(3).click();
    await checkTeaching('讲授天文学','陈冬','叶宁');
  });
  assert.deepEqual(await readFile(input),bytes);
  assert.deepEqual(await readFile(source),bytes);
}
