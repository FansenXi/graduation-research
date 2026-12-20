import {chooseCommand} from '../authoring/menus.mjs';
// Select and edit two real records, then cut two unlinked appearances to a
// different layer. Every measured action originates in the visible interface.
import assert from 'node:assert/strict';
import {constants,copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {watchCanvas} from '../authoring/stable-canvas.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx){
  const {page,step,button,dir,openProject}=ctx,measure=edgeResponse(ctx);
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url),copy=join(dir,'通信项目副本.mlproj');
  await copyFile(source,copy,constants.COPYFILE_EXCL);const bytes=await readFile(copy);
  const people=['叶宁','陈冬'],start='通信稿待核',final=start+'AB',sourceLayer='临时备忘',targetLayer='整理归档';
  const selected=page.getByRole('region',{name:'选中节点操作'}),batch=page.getByRole('region',{name:'批量字段编辑'});
  const layerEditor=page.getByRole('complementary',{name:'图层编辑器'}),copyPanel=page.getByRole('complementary',{name:'复制节点到图层'});
  const paste=page.getByRole('complementary',{name:'剪切并粘贴节点'}),results=page.getByRole('region',{name:'搜索结果',exact:true});
  const save=async name=>{const w=await download(ctx,name);return w;};
  const ready=()=>page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
  async function choose(control,label){
    const options=await control.locator('option:enabled').allTextContents(),index=options.indexOf(label);assert.ok(index>=0,'没有选项 '+label);
    await control.click();await page.keyboard.press('Home');for(let i=0;i<index;i++)await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');assert.equal(await control.locator('option:checked').innerText(),label);
  }
  await openProject(copy);
  await step('为两位人物添加可批量编辑的归档状态',async()=>{
    await chooseCommand(button,'记录','记录类型');await choose(page.getByLabel('记录类型操作'),'修改「人物」');
    await button('添加记录字段').click();await page.getByLabel('字段 2 名称',{exact:true}).fill('归档状态');
    await page.getByLabel('为旧记录填写「归档状态」默认值').fill(start);await button('执行类型迁移').click();
    await page.getByText('已更新工作区',{exact:true}).waitFor();await button('关闭编辑面板').click();await ready();
  });
  let beforeBatch;
  await step('保存待核状态并打开搜索结果',async()=>{
    beforeBatch=await save('批量编辑前');
    const search=page.getByLabel('搜索知识对象');await search.click();await page.keyboard.insertText('通信稿');
    await page.getByText('共 2 条记录',{exact:true}).waitFor();assert.equal(await results.getByRole('checkbox').count(),4);
  });
  for(const name of people)await step('多选通信层中的'+name,async()=>{
    const choice=results.getByRole('checkbox',{name:new RegExp('^多选 '+name+' · 通信')});
    await measure(choice,{name:'搜索多选 · '+name,event:'click',complete:{kind:'checked',value:true}},()=>choice.click());
    assert.ok(await choice.isChecked());
  });
  await step('选择共同的归档状态字段',async()=>{
    const choice=batch.getByRole('checkbox',{name:/人物 · 归档状态/});
    await measure(choice,{name:'选择批量字段',event:'click',complete:{all:[{kind:'checked',value:true},
      {kind:'text',selector:'[aria-label="批量字段编辑"]',text:'将编辑 2 个对象'}]}},()=>choice.click());
    assert.equal(await batch.getByRole('textbox').inputValue(),start);
  });
  await step('逐键批量编辑两个对象的字段',async()=>{
    const field=batch.getByRole('textbox');await field.click();await page.keyboard.press('End');
    const inputShown={any:[{kind:'triggerValue',value:start+'A'},{kind:'triggerValue',value:final}]};
    await measure(field,{name:'批量字段连续键入 AB',event:'keydown',key:'A',feedback:inputShown,feedbackName:'input-value',
      complete:{all:[{kind:'triggerValue',value:final},{kind:'button',label:'下载副本',enabled:true},
        {kind:'request',operations:['commit','commit-field-intent']}]}},()=>page.keyboard.type('AB'));
    await field.press('Tab');await ready();assert.equal(await field.inputValue(),final);
  });
  let afterBatch;
  await step('下载并核对两个人物及其余数据',async()=>{
    afterBatch=await save('批量编辑后');const field=afterBatch.schema.recordTypes.flatMap(t=>t.fields).find(f=>f.label==='归档状态');assert.ok(field);
    assert.equal(afterBatch.records.length,2);
    for(const old of beforeBatch.records){
      const now=afterBatch.records.find(r=>r.id===old.id);assert.equal(now.fields[field.id],final);
      assert.deepEqual({...now.fields,[field.id]:old.fields[field.id]},old.fields);
    }
    assert.deepEqual(afterBatch.relations,beforeBatch.relations);assert.deepEqual(config(afterBatch),config(beforeBatch));
  });
  await step('新建两个手动图层，准备跨层移动',async()=>{
    await page.getByLabel('搜索知识对象').fill('');await page.getByRole('tab',{name:'图层',exact:true}).click();await button('新建图层').click();
    for(const [index,name] of [sourceLayer,targetLayer].entries()){
      if(index)await button('新建图层',layerEditor).click();
      await layerEditor.getByLabel('新图层名称').fill(name);await page.getByLabel('默认为节点自动选择最优位置').uncheck();
      await button('添加图层',layerEditor).click();await button('选择「'+name+'」').waitFor();
    }
    await button('关闭编辑面板').click();
  });
  const viewport=await watchCanvas(page);
  for(const name of people)await step('将'+name+'的单处显示复制到临时备忘层',async()=>{
    await button('选择「通信」').click();const list=page.getByRole('region',{name:'「通信」的节点和关系'});
    if(!await list.isVisible())await button('展开「通信」的内容').click();
    await list.getByRole('button',{name:new RegExp('^'+name)}).click();await button('复制到图层',selected).click();
    await choose(copyPanel.getByLabel('复制到'),sourceLayer);await viewport.verify(copyPanel);
    await button('预览复制',copyPanel).click();
    await copyPanel.getByRole('region',{name:'复制预览'}).waitFor();await button('确认复制',copyPanel).click();await copyPanel.waitFor({state:'hidden'});
  });
  let beforeCut,sourceId,targetId,movedIds;
  await step('隐藏原层，下载未连接的两处显示',async()=>{
    for(const name of ['通信','人物'])await button('隐藏「'+name+'」').click();
    await button('选择「'+sourceLayer+'」').click();await button('适配视图').click();await settle(page);
    beforeCut=await save('剪切前');sourceId=config(beforeCut).layers.find(l=>l.name===sourceLayer).id;
    targetId=config(beforeCut).layers.find(l=>l.name===targetLayer).id;
    const src=config(beforeCut).nodeDisplays.filter(n=>n.layerId===sourceId);assert.equal(src.length,2);
    assert.ok(!config(beforeCut).relationDisplays.some(r=>r.layerId===sourceId));movedIds=src.map(n=>n.id);
  });
  await step('在画布中依次单选与 Ctrl 多选两处显示',async()=>{
    await button('适配视图').click();await settle(page);
    const scene=await inspectLayer(page,beforeCut,sourceLayer);assert.deepEqual(scene.errors,[]);assert.deepEqual(scene.missing,[]);
    const markers=people.map(name=>scene.nodes.find(n=>n.name===name));assert.ok(markers.every(n=>n?.inside));
    const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
    for(const [i,node] of markers.entries()){
      const result=i?{kind:'text',selector:'[aria-label="选中节点操作"]',text:'2 处显示 · 2 条记录'}:
        {kind:'text',selector:'[aria-label="选中节点操作"] h2',text:people[0]};
      await measure(canvas,{name:i?'画布多选第二处':'画布选中第一处',event:'click',complete:result},async()=>{
        if(i)await page.keyboard.down('Control');await page.mouse.click(node.x,node.y);if(i)await page.keyboard.up('Control');
      });
    }
    assert.ok(await canvas.evaluate(el=>document.activeElement===el));
  });
  const cutResult={all:[{kind:'button',label:'粘贴已剪切节点'},{kind:'text',selector:'[role="status"]',text:'已标记剪切'}]};
  await step('按 Ctrl+X 标记剪切，取消后检查选区',async()=>{
    const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
    await measure(canvas,{name:'快捷键剪切标记',event:'keydown',key:'x',pendingButton:'剪切选中显示',pendingWithin:'[aria-label="选中节点操作"]',
      complete:cutResult},()=>page.keyboard.press('Control+x'));
    await button('取消剪切').click();await button('粘贴已剪切节点').waitFor({state:'hidden'});
    await selected.getByText('2 处显示 · 2 条记录',{exact:true}).waitFor();
  });
  await step('点击剪切选中显示，打开目标设置',async()=>{
    const cut=button('剪切选中显示',selected);
    await measure(cut,{name:'按钮剪切标记',event:'click',pendingButton:'剪切选中显示',pendingWithin:'[aria-label="选中节点操作"]',
      complete:cutResult},()=>cut.click());
    const open=button('粘贴已剪切节点');
    await measure(open,{name:'打开剪切粘贴面板',event:'click',complete:{kind:'visible',selector:'[aria-label="剪切并粘贴节点"]'}},()=>open.click());
    await choose(paste.getByLabel('目标图层'),targetLayer);
    await viewport.verify(paste);
    for(const [name,value] of [['水平位移','20'],['垂直位移','15']]){
      const input=paste.getByLabel(name);await input.click();await page.keyboard.press('Control+a');await page.keyboard.type(value);
    }
  });
  await step('预览移动到整理归档层',async()=>{
    const preview=button('预览粘贴',paste);
    await measure(preview,{name:'预览跨层粘贴',event:'click',pendingButton:'预览粘贴',pendingWithin:'[aria-label="剪切并粘贴节点"]',complete:{all:[
      {kind:'text',selector:'[aria-label="粘贴预览"]',text:'移动 2 个节点显示'},
      {kind:'button',label:'确认粘贴',enabled:true}]}},()=>preview.click());
    assert.match(await paste.innerText(),/影响 0 条关系显示/);
  });
  let afterCut;
  await step('确认跨层粘贴并检查目标画布',async()=>{
    const confirm=button('确认粘贴',paste),expectedScene=movedIds.map(id=>({renderId:JSON.stringify(['node-display',beforeCut.views[0].id,id]),layerId:targetId}));
    await measure(confirm,{name:'确认跨层粘贴',event:'click',pendingButton:'确认粘贴',pendingWithin:'[aria-label="剪切并粘贴节点"]',
      complete:{all:[{kind:'hidden',selector:'[aria-label="剪切并粘贴节点"]'},
      {kind:'text',selector:'[role="status"]',text:'已粘贴'}, {kind:'scene',count:2,expected:expectedScene,inViewport:true,newFrame:true,newProjection:true}]}},()=>confirm.click());
    await ready();afterCut=await save('跨层粘贴后');
    await viewport.finish();
    const before=config(beforeCut),after=config(afterCut),sourceNodes=before.nodeDisplays.filter(n=>n.layerId===sourceId);
    assert.equal(after.nodeDisplays.filter(n=>n.layerId===sourceId).length,0);
    assert.equal(after.nodeDisplays.filter(n=>n.layerId===targetId).length,2);
    const expected=structuredClone(before);
    for(const old of sourceNodes){
      assert.ok(old.fixed&&old.position,'手动来源应保留原始坐标');
      const now=after.nodeDisplays.find(n=>n.id===old.id);assert.ok(now);assert.equal(now.entityId,old.entityId);assert.equal(now.layerId,targetId);
      assert.deepEqual(now.position,{x:old.position.x+20,y:old.position.y+15});
      const item=expected.nodeDisplays.find(n=>n.id===old.id);item.layerId=targetId;item.position={x:old.position.x+20,y:old.position.y+15};
    }
    assert.deepEqual(after,expected);assert.deepEqual(afterCut.records,beforeCut.records);
    assert.deepEqual(afterCut.relations,beforeCut.relations);assert.deepEqual(afterCut.sources,beforeCut.sources);
  });
  await step('撤销和重做跨层粘贴，核对显示与关系',async()=>{
    for(const [action,expected] of [['撤销',beforeCut],['重做',afterCut]]){
      await button(action).click();await page.getByRole('status').filter({hasText:'已'+action}).waitFor();await ready();
      const actual=await save(action+'跨层粘贴');assert.deepEqual(config(actual),config(expected));
      assert.deepEqual(actual.records,expected.records);assert.deepEqual(actual.relations,expected.relations);
    }
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
  });
}
