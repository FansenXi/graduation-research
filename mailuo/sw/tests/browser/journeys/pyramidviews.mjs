import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// Measure the nearest pair before either selection. A first click may
// descend to that layer, so read the new frame once for the second click.
export async function run({page,step,button,openProject,dir}){
  const view=page.getByRole('combobox',{name:'当前视图'});
  const main=page.getByRole('main');
  const canvas=main.locator('canvas:visible').first();
  const frames=[];
  async function measure(){
    await page.waitForTimeout(1200);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    const points=await canvas.evaluate(el=>{
      const box=el.getBoundingClientRect();
      return window.__spatialDebug.diagnose().nodes.filter(n=>n.kind==='record'&&n.frame?.visible)
        .map(n=>({id:n.renderId,layer:n.layerId,x:n.screen.x+box.left,y:n.screen.y+box.top}));
    });
    let distance=Infinity,pair;
    for(const [i,a] of points.entries())for(const b of points.slice(i+1)){
      if(a.layer!==b.layer)continue;
      const d=Math.hypot(a.x-b.x,a.y-b.y);
      if(d<distance){distance=d;pair=[a.id,b.id];}
    }
    const frame={view:await view.inputValue(),points,distance,pair};
    frames.push(frame);
    await writeFile(join(dir,'spacing.json'),JSON.stringify(frames,null,2));
    console.log(frame.view,points.length,'最小点距',distance);
    assert.ok(distance>=10&&pair);
    return frame;
  }
  await openProject('newton');
  const origin=await view.inputValue();
  await step('从编辑进入逐层预览',async()=>{
    await button('预览').click();
    await main.getByText('52 个可见节点',{exact:true}).waitFor({timeout:25000});
  });
  for(const [id,n] of [['view:principia-reading',32],['view:network',69]]){
    let first,current;
    await step('通过视图菜单切换到下一张图，预览全部 '+n+' 个节点',async()=>{
      await view.click();await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
      await button('返回编辑').waitFor();
      assert.equal(await view.inputValue(),id);
      // A shared record opens in focus. Use the reading control to restore
      // the full stack before measuring distances between all nodes.
      const stack=button('逐层展开');
      await stack.waitFor();
      if(await stack.getAttribute('aria-pressed')!=='true')await stack.click();
      await main.getByText(n+' 个可见节点',{exact:true}).waitFor({timeout:25000});
      await page.getByRole('button',{name:'逐层展开',pressed:true,exact:true}).waitFor();
      first=current=await measure();
      assert.equal(first.points.length,n);
    });
    for(const [i,target] of first.pair.entries())await step('点击最近一对中的第 '+(i+1)+' 个点，核对选中身份',async()=>{
      const p=current.points.find(item=>item.id===target);
      await page.mouse.move(p.x,p.y);await page.waitForTimeout(240);
      await page.mouse.click(p.x,p.y);await page.mouse.move(7,105);
      await page.waitForFunction(id=>Array.from(document.querySelectorAll('.spatial-label[data-selected="true"]'))
        .some(el=>el.dataset.renderId===id),target);
      const after=await measure();
      if(i===1)assert.deepEqual(after.points,current.points);
      current=after;
    });
  }
  await step('跨过两张预览图返回编辑，恢复第一张图的三项发现',async()=>{
    await button('返回编辑').click();
    await main.getByText('3 个可见节点',{exact:true}).waitFor({timeout:25000});
    assert.equal(await view.inputValue(),origin);
    await button('预览').waitFor();
  });
}
