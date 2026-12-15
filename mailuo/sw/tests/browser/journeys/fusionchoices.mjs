// Two records have different values, evidence and styles, and participate in the same group.
// Start with the existing project fixture and check the user's choices against a downloaded project.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createEmptyProject,decodeProject,encodeProject,replaceProjectWorkspace} from '../../../dist/project-files/src/index.js';
import {download} from '../authoring/files.mjs';
import {watchCanvas} from '../authoring/stable-canvas.mjs';

export async function run(ctx){
  const {page,button,dir,openProject,step}=ctx;
  page.setDefaultTimeout(50000);
  const source=new URL('../../fixtures/record-fusion-independent-v3.json',import.meta.url);
  const input=join(dir,'同组成员.mlproj');
  const raw=await readFile(source),before=JSON.parse(raw);
  const shell=await decodeProject(await createEmptyProject('同组成员'));
  before.id=shell.manifest.projectId;
  await writeFile(input,await encodeProject(await replaceProjectWorkspace(shell,new TextEncoder().encode(JSON.stringify(before)))));
  const panel=page.getByRole('complementary',{name:'比较与融合对象'});
  const layer=page.getByRole('region',{name:'「第一层」的节点和关系'});
  const preview=panel.getByRole('region',{name:'融合预览'});
  const group=name=>panel.getByRole('group',{name,exact:true});
  const saved=async name=>{
    const result=await download(ctx,name);
    await button('关闭项目文件').click();
    return result;
  };
  await openProject(input);
  const viewport=await watchCanvas(page);
  await step('在第一层选中两名组员，比较原值、位置和文献',async()=>{
    await button('展开「第一层」的内容').click();
    await button('甲',layer).click();
    await button('乙',layer).click({modifiers:['Control']});
    await button('比较并融合').click();
    await group('名称').waitFor();
    await viewport.verify(panel);
    assert.match(await group('名称').innerText(),/红来源/);
    assert.match(await group('名称').innerText(),/蓝来源/);
    assert.equal(await panel.getByLabel('保留的对象').inputValue(),'a');
  });
  await step('保留甲的身份和颜色，使用乙的位置，改写备注',async()=>{
    await group('名称').getByRole('radio',{name:/^使用 甲/}).check();
    await group('备注').getByRole('radio',{name:'编辑最终值'}).check();
    await group('备注').getByRole('textbox').fill('合并后校订');
    await panel.getByLabel('使用的位置').selectOption('db');
    assert.equal(await panel.getByLabel('保留的显示').inputValue(),'da');
    assert.equal(await panel.getByLabel('使用的局部样式').inputValue(),'da');
    const links=panel.getByRole('region',{name:'关系',exact:true}).last();
    await links.scrollIntoViewIfNeeded();
    const last=await links.boundingBox(),bottom=await button('预览融合',panel).boundingBox();
    assert.ok(last.y+last.height<=bottom.y,'长表单的最后一条关系应能滚动到操作栏上方');
  });
  await step('预览发现同一角色有两个分支，提交前需处理冲突',async()=>{
    await button('预览融合',panel).click();
    await preview.getByLabel(/重复角色分支/).waitFor();
    assert.equal(await button('确认融合',panel).count(),0);
    assert.match(await preview.innerText(),/重复角色分支/);
  });
  await step('选择乙的分支，重新预览，核对最终值、位置、样式和双来源',async()=>{
    await preview.getByLabel(/重复角色分支/).selectOption('group:b');
    await button('预览融合',panel).click();
    await button('确认融合',preview).waitFor();
    await preview.getByRole('img',{name:'图层内相对位置，保留 B 的位置'}).waitFor();
    const content=await preview.innerText();
    for(const expected of ['合并后校订','(90, 10)','#112233','红来源','蓝来源'])assert.ok(content.includes(expected),content);
  });
  let fused;
  await step('确认后下载，核对显示、分支样式、文献和字段引用',async()=>{
    await button('确认融合',preview).click();
    await panel.waitFor({state:'hidden'});
    await viewport.finish();
    fused=await saved('同组融合');
    const person=fused.records.find(r=>r.id==='a');
    assert.deepEqual(person.fields,{name:'甲',note:'合并后校订'});
    assert.deepEqual(person.mailuoFieldSources.fields[0].sourceIds,['src:red','src:blue']);
    assert.equal(fused.records.find(r=>r.id==='c').fields.friend,'a');
    assert.equal(fused.relations.find(r=>r.id==='rel:pair').fields.witness,'a');
    const view=fused.views[0],display=view.authoredDisplay;
    assert.deepEqual(display.nodeDisplays.find(n=>n.id==='da').position,{x:90,y:10});
    assert.equal(view.authoredStyles.node.displays.find(n=>n.nodeDisplayId==='da').style.fill,'#112233');
    const branch=display.relationDisplays.find(d=>d.id==='disp:group').branches;
    assert.deepEqual(branch.map(b=>[b.id,b.participantId,b.nodeDisplayId]),[['group:b','a','da']]);
    assert.equal(view.authoredStyles.edge.displays.find(d=>d.displayId==='disp:group').branches[0].style.color,'#999999');
    assert.deepEqual(fused.sources,before.sources);
  });
  await step('撤销和重做，逐项比对下载的工作区',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.deepEqual(await saved('还原两人'),before);
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.deepEqual(await saved('重做同组融合'),fused);
    assert.deepEqual(await readFile(source),raw);
  });
}
