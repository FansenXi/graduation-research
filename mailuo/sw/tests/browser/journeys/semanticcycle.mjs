import {chooseCommand} from '../authoring/menus.mjs';
// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs semanticcycle /tmp/semantic-cycle 1440
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/project-codec.js';
import {inspectLayer} from '../authoring/geometry.mjs';
import {semanticInspector} from './semantic-inspector.mjs';

const demo=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
const letter=new URL('../../../../docs/acceptance/evidence/relation-reference-20261123/reference/valid-citation-input.mlproj',import.meta.url);
const source='来往书信汇编',description='陈冬提议核对逐夜观测，叶宁协助整理。';

export async function run({page,step,button,openProject,dir}){
  page.setDefaultTimeout(30000);
  const {badge,panel,meaning,dialog,expand,checkTeaching}=semanticInspector(page,button);
  const research=meaning('共同研究'),edit=dialog('编辑语义'),remove=dialog('移除语义');
  const roles=edit.getByLabel('角色分配'),reference=edit.getByLabel('来源',{exact:true});
  const original=await readFile(demo),other=await readFile(letter);
  const multi=join(dir,'两人三种关系.mlproj'),single=join(dir,'两层通信.mlproj');
  await writeFile(multi,original,{flag:'wx'});
  await writeFile(single,other,{flag:'wx'});
  const {workspace:before}=await decodeProject(original),cited=await decodeProject(other);
  const [initial]=before.relations,[mail,teaching,work]=initial.mailuoSemantics.items;
  const revised={...work,roles:{source:['person:b'],target:['person:a']},fields:{description},sourceIds:[]};
  const sourced={...revised,fields:{description,source_id:'source:letter'},sourceIds:['source:letter']};

  async function download(title){
    const path=join(dir,title+'.mlproj');
    const [result]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
    await result.saveAs(path);
    await button('关闭项目文件').click();
    return {path,...await decodeProject(await readFile(path))};
  }
  async function home(){
    await button('返回工作区首页').click();
    const unsaved=dialog('未保存的修改');
    await unsaved.or(button('新建项目')).first().waitFor();
    if(await unsaved.isVisible())await button('返回首页',unsaved).click();
    await button('新建项目').waitFor();
  }
  async function clickLine(workspace){
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    const frame=await inspectLayer(page,workspace,'通信');
    const [line]=frame.relations;
    assert.equal(line.hits,2,JSON.stringify(line));
    assert.ok(line.click,'未找到可独立点选的通信分支');
    await page.mouse.click(line.click.x,line.click.y);
    await panel.waitFor();
  }
  // All three assertions share the same two people. Both layers must keep
  // their own branch and display identities even after reversing the roles.
  async function checkFile(title,items){
    const result=await download(title),{workspace:w}=result;
    for(const key of ['records','sources','schema'])assert.deepEqual(w[key],before[key]);
    const [first]=items;
    assert.equal(w.relations.length,1);
    const [actual]=w.relations;
    assert.equal(actual.id,initial.id);
    assert.equal(actual.typeId,first.relationTypeId);
    assert.deepEqual(actual.roles,first.roles);
    assert.deepEqual(actual.fields,first.fields);
    assert.deepEqual(actual.mailuoSemantics,{...initial.mailuoSemantics,items});
    const prior=before.views[0].authoredDisplay,expected=structuredClone(prior);
    for(const display of expected.relationDisplays){
      display.branches=display.branches.filter(branch=>items.some(item=>item.id===branch.semanticId));
      for(const branch of display.branches)if(branch.semanticId===work.id){
        branch.role=branch.participantId==='person:a'?'target':'source';
      }
      assert.equal(display.branches.length,2*items.length);
    }
    assert.deepEqual(w.views[0].authoredDisplay,expected);
    return result;
  }
  async function checkResearch(withSource){
    await expand(research);
    const details=research.getByRole('region',{name:'选中关系'});
    await details.getByText(description,{exact:true}).waitFor();
    const text=await details.innerText();
    assert.match(text,/提议人\s*陈冬/);
    assert.match(text,/协作者\s*叶宁/);
    assert.equal(text.includes(source),withSource);
    assert.equal(text.includes('这条语义暂无来源引用'),!withSource);
  }
  async function removeItem(label,cancel=false){
    const item=meaning(label);
    await expand(item);
    await button('移除语义',item).click();
    await remove.getByText('同步到 2 个图层',{exact:true}).click();
    for(const name of ['通信','人物'])await remove.getByText('两层观察 / '+name,{exact:true}).waitFor();
    assert.ok((await remove.innerText()).includes('「'+label+'」'));
    await button(cancel?'取消':'确认移除',remove).click();
    await remove.waitFor({state:'hidden'});
    if(!cancel)await item.waitFor({state:'detached'});
  }
  let two,one;
  await openProject(multi);
  await step('从关系标题栏选择第三条语义，核对原说明和来源',async()=>{
    await badge(3).click();
    const picker=page.getByLabel('选择要编辑的语义');
    const option=picker.locator('option').filter({hasText:'共同研究'});
    await picker.selectOption({label:await option.innerText()});
    assert.equal(await edit.getByLabel('语义名称').inputValue(),'共同研究');
    const changeType=edit.getByLabel('更改类型');
    assert.equal(await changeType.isChecked(),false);
    assert.equal(await edit.getByLabel('更改为').count(),0);
    await changeType.check();
    assert.ok(await edit.getByLabel('语义名称').isDisabled());
    await edit.getByLabel('更改为').waitFor();
    await changeType.uncheck();
    assert.ok(await edit.getByLabel('语义名称').isEnabled());
    assert.equal(await edit.getByLabel('更改为').count(),0);
    assert.equal(await edit.getByLabel('说明').inputValue(),'共同整理笔记');
    assert.equal(await reference.locator('option:checked').innerText(),source);
  });
  await step('互换提议人和协作者，清空这条语义的来源，按 Esc 检查放弃提示',async()=>{
    await roles.selectOption({label:'协作者 · 叶宁　/　提议人 · 陈冬'});
    await edit.getByLabel('说明').fill(description);
    await reference.selectOption({label:'未选择'});
    await page.keyboard.press('Escape');
    await button('继续编辑',edit).waitFor();
  });
  await step('继续编辑并保存，核对其他两条语义仍有书信来源',async()=>{
    await button('继续编辑',edit).click();
    assert.equal(await edit.getByLabel('说明').inputValue(),description);
    assert.equal(await reference.inputValue(),'');
    await button('保存更改',edit).click();
    await edit.waitFor({state:'hidden'});
    await checkResearch(false);
    await checkTeaching('讲授天文学','陈冬','叶宁');
    await expand(meaning('通信'));
    await meaning('通信').getByText(source,{exact:true}).waitFor();
    await checkFile('共同研究改向',[mail,teaching,revised]);
  });
  await step('撤销并恢复旧说明和引用，再重做角色互换',async()=>{
    await button('撤销').click();
    await research.getByText('共同整理笔记',{exact:true}).waitFor();
    await research.getByText(source,{exact:true}).waitFor();
    await button('重做').click();
    await checkResearch(false);
  });
  await step('取消移除师生，确认原三条语义都还在',async()=>{
    await removeItem('师生',true);
    await badge(3).waitFor();
    await checkTeaching('讲授天文学','陈冬','叶宁');
    await checkResearch(false);
  });
  await step('移除最初的通信语义，核对师生接替主关系和两层剩余分支',async()=>{
    await removeItem('通信');
    await badge(2).waitFor();
    await checkTeaching('讲授天文学','陈冬','叶宁');
    two=await checkFile('保留师生和共同研究',[teaching,revised]);
  });
  await step('从人物层移除师生，确认仅余共同研究且不可移除最后一条',async()=>{
    await button('选择「人物」').click();
    await badge(2).click();
    await removeItem('师生');
    await panel.getByText('1 条语义',{exact:true}).waitFor();
    await checkResearch(false);
    assert.equal(await button('移除语义',panel).count(),0);
    assert.equal(await badge(2).count(),0);
    one=await checkFile('仅余共同研究',[revised]);
  });
  for(const action of ['撤销','重做'])await step(action+'移除，逐项比对下载副本',async()=>{
    await button(action).click();
    await panel.getByText((action==='撤销'?2:1)+' 条语义',{exact:true}).waitFor();
    assert.deepEqual((await download(action+'移除')).workspace,(action==='撤销'?two:one).workspace);
  });
  await step('回到首页，准备重开只剩一条语义的副本',home);
  await openProject(one.path);
  await step('点选通信层的线段，在标题栏编辑最后一条语义',async()=>{
    await clickLine(one.workspace);
    await checkResearch(false);
    await button('编辑',page.getByRole('complementary',{name:'属性',exact:true})).click();
    assert.equal(await reference.inputValue(),'');
    assert.equal(await edit.getByLabel('说明').inputValue(),description);
  });
  await step('补回书信来源，复核双层显示及共同研究的提议人',async()=>{
    await reference.selectOption({label:source});
    await button('保存更改',edit).click();
    await edit.waitFor({state:'hidden'});
    await checkResearch(true);
    await checkFile('恢复引用',[sourced]);
  });
  await step('回到首页切换至有原始引文的通信项目',home);
  await openProject(single);
  const form=page.getByRole('complementary',{name:'研究编辑器'});
  const impact=dialog('关系参与者影响'),save=button('保存参与者',form);
  const recipient=impact.getByLabel('通信 · 收件人 · 乙');
  const confirm=button('确认修改',impact);
  let participantCommits=0;
  page.on('request',request=>{
    if(new URL(request.url()).pathname.endsWith('/commit-participants'))participantCommits++;
  });
  await step('点选原信，移除唯一收件人，核对必填角色约束',async()=>{
    await clickLine(cited.workspace);
    await button('编辑该关系',panel).click();
    await button('移除收件人「乙」',form).click();
    await save.click();
    await page.getByText(/收件人的参与者数量不符合要求/).waitFor();
    await save.waitFor();
  });
  await step('指定仅在人物层显示的丙为收件人，查看通信层分支影响',async()=>{
    await form.getByLabel('选择收件人记录').selectOption({label:'丙'});
    const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
    const before=await canvas.boundingBox();
    await save.click();
    await recipient.waitFor();
    const box=await impact.boundingBox(),viewport=page.viewportSize();
    assert.equal(await impact.evaluate(el=>el.matches(':modal')),true);
    assert.ok(Math.abs(box.x+box.width/2-viewport.width/2)<2);
    assert.ok(box.y>=0&&box.y+box.height<=viewport.height);
    assert.deepEqual(await canvas.boundingBox(),before,'确认面板不能挤占画布');
    assert.equal(await recipient.inputValue(),'');
    assert.ok(await recipient.isEnabled());
    assert.ok(await confirm.isDisabled(),'未选定分支显示方式时不能确认修改');
    assert.ok(await button('取消',impact).isEnabled());
  });
  await step('取消影响确认，检查草稿保留丙，返回后明确选择暂不显示',async()=>{
    await button('取消',impact).click();
    await button('移除收件人「丙」',form).waitFor();
    assert.equal(participantCommits,0,'取消影响确认只保留草稿');
    assert.ok(await button('下载副本').isDisabled(),'草稿未提交时不能导出');
    await save.click();
    assert.ok(await confirm.isDisabled());
    await recipient.selectOption({label:'此处暂不显示'});
    assert.ok(await confirm.isEnabled());
    assert.equal(participantCommits,0,'选择分支显示方式时不能提交');
    await recipient.selectOption({label:'请选择'});
    assert.ok(await confirm.isDisabled(),'清空选择后不能沿用上一次决定');
    await recipient.selectOption({label:'此处暂不显示'});
    assert.ok(await confirm.isEnabled());
  });
  let changed;
  await step('确认换人，核对通信层只有发件人分支，原文及引文逐项不变',async()=>{
    await confirm.click();
    await impact.waitFor({state:'hidden'});
    assert.equal(participantCommits,1,'确认后仅提交一次');
    await button('关闭编辑面板').click();
    changed=await download('换收件人');
    const expected=structuredClone(cited.workspace),[relation]=expected.relations;
    relation.roles.recipient=['person:c'];
    relation.revision=(relation.revision??0)+1;
    const [display]=expected.views[0].authoredDisplay.relationDisplays;
    display.branches=display.branches.filter(b=>b.role==='sender');
    assert.deepEqual(changed.workspace.relations,expected.relations);
    assert.deepEqual(changed.workspace.views[0].authoredDisplay,expected.views[0].authoredDisplay);
    for(const key of ['records','sources','sourceVersions','citations'])assert.deepEqual(changed.workspace[key],expected[key]);
    for(const [key,data] of cited.resources)if(key!=='workspace.json')assert.deepEqual(changed.resources.get(key),data);
  });
  for(const action of ['撤销','重做'])await step(action+'换收件人，核对参与者和分支同步恢复',async()=>{
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
    assert.deepEqual((await download(action+'换收件人')).workspace,(action==='撤销'?cited:changed).workspace);
  });
  await step('回到首页，准备复查替换收件人后的文件',home);
  await openProject(changed.path);
  await step('从关系面板核对收件人为丙，原件与输入副本均未改写',async()=>{
    await chooseCommand(button,'关系','新建关系');
    const picker=form.getByLabel('现有关系',{exact:true});
    await picker.selectOption({label:await picker.locator('option').filter({hasText:'通信别名'}).innerText()});
    await button('移除收件人「丙」',form).waitFor();
    await button('移除发件人「甲」',form).waitFor();
    assert.equal(await button('移除收件人「乙」',form).count(),0);
    for(const path of [demo,multi])assert.deepEqual(await readFile(path),original);
    for(const path of [letter,single])assert.deepEqual(await readFile(path),other);
  });
}
