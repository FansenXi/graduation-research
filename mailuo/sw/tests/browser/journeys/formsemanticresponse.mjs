// Edit one semantic on a relation shown on two layers; the other semantics,
// shared records and the source remain independent of the edit.
import assert from 'node:assert/strict';
import {constants,copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download} from '../authoring/files.mjs';
import {edgeResponse} from './edge-response-probe.mjs';
import {semanticInspector} from './semantic-inspector.mjs';

export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx,measure=edgeResponse(ctx);
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url),copy=join(dir,'三种语义副本.mlproj');
  await copyFile(source,copy,constants.COPYFILE_EXCL);const bytes=await readFile(copy);
  const save=async label=>{const w=await download(ctx,label);await button('关闭项目文件').click();return w;};
  const {badge,panel,meaning,dialog,expand}=semanticInspector(page,button),edit=dialog('编辑语义');
  const description='共同整理笔记A',research=meaning('共同研究');
  await openProject(copy);let before,after;
  await step('下载原项目并打开关系语义编辑',async()=>{
    before=await save('语义修改前');const open=badge(3);
    await measure(open,{name:'关系语义 · 打开详情',event:'click',complete:{kind:'visible',selector:'[aria-label="关系详情"]'}},()=>open.click());
    await expand(research);const editButton=button('编辑语义',research);
    await measure(editButton,{name:'关系语义 · 打开编辑',event:'click',
      complete:{kind:'visible',selector:'dialog[aria-label="编辑语义"][open]'}},()=>editButton.click());
    assert.equal(await edit.getByLabel('说明').inputValue(),'共同整理笔记');
  });
  await step('互换两位人物的角色，修改说明并清空语义来源',async()=>{
    const roles=edit.getByLabel('角色分配'),option=roles.locator('option').filter({hasText:'协作者 · 叶宁　/　提议人 · 陈冬'});
    const target=await option.getAttribute('value');assert.ok(target!==null);await roles.click();await page.keyboard.press('Escape');
    await measure(roles,{name:'关系语义 · 调整角色',event:'keydown',key:'End',
      complete:{kind:'value',selector:'dialog[aria-label="编辑语义"] select[aria-label="角色分配"]',value:target}},()=>page.keyboard.press('End'));
    const text=edit.getByLabel('说明');await text.click();await page.keyboard.press('Control+End');
    await measure(text,{name:'关系语义 · 说明键入',event:'keydown',key:'A',
      complete:{kind:'triggerValue',value:description}},()=>page.keyboard.press('A'));
    const reference=edit.getByLabel('来源',{exact:true});await reference.click();await page.keyboard.press('Escape');
    await measure(reference,{name:'关系语义 · 清空来源',event:'keydown',key:'Home',
      complete:{kind:'value',selector:'dialog[aria-label="编辑语义"] select[aria-label="来源"]',value:''}},()=>page.keyboard.press('Home'));
  });
  await step('保存语义并核对双层关系',async()=>{
    const commit=button('保存语义',edit);
    await measure(commit,{name:'关系语义 · 保存',event:'click',
      pendingSelector:'dialog[aria-label="编辑语义"] footer button.primary',complete:{all:[
        {kind:'hidden',selector:'dialog[aria-label="编辑语义"][open]'},
        {kind:'text',selector:'[role="status"]',text:'已更新这条语义'},
        {kind:'button',label:'下载副本',enabled:true},{kind:'scene',count:4,newFrame:true,newProjection:true}
      ]}},()=>commit.click());
    await expand(research);const details=research.getByRole('region',{name:'选中关系'});
    await details.getByText(description,{exact:true}).waitFor();
    assert.match(await details.innerText(),/提议人\s*陈冬/);assert.match(await details.innerText(),/协作者\s*叶宁/);
    after=await save('语义修改后');
    const expected=structuredClone(before),old=expected.relations[0],actual=after.relations[0];
    const item=old.mailuoSemantics.items.find(value=>value.relationTypeId.startsWith('relation.'));
    assert.ok(item);item.roles={source:['person:b'],target:['person:a']};item.fields={description};item.sourceIds=[];
    if(actual.revision!==undefined)old.revision=actual.revision;
    for(const display of config(expected).relationDisplays)for(const branch of display.branches)if(branch.semanticId===item.id)
      branch.role=branch.participantId==='person:a'?'target':'source';
    assert.deepEqual(after,expected);
  });
  await step('撤销、重做并复核全部关系及来源',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();assert.deepEqual(await save('撤销语义'),before);
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();assert.deepEqual(await save('重做语义'),after);
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
  });
}
