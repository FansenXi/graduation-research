import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {gravity,printing,readingMap} from './linked.mjs';

export async function run(context){
  const {page,button,step,dir,width,openProject}=context;
  const {count,click,routes,selected,heading,fullTitle}=readingMap(context);
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source);
  const input=join(dir,'牛顿阅读测试副本.mlproj'),edited=join(dir,'牛顿移动后.mlproj');
  await writeFile(input,bytes,{flag:'wx'});
  const {workspace:original,manifest}=await decodeProject(bytes);
  const display=workspace=>workspace.views.find(view=>view.id===manifest.defaultViewId).authoredDisplay;
  const gravityId=original.records.find(record=>record.fields.name===gravity).id;
  const gravityNode=display(original).nodeDisplays.find(node=>node.entityId===gravityId);
  const movedId=gravityNode.id;
  assert.ok(gravityNode.fixed&&gravityNode.position);
  assert.equal(display(original).layers.find(layer=>layer.id===gravityNode.layerId).mailuoLayoutMode,undefined);
  const position=workspace=>display(workspace).nodeDisplays.find(node=>node.id===movedId).position;
  const files=page.getByRole('region',{name:'项目文件'});
  const guard=page.getByRole('dialog',{name:'未保存的修改'});
  const undo=button('撤销');
  // These are the centre markers in the original edit-mode screenshots at
  // the two supported window sizes. Never use a live projection to retarget.
  const [x,y]=width===1024?[472,345]:[684,411];
  const dx=36,dy=70;
  const download=async path=>{
    const pending=page.waitForEvent('download');
    await button('下载副本').click();
    await (await pending).saveAs(path);
    return (await decodeProject(await readFile(path))).workspace;
  };
  const measurements={};
  async function measure(key){
    await count(3);
    await page.waitForTimeout(1200);
    // Read-only observations of the actual rendered frames, including the
    // two untouched neighbours. Labels may move when a selection changes.
    const records=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes
      .filter(n=>n.kind==='record'&&n.frame?.visible)
      .map(n=>({id:n.entityId,x:n.screen.x,y:n.screen.y,world:n.frame.position})));
    assert.equal(records.length,3);
    measurements[key]=records;
    await writeFile(join(dir,'positions.json'),JSON.stringify(measurements,null,2));
    return records;
  }
  function checkDisplacements(before,after,dragged=false){
    for(const point of before){
      const now=after.find(item=>item.id===point.id);
      const move=dragged&&point.id===gravityId;
      const error=Math.hypot(now.x-point.x-(move?dx:0),now.y-point.y-(move?dy:0));
      assert.ok(error<3,'编辑画布上的位置偏差过大 '+point.id+' '+error+' px');
    }
  }
  await openProject(input);
  const initialUndo=await undo.isEnabled();
  let before,moved,saved;
  await step('记录原编辑画布上三个发现的位置，悬停确认引力',async()=>{
    before=await measure('initial');
    await page.mouse.move(x,y);await fullTitle(gravity,'hovered');
  });
  await step('点预览，确认默认逐层展开全部 52 个节点',async()=>{
    await button('预览').click();
    await page.getByRole('button',{name:'逐层展开',exact:true,pressed:true}).waitFor();
    await count(52);await page.waitForTimeout(1200);
    assert.ok(await undo.isDisabled());
  });
  await step('从画布点引力',()=>click(gravity,52));
  await step('沿右栏去向进入呈交与印刷决定',async()=>{
    await button('前往 小事件 · '+printing,routes).click();
    await selected(printing,52);
  });
  await step('返回编辑，核对三个节点复位、选择清空及撤销状态',async()=>{
    await button('返回编辑').click();
    await button('预览').waitFor();
    checkDisplacements(before,await measure('returned'));
    assert.equal(await heading(printing).isVisible(),false);
    assert.equal(await undo.isEnabled(),initialUndo);
  });
  await step('下载只读探索后的副本，核对所有视图、节点坐标和关系',async()=>{
    const viewed=await download(join(dir,'牛顿预览后.mlproj'));
    assert.deepEqual(viewed.views,original.views);
    assert.deepEqual(viewed.relations,original.relations);
  });
  await step('点移动，拖动原位置的引力节点向右 36、向下 70 像素',async()=>{
    await button('移动').click();
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:14});await page.mouse.up();
    const manual=page.getByRole('dialog',{name:'切换为手动排布'});
    const success=page.getByText('已移动 1 个节点显示',{exact:true});
    await manual.or(success).first().waitFor({timeout:25000});
    assert.equal(await manual.isVisible(),false,'科学发现层已有手动点位，拖动无需切换排布');
  });
  await step('拖动直接生效，核对引力位移和相邻发现的位置',async()=>{
    await heading(gravity).waitFor();
    moved=await measure('moved');
    checkDisplacements(before,moved,true);
  });
  await step('切回选择，下载核对另外 51 个显示、图层排布和关联未变',async()=>{
    await button('选择').click();
    saved=await download(edited);
    const old=display(original),current=display(saved);
    assert.notDeepEqual(position(saved),position(original));
    const others=config=>config.nodeDisplays.filter(node=>node.id!==movedId);
    assert.equal(others(current).length,51);
    assert.deepEqual(others(current),others(old));
    // First spatial edit persists each populated plane's transform. It must
    // not change the layout mode, depth, visibility or any previous transform.
    assert.equal(current.layers.length,old.layers.length);
    for(const [i,layer] of current.layers.entries()){
      const prior=old.layers[i];
      if(prior.mailuoLayerSpace||!old.nodeDisplays.some(n=>n.layerId===prior.id)){
        assert.deepEqual(layer,prior);
        continue;
      }
      const {mailuoLayerSpace:plane,...unchanged}=layer;
      assert.deepEqual(unchanged,prior);
      assert.equal(plane.format,'mailuo-authored-layer-space');
      assert.equal(plane.version,1);
      assert.ok([plane.scale,plane.originX,plane.originY].every(Number.isFinite)&&plane.scale>0);
    }
    assert.deepEqual(current.transitions,old.transitions);
    assert.deepEqual(current.relationDisplays,old.relationDisplays);
    assert.deepEqual(saved.relations,original.relations);
  });
  await step('通过项目文件选择打开项目，确认未写回原件',async()=>{
    await button('项目文件').click();
    await files.waitFor();
    assert.ok(await button('写回原文件',files).isDisabled());
    await button('打开项目',files).click();await guard.waitFor();
  });
  await step('通过文件选择器打开刚下载的项目，核对副本名称',async()=>{
    const choosing=page.waitForEvent('filechooser');
    await button('切换并打开',guard).click();
    await (await choosing).setFiles(edited);
    await guard.waitFor({state:'hidden'});
    await files.getByText(basename(edited),{exact:true}).waitFor();
  });
  await step('重开后核对三个节点的世界位置和已保存的作者坐标',async()=>{
    await button('关闭项目文件').click();
    if(await button('进入编辑').isVisible()){await button('进入编辑').click();await button('预览').waitFor();}
    const reopened=await measure('reopened');
    // Reopening can fit a new camera around the edited extent. The world
    // positions, saved local coordinates and route identities must persist.
    for(const point of moved){
      const now=reopened.find(item=>item.id===point.id);
      assert.ok(Math.hypot(...now.world.map((v,i)=>v-point.world[i]))<.001,'重开后节点位置有变 '+point.id);
    }
    const again=await download(join(dir,'牛顿重开核对.mlproj'));
    assert.deepEqual(again.views,saved.views);
    assert.deepEqual(await readFile(source),bytes);
    assert.deepEqual(await readFile(input),bytes);
  });
}
