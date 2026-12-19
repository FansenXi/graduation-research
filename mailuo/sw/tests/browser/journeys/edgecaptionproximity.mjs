import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,settle,config} from '../authoring/files.mjs';
import {storyOutline,storyLinks,storyMarker} from '../fixtures/story-outline.mjs';

function distance(p,a,b){
  const dx=b.x-a.x,dy=b.y-a.y;
  const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));
  return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);
}

async function capture({page,dir},name){
  const result=await page.evaluate(()=>{
    const scene=window.__spatialDebug.diagnose(),snapshot=window.__spatialDebug.snapshot();
    const canvas=document.querySelector('.spatial-canvas-host canvas').getBoundingClientRect();
    const rect=e=>{
      const r=e.getBoundingClientRect();
      return {x:r.x-canvas.x,y:r.y-canvas.y,width:r.width,height:r.height};
    };
    const labels=[...document.querySelectorAll('.spatial-label')].map(e=>({
      renderId:e.dataset.renderId,text:e.querySelector('.spatial-label-text')?.textContent,
      visible:e.dataset.visible==='true',rect:rect(e),
    }));
    const captions=[...document.querySelectorAll('[data-relation-caption]')].map(e=>{
      const s=getComputedStyle(e);
      return {
        renderId:e.dataset.authoredEdgeLabel,text:e.textContent,mark:e.querySelector('[data-link-mark]')?.dataset.linkMark,
        fontPx:Number.parseFloat(s.fontSize),placement:e.dataset.placement,source:e.dataset.placementSource,
        visible:s.visibility==='visible'&&s.display!=='none',clipped:e.scrollWidth>e.clientWidth||e.scrollHeight>e.clientHeight,
        rect:rect(e),
      };
    });
    const marks=[...document.querySelectorAll('[data-link-end]')].map(e=>({end:e.dataset.linkEnd,key:e.dataset.linkMark}));
    const leaders=[...document.querySelectorAll('[data-relation-leader]')].map(e=>({
      renderId:e.dataset.relationLeader,transform:e.style.transform,width:e.style.width,
    }));
    return {scene,snapshot,canvas:{x:canvas.x,y:canvas.y,width:canvas.width,height:canvas.height},labels,captions,marks,leaders};
  });
  await writeFile(join(dir,name+'.json'),JSON.stringify(result,null,2));
  return result;
}

function verifyLeader(state,title,hub,endpoints){
  const leader=state.leaders.find(l=>l.renderId===title.renderId);
  const match=leader?.transform.match(/^translate\(([-\d.]+)px,\s*([-\d.]+)px\) rotate\(([-\d.]+)rad\)$/);
  assert.ok(match,'引线应连接当前关系标题');
  const anchor={x:Number(match[1]),y:Number(match[2])+.5},angle=Number(match[3]),length=Number.parseFloat(leader.width);
  const end={x:anchor.x+Math.cos(angle)*length,y:anchor.y+Math.sin(angle)*length};
  assert.ok(Math.min(...endpoints.map(p=>distance(anchor,hub,p)))<1.5,'引线从自身分支出发');
  assert.ok(length<60,'引线长度 '+length+'px');
  const box=title.rect;
  assert.ok(end.x>=box.x-2&&end.x<=box.x+box.width+2&&end.y>=box.y-2&&end.y<=box.y+box.height+2,'引线连接标题边缘');
  for(const label of state.labels.filter(l=>l.visible))for(let i=0;i<=30;i++){
    const t=i/30,x=anchor.x+(end.x-anchor.x)*t,y=anchor.y+(end.y-anchor.y)*t,r=label.rect;
    assert.ok(!(x>=r.x&&x<=r.x+r.width&&y>=r.y&&y<=r.y+r.height),'引线穿过标题 '+label.text);
  }
}

export async function run(ctx){
  const {page,button,step,dir}=ctx;
  await page.setViewportSize({width:1280,height:800});
  await step('从首页粘贴大纲建立故事图',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    await dialog.getByLabel('大纲内容').fill(storyOutline);await button('添加',dialog).click();
    await dialog.waitFor({state:'hidden'});await settle(page);await capture(ctx,'outline');
  });
  await step('按画布上的两个端点依次创建两条命名关系',async()=>{
    await storyLinks(ctx);
    await capture(ctx,'two-relations');
  });
  await step('选中无关主题后，关系标题与两端编号仍在关系附近',async()=>{
    await button('退出连线').click();
    const last=await storyMarker(page,'真相在车站揭晓');
    await page.mouse.click(last.x,last.y);await settle(page);
    const state=await capture(ctx,'proximity');
    const title=state.captions.find(c=>c.text.includes('藏起'));
    assert.ok(title?.visible,JSON.stringify(state.captions));assert.ok(!title.clipped,'关系名称完整显示');
    assert.ok(title.fontPx>=11,'关系标题字号 '+title.fontPx+'px');
    const [,view,display]=JSON.parse(title.renderId);
    const screen=id=>state.scene.nodes.find(n=>n.renderId===id)?.screen;
    const hub=screen(JSON.stringify(['relation-display',view,display]));
    const endpointNames=['店主：守护秘密的老人','夹在书里的无署名信'];
    const endpointIds=endpointNames.map(n=>state.labels.find(l=>l.text===n)?.renderId);
    const endpoints=endpointIds.map(screen);
    assert.ok(hub&&endpoints.every(Boolean),JSON.stringify({hub,endpoints}));
    assert.ok(title.mark,'关系标题应保留编号');
    assert.deepEqual(state.marks.filter(m=>m.key===title.mark).map(m=>m.end).sort(),[...endpointIds].sort());
    const center={x:title.rect.x+title.rect.width/2,y:title.rect.y+title.rect.height/2};
    const near=Math.min(...endpoints.map(p=>distance(center,hub,p)));
    await writeFile(join(dir,'proximity-metric.json'),JSON.stringify({
      title,hub,endpoints,center,distanceToOwnBranch:near,leaders:state.leaders,
    },null,2));
    assert.notEqual(title.placement,'margin','关系标题应在自己的关系附近');
    assert.ok(near<90,'关系标题距自身分支 '+near.toFixed(1)+'px');
    if(title.placement==='leader')verifyLeader(state,title,hub,endpoints);
  });
  await step('点击关系标题，检查关系与编号未改变',async()=>{
    const before=await capture(ctx,'before-title-click'),title=before.captions.find(c=>c.text.includes('藏起'));
    await page.locator('[data-relation-caption]').filter({hasText:'藏起'}).click();await settle(page);
    const after=await capture(ctx,'after-title-click'),selected=after.captions.find(c=>c.renderId===title.renderId);
    assert.ok(selected?.visible&&selected.text===title.text&&selected.mark===title.mark,'点击保留该关系及编号');
    const w=await download(ctx,'story');assert.equal(w.records.length,18);assert.equal(w.relations.length,2);
    const displays=config(w).relationDisplays;
    assert.equal(displays.length,2);assert.ok(displays.every(d=>d.branches.length===2));
    const names=w.relations.flatMap(r=>r.mailuoSemantics.items.map(i=>w.schema.relationTypes.find(t=>t.id===i.relationTypeId)?.label));
    assert.deepEqual(names.sort(),['藏起','追查'].sort());
  });
}
