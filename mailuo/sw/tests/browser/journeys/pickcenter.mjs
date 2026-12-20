// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs pickcenter /tmp/pick-center 1440
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {titles} from './readingdensity.mjs';
import {download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,dir,button,step,openProject}=ctx;
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source),input=join(dir,'选择与居中.mlproj');
  const {workspace}=await decodeProject(bytes);
  await writeFile(input,bytes,{flag:'wx'});
  const observations=[];
  async function image(){
    await page.mouse.move(5,100);
    await page.waitForTimeout(800);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    const result=await page.evaluate(()=>{
      const {camera,viewOffset,selectedId}=window.__spatialDebug.snapshot();
      const {nodes,readingSubjectRenderId,readingLayerId,readingLinks,trailRenderIds,nextRenderId}=window.__spatialDebug.diagnose();
      const rect=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const points=nodes.filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>({
        id:n.entityId,render:n.renderId,layer:n.layerId,x:n.screen.x+rect.left,y:n.screen.y+rect.top,
        error:Math.hypot(n.screen.x-viewOffset.x-viewOffset.width/2,n.screen.y-viewOffset.y-viewOffset.height/2)
      }));
      return {camera,selectedId,readingSubjectRenderId,readingLayerId,points,trailRenderIds,nextRenderId,next:readingLinks[0]?.toRenderId};
    });
    observations.push(result);
    await writeFile(join(dir,'picks.json'),JSON.stringify(observations,null,2));
    return result;
  }
  const details=button('详情');
  const point=(frame,id)=>frame.points.find(n=>n.render===id||n.id===id);
  async function pick(id,kind,center){
    const before=await image(),target=point(before,id);
    assert.ok(target,'画布缺少 '+id);
    const click=el=>center?el.dblclick():el.click();
    if(kind==='目录'||kind==='键盘'){
      const list=page.getByRole('region',{name:'「科学发现」的节点和关系'});
      const entry=button(workspace.records.find(r=>r.id===target.id).fields.name,list);
      if(kind==='键盘'){
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Shift+Tab');
        assert.equal(await entry.evaluate(el=>el===document.activeElement),true,'目录焦点应按数组顺序到达光学');
        await page.keyboard.press('Enter');
      }else await click(entry);
    }else{
      let {x,y}=target;
      if(kind==='标题'){
        const anchor=await page.evaluate(key=>{
          const el=Array.from(document.querySelectorAll('.spatial-label')).find(e=>e.dataset.renderId===key);
          const box=el?.getBoundingClientRect();
          return box?.width&&box.height?{x:box.left+box.width/2,y:box.top+box.height/2}:undefined;
        },target.render);
        assert.ok(anchor,'缺少标题 '+id);
        ({x,y}=anchor);
      }
      if(center)await page.mouse.dblclick(x,y);
      else await page.mouse.click(x,y);
    }
    await page.waitForFunction(id=>window.__spatialDebug?.snapshot()?.selectedId===id,target.id);
    const after=await image(),chosen=point(after,target.render);
    assert.ok(chosen,'选中显示应留在场景中');
    if(after.readingSubjectRenderId)assert.equal(after.readingSubjectRenderId,target.render);
    if(center){
      assert.ok(chosen.error<1,'中心偏差 '+chosen.error);
      for(const key of ['yaw','pitch','distance','zoom'])assert.ok(Math.abs(before.camera[key]-after.camera[key])<1e-5,key);
    }else{
      assert.deepEqual(after.camera,before.camera,'单击不得移动镜头');
      assert.ok(Math.hypot(target.x-chosen.x,target.y-chosen.y)<1,'单击不得重排节点');
    }
    return after;
  }
  await openProject(input,{read:true});
  await step('逐层展开，单击彗星节点，不打开详情或移动镜头',async()=>{
    await pick('guide:comet','标记',false);
    assert.equal(await details.getAttribute('aria-expanded'),'false');
  });
  await step('双击彗星标记，在当前可用画布居中',async()=>{
    await pick('guide:comet','标记',true);
    assert.equal(await details.getAttribute('aria-expanded'),'false');
  });
  await step('展开详情，单击引力标题，右侧内容随选择更新',async()=>{
    await details.click();
    await pick('guide:gravity','标题',false);
    await page.getByRole('heading',{name:'用引力解释天体运动',exact:true}).waitFor();
  });
  await step('双击引力标题，详情打开时仍按可见区域居中',async()=>{
    await pick('guide:gravity','标题',true);
  });
  const enter=button('向下读'),back=button('沿来路返回');
  let origin,preview;
  await step('切换俯视，点选下层预览，仅改选择',async()=>{
    await details.click();
    await button('俯视').click();
    const before=await image();
    origin=before;
    assert.ok(before.next);
    preview=point(before,before.next);
    const after=await pick(before.next,'标记',false);
    assert.equal(after.readingLayerId,before.readingLayerId);
    const label=(await titles(page)).find(l=>l.id===preview.render);
    assert.ok(label?.complete,'单击后仍能读到落点名称');
    assert.equal(await enter.isEnabled(),true);
    assert.ok((await enter.innerText()).includes(label.title),'向下读仍指向预览的落点');
    assert.equal(after.nextRenderId,preview.render,'滚轮不能越过预览层');
    assert.equal(after.next,undefined,'预览期间不画从下一层出发的线');
  });
  await step('从预览继续向下，再返回原位置，来路不重复',async()=>{
    await enter.click();
    const landing=await image();
    assert.equal(landing.readingLayerId,preview.layer);
    assert.equal(landing.readingSubjectRenderId,preview.render);
    await back.click();
    const restored=await image();
    assert.equal(restored.readingLayerId,origin.readingLayerId);
    assert.equal(restored.readingSubjectRenderId,origin.readingSubjectRenderId);
    assert.deepEqual(restored.camera,origin.camera);
    await pick(preview.render,'标记',false);
  });
  await step('双击下层标记，将对应显示移至中心',async()=>{
    const current=await image();
    const centered=await pick(current.readingSubjectRenderId,'标记',true);
    assert.equal(centered.readingLayerId,preview.layer);
  });
  await step('切回逐层展开，核对沿作者路线点选的来路',async()=>{
    await button('逐层展开').click();
    const pyramid=await image();
    assert.equal(pyramid.trailRenderIds.at(-1),origin.readingSubjectRenderId);
    assert.equal(pyramid.readingSubjectRenderId,preview.render);
  });
  await step('进入聚焦，单击邻居时保留当前布局，双击才居中',async()=>{
    await button('聚焦').click();
    const before=await image(),peer=before.points.find(n=>n.render!==before.readingSubjectRenderId);
    assert.ok(peer,'聚焦视图应有可选邻居');
    await pick(peer.render,'标记',false);
    await pick(peer.render,'标记',true);
  });
  await step('进入全图，单击和双击不改变总览比例',async()=>{
    await button('全图').click();
    await pick('guide:light','标记',false);
    await pick('guide:gravity','标记',true);
  });
  await step('从首页重新打开相同项目，准备验证编辑',async()=>{
    await button('返回工作区首页').click();
    await button('打开项目').waitFor();
  });
  await openProject(input);
  await step('在编辑器单击左侧光学节点，检查选择和视窗',async()=>{
    await pick('guide:light','标记',false);
  });
  await step('双击光学节点，保持编辑尺度和图层位置',async()=>{
    await pick('guide:light','标记',true);
  });
  await step('展开科学发现目录，单击引力条目只更新选择',async()=>{
    await button('展开「科学发现」的内容').click();
    await pick('guide:gravity','目录',false);
  });
  await step('双击目录中的彗星条目，画布定位到对应显示',async()=>{
    await pick('guide:comet','目录',true);
  });
  await step('用 Shift+Tab 回到光学条目，按回车键定位',async()=>{
    await pick('guide:light','键盘',true);
  });
  await step('下载核对选择与居中没有改写项目数据',async()=>{
    assert.deepEqual(await download(ctx,'检查坐标'),workspace);
    assert.deepEqual(await readFile(source),bytes);
  });
}
