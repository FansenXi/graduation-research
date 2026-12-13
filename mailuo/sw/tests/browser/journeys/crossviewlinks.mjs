import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,load} from '../authoring/files.mjs';

// Two adjacent discoveries share one line. A second line has a third endpoint
// left behind. Eleven explicit routes lead from the two discoveries to events.
export async function run(ctx){
  const {page,button,dir,openProject,step}=ctx;
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source),input=join(dir,'跨视图关联练习.mlproj');
  await writeFile(input,bytes,{flag:'wx'});
  const start=await load(input);
  const panel=page.getByRole('complementary',{name:'剪切并粘贴节点'});
  const actions=page.getByRole('region',{name:'选中节点操作'});
  const list=page.getByRole('region',{name:'「科学发现」的节点和关系'});
  const view=page.getByRole('combobox',{name:'当前视图',exact:true});
  const preview=button('预览粘贴',panel),confirm=button('确认粘贴',panel);
  const choices=panel.getByRole('checkbox');
  const names=['白光由不同色光组成','用引力解释天体运动'];
  const ids=names.map(name=>start.records.find(r=>r.fields.name===name).id);
  const [origin,target]=start.views.map(v=>v.authoredDisplay);
  const moving=origin.nodeDisplays.filter(n=>ids.includes(n.entityId)&&n.layerId===origin.layers[0].id);
  assert.equal(moving.length,2);
  const moved=new Set(moving.map(n=>n.id));
  const routes=origin.transitions.filter(t=>moved.has(t.upperNodeDisplayId));
  assert.equal(routes.length,11);
  const affected=origin.relationDisplays.filter(d=>d.branches.some(b=>moved.has(b.nodeDisplayId)));
  assert.equal(affected.length,2);
  async function snapshot(label){
    const saved=await download(ctx,label);
    await button('关闭项目文件').click();
    return saved;
  }
  await openProject(input);
  await step('按住 Ctrl 多选白光和引力，剪切这两处显示',async()=>{
    if(!await list.isVisible())await button('展开「科学发现」的内容').click();
    for(const [i,name] of names.entries())await button(name,list).click({modifiers:i?['Control']:[]});
    await button('剪切选中显示',actions).click();
    await button('粘贴已剪切节点').waitFor();
  });
  await step('切换到手稿视图，粘贴至开卷层，水平偏移 80',async()=>{
    await view.selectOption({label:'《原理》从手稿到初版'});
    await button('选择「开卷 · 牛顿时代的三个问题」').waitFor();
    await button('粘贴已剪切节点').click();
    await panel.getByLabel('水平位移').fill('80');
    await preview.click();await confirm.waitFor();
    assert.ok(await confirm.isDisabled());
    assert.match(await panel.innerText(),/影响 2 条关系显示和 11 个层间对应/);
    assert.equal(await choices.count(),11);
  });
  await step('同意移除十条失效路线，保留一条，仍不能粘贴',async()=>{
    assert.doesNotMatch(await panel.innerText(),/four:|four-route:|relation[.]/);
    await button('全选对应',panel).click();
    await choices.nth(10).uncheck();
    await preview.click();await panel.locator('button:enabled').filter({hasText:'预览粘贴'}).waitFor();
    assert.ok(await confirm.isDisabled());
  });
  await step('核对最后一条路线，重新预览整条迁入及部分迁入的关系',async()=>{
    await choices.nth(10).check();
    assert.ok(await confirm.isDisabled());
    await preview.click();
    await panel.getByRole('button',{name:'确认粘贴',disabled:false}).waitFor();
    assert.match(await panel.innerText(),/整处关系/);
    assert.match(await panel.innerText(),/部分分支/);
  });
  let after;
  await step('确认后检查两视图的端点、路线、偏移及完整共享资料',async()=>{
    await confirm.click();await panel.waitFor({state:'hidden'});
    after=await snapshot('迁移后');
    for(const key of Object.keys(start))if(key!=='views')assert.deepEqual(after[key],start[key],key);
    assert.deepEqual(after.views[2],start.views[2]);
    const [from,to]=after.views.map(v=>v.authoredDisplay);
    assert.deepEqual(from.transitions,origin.transitions.filter(t=>!routes.includes(t)));
    assert.deepEqual(to.transitions,target.transitions);
    assert.deepEqual(from.nodeDisplays,origin.nodeDisplays.filter(n=>!moved.has(n.id)));
    const dest=to.nodeDisplays.slice(target.nodeDisplays.length);
    assert.equal(dest.length,2);
    for(const node of moving){
      const saved=dest.find(n=>n.entityId===node.entityId);
      assert.equal(saved.layerId,target.layers[0].id);
      assert.deepEqual(saved.position,{x:node.position.x+80,y:node.position.y});
    }
    for(const d of affected){
      const remaining=d.branches.filter(b=>!moved.has(b.nodeDisplayId));
      const migrated=d.branches.filter(b=>moved.has(b.nodeDisplayId));
      assert.deepEqual(from.relationDisplays.find(item=>item.id===d.id)?.branches??[],remaining);
      const transferred=to.relationDisplays.slice(target.relationDisplays.length).find(item=>item.relationId===d.relationId);
      assert.equal(transferred.layerId,target.layers[0].id);
      assert.equal(transferred.branches.length,migrated.length);
      for(const b of migrated){
        const current=transferred.branches.find(item=>item.participantId===b.participantId&&item.role===b.role);
        assert.equal(current.nodeDisplayId,dest.find(n=>n.entityId===b.participantId).id);
        assert.equal(current.semanticId,b.semanticId);
      }
    }
  });
  for(const [action,expected] of [['撤销',start],['重做',after]]){
    await step(action+'，核对整个项目、两条关系与 11 条路线',async()=>{
      await button(action).click();
      await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
      assert.deepEqual(await snapshot(action+'后'),expected);
    });
  }
  assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(input),bytes);
}
