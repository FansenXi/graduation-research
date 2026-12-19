import assert from 'node:assert/strict';
import {checkCanvasCount} from './canvas-count.mjs';
import {settle} from '../authoring/files.mjs';

export async function run({openProject,page,step,button}){
  await openProject('newton',{read:true});
  const reader=page.getByRole('region',{name:'记录内容'});
  const focus=button('聚焦'),all=button('全图');
  await step('直接打开彗星导读，核对末句和常用操作',async()=>{
    await checkCanvasCount(page,52);
    const title='预言彗星再次回归';
    await page.locator('button.spatial-content-badge[data-reading-entry]').and(page.getByRole('button',{name:new RegExp(title)})).click();
    await reader.getByRole('heading',{name:title,exact:true}).waitFor();
    await settle(page);
    assert.match(await reader.innerText(),/1680 年大彗星与此处的 1682 年彗星是不同个案。/);
    assert.equal(await reader.getByRole('button',{name:/展开说明/}).count(),0);
    const actions=['写笔记','比较','时间','转到编辑'];
    const positions=await Promise.all(actions.map(name=>button(name,reader).boundingBox()));
    assert.ok(positions.every(p=>p&&p.x>=0&&p.x+p.width<=page.viewportSize().width&&Math.abs(p.y-positions[0].y)<=2),JSON.stringify(positions));
  });
  await step('聚焦当前记录，核对全图数量与可见范围',async()=>{
    await focus.click();
    await settle(page);
    assert.equal(await focus.getAttribute('aria-pressed'),'true');
    const count=all.locator('.reading-total');
    assert.equal(await count.innerText(),'52');
    assert.ok(await count.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>0&&r.right<=innerWidth&&el.clientWidth>=el.scrollWidth-1&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}));
    const visible=parseInt(await page.locator('main .canvas-status-count').innerText(),10);
    assert.ok(visible>0&&visible<52);
  });
  await step('切回全图，核对相同记录和完整图层',async()=>{
    await all.click();
    await checkCanvasCount(page,52);
    await settle(page);
    assert.equal(await all.getAttribute('aria-pressed'),'true');
    assert.equal(await all.locator('.reading-total').count(),0);
    await reader.getByRole('heading',{name:'预言彗星再次回归',exact:true}).waitFor();
  });
}
