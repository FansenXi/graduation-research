import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {archive,workshop} from '../authoring/plan.mjs';
import {config,download,measure,openInput,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,step}=ctx;
  const input=await readFile(process.env.AUTHOR_INPUT),original=await openInput(ctx);
  const selected='命题定稿';
  const save=async name=>{
    const w=await download(ctx,name);
    if(await button('关闭项目文件').isVisible())await button('关闭项目文件').click();
    assert.deepEqual(w.records,original.records);
    assert.deepEqual(w.relations,original.relations);
    return w;
  };
  let before,layer,removeId;
  await step('重开三层项目，在编辑中单独显示分册流转',async()=>{
    await button('显示「'+workshop+'」').click();
    await button('隐藏「'+archive+'」').click();
    await button('选择「'+workshop+'」').click();
    await button('适配视图').click();await settle(page);
    before=await save('移除前');
    const c=config(before);
    layer=c.layers.find(l=>l.name===workshop).id;
    const record=before.records.find(r=>r.fields.name===selected);
    removeId=c.nodeDisplays.find(d=>d.layerId===layer&&d.entityId===record.id).id;
    assert.equal(c.transitions.length,18);
  });
  const check=async(action,name,expected)=>{
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
    assert.deepEqual(await save(name),expected);
  };
  const dialog=page.getByRole('dialog',{name:'选区删除预览'});
  await step('点命题定稿，核对三条分支与上下两条路线',async()=>{
    const report=await measure(ctx,before,workshop,'before');
    const p=report.nodes.find(n=>n.name===selected);
    await page.mouse.click(p.x,p.y);
    await button('移除选中显示').click();
    await button('确认移除显示',dialog).waitFor();
    assert.match(await dialog.innerText(),/3 条关系分支/);
    const items=dialog.getByRole('list',{name:'将移除的层间对应'});
    assert.equal(await items.getByRole('listitem').count(),2);
    assert.match(await items.innerText(),/命题校样/);
    assert.match(await items.innerText(),/校勘工作总览/);
  });
  let after;
  await step('只移除此处显示，核对其他 36 个节点、44 处关系及 16 条路线',async()=>{
    await button('确认移除显示',dialog).click();
    await dialog.waitFor({state:'hidden'});
    after=await save('移除定稿');
    const c=config(before),now=config(after);
    assert.deepEqual(now.nodeDisplays,c.nodeDisplays.filter(n=>n.id!==removeId));
    assert.deepEqual(now.relationDisplays,c.relationDisplays.map(d=>({...d,branches:d.branches.filter(b=>b.nodeDisplayId!==removeId)})));
    assert.deepEqual(now.transitions,c.transitions.filter(t=>![t.upperNodeDisplayId,t.lowerNodeDisplayId].includes(removeId)));
    assert.equal(now.transitions.length,16);
  });
  await step('撤销，逐项核对三层显示',()=>check('撤销','还原定稿',before));
  await step('重做单点移除，核对分支绑定',()=>check('重做','重做定稿',after));
  await step('再次还原，准备测试整层删除',()=>check('撤销','整层删除前',before));
  const preview=page.getByRole('region',{name:'删除图层影响'});
  await step('预览删除整个中间层，核对 24 个节点、33 处关系和 18 条路线',async()=>{
    await button('「'+workshop+'」的更多操作').click();
    await page.getByRole('menuitem',{name:'编辑名称和定义',exact:true}).click();
    await button('删除图层').click();
    await preview.getByText(/少 24 个节点显示、33 个关系显示/).waitFor();
    await preview.getByText(/18 组层间对应/).waitFor();
  });
  let removed;
  await step('移除中间层，核对首尾两层及全部共享内容',async()=>{
    await button('确认移除图层',preview).click();
    await preview.waitFor({state:'hidden'});
    await button('关闭编辑面板').click();
    removed=await save('移除中间层');
    const c=config(before),now=config(removed);
    assert.deepEqual(now.layers,c.layers.filter(l=>l.id!==layer));
    assert.deepEqual(now.transitions??[],[]);
    for(const key of ['nodeDisplays','relationDisplays'])assert.deepEqual(now[key],c[key].filter(d=>d.layerId!==layer));
  });
  await step('撤销整层删除，核对全部端点和坐标',()=>check('撤销','还原中间层',before));
  await step('重做整层删除，核对无悬空引用',()=>check('重做','重做中间层',removed));
  await step('恢复成品，确认所有关系仍能命中',async()=>{
    await check('撤销','完整还原',before);
    const restored=await measure(ctx,before,workshop,'restored');
    assert.equal(restored.relations.length,33);
    assert.ok(restored.relations.every(r=>r.branches===2&&r.hits===2));
    assert.deepEqual(await readFile(process.env.AUTHOR_INPUT),input);
  });
}
