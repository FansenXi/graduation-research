import assert from 'node:assert/strict';

// Freeze the initial projected centres before the first click. This works
// with any viewport size and never re-targets a moved marker during a run.
// The probe only observes rendered geometry. All input is via the mouse.
export async function run({page,step,button,openProject}){
  const main=page.getByRole('main');
  const inspector=page.getByRole('region',{name:'选中节点操作'});
  const total=main.getByText('52 个可见节点',{exact:true});
  const seen=new Set(),failures=[];
  await openProject('newton');
  await step('打开全图并停留在初始位置',async()=>{
    await button('全图').click();await total.waitFor({timeout:25000});
    await page.waitForTimeout(1600);
  });
  const area=await main.locator('canvas:visible').first().boundingBox();
  const toolbar=await button('适配视图').boundingBox();
  const subjects=main.locator('.spatial-label:visible');
  const initial=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes
    .filter(n=>n.kind==='record'&&n.frame?.visible&&n.screen?.inFront)
    .map(n=>({id:n.renderId,x:n.screen.x,y:n.screen.y})));
  assert.equal(initial.length,52);
  assert.equal(new Set(initial.map(n=>n.id)).size,initial.length);
  for(const target of initial){
    assert.ok(target.x>=0&&target.x<area.width&&target.y>=0&&target.y<area.height);
    const x=Math.round(area.x+target.x),y=Math.round(area.y+target.y);
    await step('按初始图位置点选 ('+x+', '+y+')',async()=>{
      await page.mouse.move(x,y);
      await page.waitForTimeout(200);
      await page.mouse.click(x,y);
      await page.mouse.move(8,100);
      await page.waitForTimeout(800);
      const selected=await subjects.evaluateAll(list=>list.filter(el=>{
        const style=getComputedStyle(el);
        return parseFloat(style.fontSize)>=15&&Number(style.opacity)>.95;
      }).map(el=>{
        const {left,top,right,bottom}=el.getBoundingClientRect();
        const range=document.createRange();
        range.selectNodeContents(el.querySelector('.spatial-label-text'));
        const fragments=[...range.getClientRects()];
        const fits=fragments.length>0&&fragments.every(r=>r.left>=left-1&&r.right<=right+1&&r.top>=top-1&&r.bottom<=bottom+1);
        return {id:el.dataset.renderId,text:el.innerText.trim(),left,top,right,bottom,fits};
      }));
      const name=(await inspector.getByRole('heading').first().innerText({timeout:3000}).catch(()=>'' )).trim();
      const still=await page.evaluate(initial=>{
        const frame=new Map(window.__spatialDebug.diagnose().nodes.map(n=>[n.renderId,n]));
        return initial.every(({id,x,y})=>{
          const n=frame.get(id);
          return n?.frame?.visible&&n.screen?.inFront&&Math.hypot(x-n.screen.x,y-n.screen.y)<1;
        });
      },initial);
      const s=selected[0];
      const valid=still&&await total.isVisible()&&name&&!seen.has(name)&&selected.length===1&&s.id===target.id&&s.text===name&&s.fits&&
        s.top>=toolbar.y+toolbar.height&&s.bottom<=area.y+area.height&&s.left>=area.x&&s.right<=area.x+area.width&&
        Math.hypot(Math.max(s.left-x,0,x-s.right),Math.max(s.top-y,0,y-s.bottom))<64;
      const result={x,y,name,still,expected:target.id,selected,valid:!!valid};
      console.log('点选',JSON.stringify(result));
      if(!valid)failures.push(result);
      seen.add(name);
    });
  }
  await step('核对 52 个不同对象、画布标题与右栏标题',async()=>{
    assert.deepEqual(failures,[]);
    assert.equal(seen.size,52);
  });
}
