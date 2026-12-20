import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {readingDiagram} from '../fixtures/reading-diagrams.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {settle} from '../authoring/files.mjs';

export async function openDiagram(ctx,kind,sharedAt){
  const {bytes,workspace}=await readingDiagram(kind,sharedAt),file=join(ctx.dir,kind+(sharedAt===undefined?'':'-'+sharedAt)+'.mlproj');
  await writeFile(file,bytes);
  await ctx.openProject(file);
  await ctx.page.mouse.move(5,95);
  await settle(ctx.page);
  return workspace;
}

// DOM textContent also includes characters clipped by ellipsis and line-clamp.
export async function titles(page){
  return page.locator('.spatial-label[data-kind=record][data-visible=true]').evaluateAll(nodes=>nodes.map(el=>{
    const part=el.querySelector('.spatial-label-text'),range=document.createRange();
    range.selectNodeContents(part);
    const bounds=el.getBoundingClientRect(),viewport=el.parentElement.getBoundingClientRect();
    const lines=[...range.getClientRects()];
    // Plain captions ellipsize the padded container. Captions beside a
    // relation number and wrapped captions clip the inner text element.
    const complete=lines.length>0&&el.scrollWidth<=el.clientWidth+1&&part.scrollHeight<=part.clientHeight+1&&part.scrollWidth<=part.clientWidth+1&&lines.every(r=>
      [bounds,viewport].every(b=>r.x>=b.x-1&&r.y>=b.y-1&&r.right<=b.right+1&&r.bottom<=b.bottom+1));
    return {id:el.dataset.renderId,title:part.textContent,complete,lines:lines.length,
      x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height};
  }));
}

export async function assertHint(page,selector,expected){
  const tip=page.locator(selector);
  await tip.waitFor();
  assert.deepEqual((await tip.innerText()).split('\n').sort(),[...expected].sort());
  const covered=await tip.evaluate(el=>{
    const r=el.getBoundingClientRect(),canvas=document.querySelector('main .spatial-canvas-host');
    const view=canvas.getBoundingClientRect();
    if(r.left<0||r.right>innerWidth||r.top<0||r.bottom>innerHeight)return ['outside window'];
    if(el.hasAttribute('data-in-gutter')){
      if(r.right>view.left&&r.left<view.right)return ['over canvas'];
    }else if(r.left<view.left||r.right>view.right||r.top<view.top||r.bottom>view.bottom)return ['outside canvas'];
    if(el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1)return ['clipped'];
    return [...canvas.querySelectorAll(
      '.spatial-label[data-visible=true],[data-authored-edge-label],[data-link-mark]')].filter(item=>{
        if(getComputedStyle(item).visibility==='hidden')return false;
        const b=item.getBoundingClientRect();
        return r.left<b.right&&r.right>b.left&&r.top<b.bottom&&r.bottom>b.top;
      }).map(item=>item.textContent||item.dataset.linkMark);
  });
  assert.deepEqual(covered,[]);
}

export async function run(ctx){
  const {page,step,width,dir,button}=ctx;
  const w=await openDiagram(ctx,'novel');
  const positions=await titles(page);
  const view=w.views[0],config=view.authoredDisplay;
  await step('逐字检查 33 个主题的可读范围',async()=>{
    await writeFile(join(dir,'titles.json'),JSON.stringify(positions,null,2));
    assert.equal(new Set(positions.map(n=>n.id)).size,33);
    assert.ok(positions.filter(n=>n.complete).length>=(width===1024?22:33));
    assert.ok(positions.some(n=>n.complete&&n.lines>=2));
  });
  await step('省略标题悬停读全，移开后原位保留',async()=>{
    for(const item of positions.filter(n=>!n.complete)){
      await page.mouse.move(item.x+.65*item.width,item.y+item.height/2);
      await assertHint(page,'[data-full-title]',[item.title]);
      const current=(await titles(page)).find(n=>n.id===item.id);
      assert.deepEqual(current,item);
      await page.mouse.move(5,95);
      await page.locator('[data-full-title]').waitFor({state:'hidden'});
    }
  });
  await step('从实际连线找到名称，核对两端并移出',async()=>{
    const scene=await inspectLayer(page,w,'主题');
    const target=scene.relations.find(r=>r.click);
    assert.ok(target,'图上应有一条不被其他线和标题覆盖的线段');
    const display=config.relationDisplays.find(d=>d.id===target.displayId);
    await page.mouse.move(target.click.x,target.click.y);
    await page.locator('[data-relation-caption][data-traced]').waitFor();
    assert.equal(await page.locator('[data-relation-trace]').getAttribute('data-relation-trace'),display.id);
    const expected=display.branches.map(b=>w.records.find(r=>r.id===b.participantId).fields.name);
    await assertHint(page,'[data-relation-endpoints]',expected);
    const traced=await page.locator('.spatial-label[data-traced] .spatial-label-text').allTextContents();
    assert.deepEqual(traced.sort(),expected.sort());
    assert.equal(await page.getByRole('region',{name:'关系详情'}).count(),0);
  });
  await step('移出清除追踪，笔记按钮不挤动标题',async()=>{
    await page.mouse.move(5,95);
    await page.locator('[data-relation-trace]').waitFor({state:'hidden'});
    await settle(page);
    assert.deepEqual(await titles(page),positions);
    const badge=button('读取 修订真相 的正文、笔记或引文');
    const pos=await badge.boundingBox();
    const title=positions.find(p=>p.title==='修订真相');
    assert.ok(pos&&Math.abs(pos.x-title.x)<1&&Math.abs(pos.y-title.y)<1);
    await badge.click();
    await page.getByText('试读笔记 · 修订真相。有关说法仍需与原稿核对。',{exact:false}).first().waitFor();
  });
}
