import {chooseCommand} from '../authoring/menus.mjs';
// node tests/browser/journeys/run.mjs clipboardcycle /tmp/clipboard-cycle 1440
import assert from 'node:assert/strict';
import {copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {decodeWorkspaceV3} from '../../../dist/package-io/src/index.js';
import {prepareAuthoredSpatial} from '../../../dist/spatial-engine/src/index.js';

const people=['叶宁','陈冬'],letters='通信',reading='书信选读',archive='书信归档';
const query='通信稿',pending=query+'待核',verified=query+'已核';

export async function run({page,step,button,openProject,dir}){
  const original=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const sample=join(dir,'两层通信副本.mlproj');
  await copyFile(original,sample);
  const bytes=await readFile(sample),{workspace:initial}=await decodeProject(bytes);
  const initialDisplay=initial.views[0].authoredDisplay;
  const selected=page.getByRole('region',{name:'选中节点操作'});
  const batch=page.getByRole('region',{name:'批量字段编辑'});
  const copy=page.getByRole('complementary',{name:'复制节点到图层'});
  const paste=page.getByRole('complementary',{name:'剪切并粘贴节点'});
  const review=page.getByRole('dialog',{name:'选区删除预览'});
  const preview=name=>page.getByRole('region',{name});
  const layer=name=>button('选择「'+name+'」');
  const issues=[];

  async function choose(control,label){
    const labels=await control.locator('option:enabled').allTextContents();
    const index=labels.indexOf(label);
    assert.ok(index>=0,'没有可选项 '+label);
    await control.click();
    await page.keyboard.press('Home');
    for(let n=0;n<index;n++)await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await control.locator('option:checked').innerText(),label);
  }
  async function history(action){
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
  }
  async function download(name,status=verified){
    const path=join(dir,name+'.mlproj');
    const [result]=await Promise.all([page.waitForEvent('download',{timeout:30000}),button('下载副本').click()]);
    await result.saveAs(path);
    await button('关闭项目文件').click();
    const {workspace:w}=await decodeProject(await readFile(path));
    assert.deepEqual(w.sources,initial.sources);
    if(status===null){
      assert.deepEqual(w.records,[]);
      assert.deepEqual(w.relations,[]);
    }else{
      assert.deepEqual(w.relations,initial.relations);
      const field=w.schema.recordTypes[0].fields.find(f=>f.label==='归档状态');
      assert.ok(field,'未保存新增字段');
      assert.equal(w.records.length,2);
      for(const record of w.records){
        const old=initial.records.find(r=>r.id===record.id);
        assert.deepEqual(record.fields,{...old.fields,[field.id]:status});
      }
    }
    return w.views[0].authoredDisplay;
  }
  // Auto-arranged appearances have no saved coordinates. Reconstruct their
  // layer positions from the exported file, without probing the live page.
  async function positions(name){
    const {workspace}=await decodeProject(await readFile(join(dir,name+'.mlproj')));
    const {editor,views}=await decodeWorkspaceV3(JSON.stringify(workspace));
    const prepared=await prepareAuthoredSpatial({view:views[0],snapshot:editor.snapshot,schema:editor.schema.toJSON()});
    assert.equal(prepared.status,'authored');
    return prepared.layout.nodePositions;
  }
  async function pair(layerName){
    await page.getByRole('tab',{name:'图层',exact:true}).click();
    await layer(layerName).click();
    const list=page.getByRole('region',{name:'「'+layerName+'」的节点和关系'});
    if(!await list.isVisible())await button('展开「'+layerName+'」的内容').click();
    for(const [i,name] of people.entries()){
      await list.getByRole('button',{name:new RegExp('^'+name)}).click({modifiers:i?['Control']:[]});
    }
    await selected.getByText('2 处显示 · 2 个共享节点',{exact:true}).waitFor();
  }

  await openProject(sample);
  await step('修改人物类型，给原有两条记录添加归档状态',async()=>{
    await chooseCommand(button,'记录','记录与关系类型');
    await choose(page.getByLabel('记录类型操作'),'修改「人物」');
    await button('添加记录字段').click();
    await page.getByLabel('字段 2 名称',{exact:true}).fill('归档状态');
    await page.getByLabel('为旧记录填写「归档状态」默认值').fill(pending);
  });
  await step('迁移旧记录后，按归档状态查找两位通信人',async()=>{
    await button('执行类型迁移').click();
    await page.getByText('已更新工作区',{exact:true}).waitFor();
    await button('关闭编辑面板').click();
    await page.getByLabel('搜索知识对象').fill(query);
    await page.getByText('共 2 项',{exact:true}).waitFor();
  });
  await step('只勾选通信层的两处显示，查看批量字段范围',async()=>{
    const results=page.getByRole('region',{name:'搜索结果',exact:true});
    assert.equal(await results.getByRole('checkbox').count(),4);
    for(const name of people)await results.getByRole('checkbox',{name:new RegExp('^多选 '+name+' · 通信')}).check();
    await batch.getByRole('checkbox',{name:/人物 · 归档状态/}).check();
    await batch.getByText('将编辑 2 个对象。',{exact:true}).waitFor();
    assert.equal(await batch.getByRole('textbox').inputValue(),pending);
  });
  await step('批量改为已核，下载检查两个人物和原有三条语义',async()=>{
    const field=batch.getByRole('textbox');
    await field.fill(verified);
    await field.press('Tab');
    assert.deepEqual(await download('批量已核'),initialDisplay);
  });
  await step('一次撤销恢复两人原值，再重做',async()=>{
    await history('撤销');
    assert.deepEqual(await download('撤销已核',pending),initialDisplay);
    await history('重做');
    assert.deepEqual(await download('重做已核'),initialDisplay);
  });
  await step('在图层目录用 Ctrl 多选通信两人，水平移动 12',async()=>{
    await page.getByLabel('搜索知识对象').fill('');
    await pair(letters);
    await button('移动选中节点',selected).click();
    const x=selected.getByLabel('水平位移');
    await x.fill('12');
    await x.press('Tab');
  });
  let horizontal;
  await step('已有坐标的通信层无需再次确认，人物层位置不变',async()=>{
    assert.ok(!await button('移动并转为手动排布').isVisible());
    horizontal=await download('水平位移');
    assert.equal(horizontal.layers.find(l=>l.name===letters).mailuoLayoutMode,undefined);
    for(const n of initialDisplay.nodeDisplays.filter(n=>n.layerId==='layer:letters')){
      const moved=horizontal.nodeDisplays.find(item=>item.id===n.id);
      assert.deepEqual(moved.position,{x:n.position.x+12,y:n.position.y});
    }
    const unchanged=view=>view.nodeDisplays.filter(n=>n.layerId==='layer:people');
    assert.deepEqual(unchanged(horizontal),unchanged(initialDisplay));
    assert.deepEqual(horizontal.relationDisplays,initialDisplay.relationDisplays);
  });
  function shifted(y){
    const graph=structuredClone(horizontal);
    for(const n of graph.nodeDisplays)if(n.layerId==='layer:letters')n.position.y+=y;
    return graph;
  }
  await step('垂直移动 -6，只有通信层的坐标改变',async()=>{
    const y=selected.getByLabel('垂直位移');
    await y.fill('-6');await y.press('Tab');
    assert.deepEqual(await download('二维位移'),shifted(-6));
  });
  await step('撤销垂直位移，水平位移仍在，再重做',async()=>{
    await history('撤销');
    assert.deepEqual(await download('仅水平位移'),shifted(0));
    await history('重做');
    assert.deepEqual(await download('恢复二维位移'),shifted(-6));
  });

  await step('向已有两人和连线的人物层复制，检查冲突阻止提交',async()=>{
    await pair(letters);
    await button('复制到图层',selected).click();
    await choose(copy.getByLabel('复制到'),'人物');
    await button('预览复制',copy).click();
    await preview('复制预览').waitFor();
    assert.ok(await button('确认复制',copy).isDisabled());
    for(const name of people)assert.ok((await copy.innerText()).includes(name));
  });
  await step('改为新建书信选读层，再次预览并核对共享引用',async()=>{
    await choose(copy.getByLabel('复制到'),'新建图层');
    await copy.getByLabel('新图层名称').fill(reading);
    await button('预览复制',copy).click();
    await copy.getByText('查看将复制的关系',{exact:true}).click();
    assert.match(await copy.innerText(),/2 个节点显示和 1 条关系/);
    assert.match(await copy.getByRole('list',{name:'将复制的关系'}).innerText(),/引用已有关系/);
  });
  let copied;
  await step('确认复制，核对新增两处显示共用原关系',async()=>{
    await button('确认复制',copy).click();
    await layer(reading).waitFor();
    copied=await download('复制后');
    assert.equal(copied.nodeDisplays.length,6);
    assert.equal(copied.relationDisplays.length,3);
  });

  const inLayer=(view,name)=>view.layers.find(layer=>layer.name===name).id;
  const movedNodes=(view,name)=>view.nodeDisplays.filter(node=>node.layerId===inLayer(view,name));
  const movedRelations=(view,name)=>view.relationDisplays.filter(edge=>edge.layerId===inLayer(view,name));
  const checkPair=(view,name)=>{
    const nodes=movedNodes(view,name),relations=movedRelations(view,name);
    assert.equal(nodes.length,2);
    assert.equal(relations.length,1);
    const [edge]=relations;
    assert.equal(edge.relationId,initial.relations[0].id);
    assert.equal(edge.branches.length,6);
    for(const item of initial.relations[0].mailuoSemantics.items){
      for(const [role,[id]] of Object.entries(item.roles)){
        const branch=edge.branches.find(b=>b.semanticId===item.id&&b.role===role);
        assert.equal(branch?.participantId,id);
        assert.equal(branch.nodeDisplayId,nodes.find(n=>n.entityId===id).id);
      }
    }
  };
  await step('撤销复制移除新层，重做后核对两端与六条分支',async()=>{
    checkPair(copied,reading);
    await history('撤销');
    assert.deepEqual(await download('撤销复制'),shifted(-6));
    await history('重做');
    assert.deepEqual(await download('重做复制'),copied);
  });
  let ready;
  await step('新建书信归档层，专门接收选读层的节点',async()=>{
    await button('新建图层').click();
    const editor=page.getByRole('complementary',{name:'图层编辑器'});
    await editor.getByLabel('新图层名称').fill(archive);
    await button('添加图层',editor).click();
    await layer(archive).waitFor();
    await button('关闭编辑面板').click();
    ready=await download('剪切前');
    assert.deepEqual(ready.nodeDisplays,copied.nodeDisplays);
    assert.deepEqual(ready.relationDisplays,copied.relationDisplays);
  });
  await step('选中选读层的两人并剪切，先取消剪切',async()=>{
    await pair(reading);
    await button('剪切选中显示',selected).click();
    await button('取消剪切').click();
    await button('粘贴已剪切节点').waitFor({state:'hidden'});
    assert.deepEqual(await download('取消剪切'),ready);
  });
  await step('再次剪切，预览粘贴到已有两人显示的人物层',async()=>{
    await button('剪切选中显示',selected).click();
    await button('粘贴已剪切节点').click();
    await choose(paste.getByLabel('目标图层'),'人物');
    await button('预览粘贴',paste).click();
    await preview('粘贴预览').waitFor();
    for(const name of people)assert.ok((await paste.innerText()).includes(name+' 在目标层已有显示'));
    assert.ok(await button('确认粘贴',paste).isDisabled());
  });
  await step('改为归档层，偏移 20 和 15，核对受影响的连线',async()=>{
    await choose(paste.getByLabel('目标图层'),archive);
    assert.ok(!await preview('粘贴预览').isVisible());
    await paste.getByLabel('水平位移').fill('20');
    await paste.getByLabel('垂直位移').fill('15');
    await button('预览粘贴',paste).click();
    await preview('粘贴预览').waitFor();
    assert.match(await paste.innerText(),/移动 2 个节点显示，影响 1 条关系显示/);
    assert.ok(await button('确认粘贴',paste).isDisabled());
    const reason=await preview('粘贴预览').getByRole('alert').innerText();
    assert.match(reason,/通信、师生、共同研究/);
    assert.match(reason,/连线属于「书信选读」层/);
    assert.match(reason,/复制到图层/);
  });
  await step('取消受阻的剪切，核对原连线和各层位置均未改变',async()=>{
    await button('取消',paste).click();
    await button('取消剪切').click();
    assert.deepEqual(await download('整组剪切未提交'),ready);
  });

  // A node-only move may not move an existing line. Copy one appearance at a
  // time to make independent, unconnected appearances for the paste workflow.
  for(const name of people){
    await step('单独复制'+name+'到归档层，预览中列出不会复制的连线',async()=>{
      const list=preview('「'+reading+'」的节点和关系');
      await list.getByRole('button',{name:new RegExp('^'+name)}).click();
      await button('复制到图层',selected).click();
      await choose(copy.getByLabel('复制到'),archive);
      await button('预览复制',copy).click();
      await copy.getByText('查看不会复制的关系',{exact:true}).click();
      assert.match(await copy.innerText(),/1 个节点显示和 0 条关系/);
      assert.match(await copy.getByRole('list',{name:'不会复制的关系'}).innerText(),/书信选读/);
    });
    await step('只保留'+name+'的显示，核对原记录仍共享',async()=>{
      await button('确认复制',copy).click();
      await copy.waitFor({state:'hidden'});
    });
  }
  await step('将人物层切换为自动排布，核对其他层的手动坐标',async()=>{
    await button('「人物」的更多操作').click();
    await page.getByRole('menuitem',{name:'编辑名称和定义'}).click();
    const editor=page.getByRole('complementary',{name:'图层编辑器'});
    await editor.getByRole('checkbox',{name:'自动排布',exact:true,checked:false}).click();
    await button('启用自动排布',page.getByRole('dialog',{name:'启用自动排布'})).click();
    await editor.getByRole('checkbox',{name:'自动排布',exact:true,checked:true,disabled:false}).waitFor();
    await button('关闭编辑面板').click();
    const automatic=await download('自动人物层');
    assert.equal(automatic.layers.find(l=>l.name==='人物').mailuoLayoutMode,'auto');
    assert.ok(movedNodes(automatic,'人物').every(n=>!n.position));
    for(const name of [letters,reading])assert.deepEqual(movedNodes(automatic,name),movedNodes(ready,name));
  });
  let unlinked,pasted;
  await step('选中归档层两处独立显示，下载核对未复制关系',async()=>{
    await pair(archive);
    unlinked=await download('无连线副本');
    assert.equal(unlinked.nodeDisplays.length,8);
    assert.equal(movedNodes(unlinked,archive).length,2);
    assert.deepEqual(unlinked.relationDisplays,ready.relationDisplays);
  });
  await step('将归档层两人剪切到人物层，调整位置并查看同一对象冲突',async()=>{
    await button('剪切选中显示',selected).click();
    await button('粘贴已剪切节点').click();
    await choose(paste.getByLabel('目标图层'),'人物');
    await paste.getByLabel('水平位移').fill('20');
    await paste.getByLabel('垂直位移').fill('15');
    await button('预览粘贴',paste).click();
    await preview('粘贴预览').waitFor();
    assert.ok(await button('确认粘贴',paste).isDisabled());
  });
  await step('逐人选择保留两次显示，重新预览后才可确认',async()=>{
    for(const name of people)await choose(paste.getByLabel(new RegExp(name+' 在目标层已有显示')),'保留两次显示');
    assert.ok(await button('确认粘贴',paste).isDisabled());
    await button('预览粘贴',paste).click();
    await paste.getByText('调整选择后再次预览。').waitFor({state:'hidden'});
    assert.match(await paste.innerText(),/移动 2 个节点显示，影响 0 条关系显示/);
  });
  const layout=page.getByRole('dialog',{name:'切换为手动排布'});
  await step('确认粘贴，检查即将改变排布的目标层',async()=>{
    await button('确认粘贴',paste).click();
    await layout.getByText('人物',{exact:true}).waitFor();
  });
  await step('取消排布变更，保留粘贴计划',async()=>{
    await button('取消',layout).click();
    await layout.waitFor({state:'hidden'});
    assert.ok(await button('确认粘贴',paste).isEnabled());
    assert.equal(await paste.getByLabel('水平位移').inputValue(),'20');
  });
  await step('再次确认粘贴并转为手动排布，核对身份、坐标和未移动的分支',async()=>{
    await button('确认粘贴',paste).click();
    await button('移动并转为手动排布',layout).click();
    await paste.waitFor({state:'hidden'});
    await button('粘贴已剪切节点').waitFor({state:'hidden'});
    pasted=await download('粘贴后');
    assert.equal(movedNodes(pasted,archive).length,0);
    assert.equal(movedNodes(pasted,'人物').length,4);
    assert.equal(pasted.layers.find(layer=>layer.name==='人物').mailuoLayoutMode,'manual');
    const before=await positions('无连线副本');
    for(const node of movedNodes(unlinked,archive)){
      const after=pasted.nodeDisplays.find(item=>item.id===node.id);
      assert.equal(after.layerId,inLayer(pasted,'人物'));
      assert.equal(after.entityId,node.entityId);
      const start=before.get(node.id);
      assert.deepEqual(after.position,{x:start.x+20,y:start.y+15});
    }
    assert.deepEqual(pasted.relationDisplays,unlinked.relationDisplays);
    for(const name of [letters,reading])assert.deepEqual(movedNodes(pasted,name),movedNodes(ready,name));
  });
  await step('一次撤销整批粘贴及手动排布，重做后核对所有图层',async()=>{
    await history('撤销');
    assert.deepEqual(await download('撤销粘贴'),unlinked);
    await history('重做');
    assert.deepEqual(await download('重做粘贴'),pasted);
  });

  for(const [scope,command,confirm] of [['显示','移除选中显示','确认移除显示'],['节点','删除共享节点','确认删除节点']]){
    let blocked=false;
    await step('预览批量'+command+'，核对影响范围',async()=>{
      await pair(reading);
      await button(command,selected).click();
      const alert=review.getByRole('alert').first();
      await button(confirm,review).or(alert).first().waitFor();
      if(await alert.isVisible()){
        issues.push(command+'被阻止：'+await alert.innerText());
        blocked=true;
      }else{
        const text=await review.innerText();
        assert.match(text,/选择了 2 处显示、2 个不同的共享节点/);
        for(const name of people)assert.ok(text.includes(name));
        assert.match(text,scope==='显示'?/1 处无剩余分支的关系显示/:/将删除 2 个共享节点/);
      }
    });
    if(blocked){
      await step('关闭未通过的预览，确认没有部分删除',async()=>{
        await button('取消',review).click();
        assert.deepEqual(await download(scope+'预览未提交'),pasted);
      });
      continue;
    }
    await step('确认批量'+command+'，通过下载核对其余数据',async()=>{
      await button(confirm,review).click();
      await review.waitFor({state:'hidden'});
      const displays=scope==='显示';
      const changed=await download(command,displays?verified:null);
      const keep=node=>displays&&node.layerId!==inLayer(pasted,reading);
      assert.deepEqual(changed.nodeDisplays,pasted.nodeDisplays.filter(keep));
      assert.deepEqual(changed.relationDisplays,pasted.relationDisplays.filter(keep));
      assert.deepEqual(changed.layers,pasted.layers);
    });
    await step('撤销批量'+command+'，核对所有显示和关系完整恢复',async()=>{
      await history('撤销');
      assert.deepEqual(await download('撤销'+command),pasted);
    });
  }
  assert.deepEqual(await readFile(original),bytes);
  assert.deepEqual(await readFile(sample),bytes);
  assert.deepEqual(issues,[]);
}
