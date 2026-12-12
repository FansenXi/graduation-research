import assert from 'node:assert/strict';

// Optional visual regression for the Newton sample. Coordinates (CSS pixels) were
// read from the first unselected full-view screenshot at each desktop size.
// Do not re-target a click from current app state. That would mask moving markers.
const map={
  1024:{
    columns:{3:[305,472,639],5:[271,372,472,572,673],6:[263,347,430,514,597,681],7:[257,329,400,472,544,615,687]},
    rows:[[3,132,119],[6,207,195],[5,258,246],[6,333,321],[6,384,372],[6,435,423],[7,510,498],[7,561,549],[6,612,600]],
  },
  1440:{
    columns:{3:[423,684,944],5:[371,528,684,840,996],6:[358,489,619,749,879,1009],7:[349,461,572,684,796,907,1019]},
    rows:[[3,157,142],[6,246,231],[5,307,293],[6,397,382],[6,457,443],[6,518,504],[7,608,593],[7,669,654],[6,730,715]],
  }
};

export async function run({page,step,button,openProject,width}){
  const {columns,rows}=map[width];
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
  for(const [n,even,odd] of rows)for(const [i,x] of columns[n].entries()){
    const y=i%2?odd:even;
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
        return {text:el.innerText.trim(),left,top,right,bottom,fits};
      }));
      const name=(await inspector.getByRole('heading').first().innerText({timeout:3000}).catch(()=>'' )).trim();
      const s=selected[0];
      const valid=await total.isVisible()&&name&&!seen.has(name)&&selected.length===1&&s.text===name&&s.fits&&
        s.top>=toolbar.y+toolbar.height&&s.bottom<=area.y+area.height&&s.left>=area.x&&s.right<=area.x+area.width&&
        Math.hypot(Math.max(s.left-x,0,x-s.right),Math.max(s.top-y,0,y-s.bottom))<64;
      const result={x,y,name,selected,valid:!!valid};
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
