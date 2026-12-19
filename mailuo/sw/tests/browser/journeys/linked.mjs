import assert from 'node:assert/strict';

export const gravity='用引力解释天体运动',printing='1686 年呈交与印刷决定',halley='埃德蒙·哈雷';
export const letter='哈雷致牛顿：报告呈交和印刷决定';

// In a zoomed view the HUD counts record centres inside the canvas. Check
// that number independently from the full scene count after camera motion.
export async function viewportCount(page,total){
  // Damped zoom can continue after the cinematic animation ends. Compare
  // the HUD to live coordinates from the same poll, never to an old sample.
  const canvas=await page.locator('.spatial-canvas-host canvas:visible').first().elementHandle();
  const result=await page.waitForFunction(({canvas,total})=>{
    const debug=window.__spatialDebug;
    if(debug?.snapshot()?.animating!==false)return false;
    const nodes=debug.diagnose().nodes.filter(n=>n.kind==='record'&&n.frame?.visible);
    if(nodes.length!==total)return false;
    const inside=nodes.filter(({screen:p})=>p.inFront&&p.x>=0&&p.x<canvas.clientWidth&&p.y>=0&&p.y<canvas.clientHeight).length;
    const status=inside+' 个可见节点'+(inside<total?' / 共 '+total+' 个':'');
    return inside>0&&document.querySelector('main .canvas-status-count')?.textContent?.trim()===status&&{inside,status};
  },{canvas,total},{polling:120});
  const {inside,status}=await result.jsonValue();
  await result.dispose();
  await canvas.dispose();
  console.log(status);
  return inside;
}

// Double-click preserves zoom. Request an overview explicitly before
// walking to any of the newly revealed neighbours, including offscreen ones.
export async function focusAndFit(page,button,point,total){
  await page.mouse.dblclick(...point);
  await page.mouse.move(7,105);
  await page.waitForTimeout(900);
  await viewportCount(page,total);
  await button('适配视图').click();
  await page.mouse.move(7,105);
}

export function readingMap({page,button}){
  const main=page.getByRole('main');
  const panel=page.getByRole('region',{name:'选中节点操作'});
  const routes=panel.getByRole('group',{name:'层间导航'});
  const heading=name=>panel.getByRole('heading',{name,exact:true});
  const destination=name=>button('前往 著作、书信与手稿 · '+name,routes);
  const count=n=>main.getByText(n+' 个可见节点',{exact:true}).waitFor({timeout:25000});
  const label=name=>main.locator('.spatial-label:visible').filter({has:page.getByText(name,{exact:true})}).first();
  const center=async name=>{
    const box=await label(name).boundingBox();
    assert.ok(box,'画布上找不到标题「'+name+'」');
    return [box.x+box.width/2,box.y+box.height/2];
  };
  // A visible DOM string may still be ellipsized. Check the actual text fragments
  // against both the label's clipping rectangle and the visible canvas.
  async function fullTitle(name,state){
    const title=label(name).and(page.locator('[data-'+state+'="true"]'));
    await title.waitFor();
    const measurement=await title.evaluate(el=>{
      const text=document.createRange();
      text.selectNodeContents(el.querySelector('.spatial-label-text'));
      const box=el.getBoundingClientRect(),view=el.parentElement.getBoundingClientRect();
      const lines=[...text.getClientRects()];
      const clipped=lines.some(r=>[view,box].some(b=>
        r.left<b.left-1||r.top<b.top-1||r.right>b.right+1||r.bottom>b.bottom+1));
      const style=getComputedStyle(el);
      return {clipped,lines:lines.length,opacity:Number(style.opacity),width:box.width,height:box.height};
    });
    console.log(name,state,measurement);
    assert.ok(measurement.lines&&!measurement.clipped&&measurement.opacity>.85,'画布标题被裁切或过淡「'+name+'」');
  }
  async function selected(name,n,checkViewport){
    await heading(name).waitFor();
    if(!checkViewport)await count(n);
    await page.waitForTimeout(1150);
    if(checkViewport)await checkViewport(n);
    assert.equal(await button('展开名称',panel).isVisible(),false,'右栏未显示完整名称「'+name+'」');
    await fullTitle(name,'selected');
  }
  async function click(name,n){
    await page.mouse.click(...await center(name));
    await page.mouse.move(7,105);
    await selected(name,n);
  }
  // A single click selects a peer without moving the fan. Only a
  // double click requests a new centre and its neighbouring records.
  async function focus(name,n){
    await focusAndFit(page,button,await center(name),n);
    await selected(name,n);
  }
  return {main,panel,routes,heading,destination,count,center,fullTitle,selected,click,focus};
}

export async function run(context){
  const {page,button,step,openProject}=context;
  const {routes,heading,destination,count,center,fullTitle,selected,focus}=readingMap(context);
  const connection=page.getByRole('region',{name:'阅读路线'});
  const person='前往 人物 · '+halley;
  const book='《原理》1687 初版';
  const highlighted=target=>target.and(page.locator('[data-highlighted="true"]'));
  const appearance=target=>target.evaluate(el=>{
    const {color,backgroundColor,boxShadow,fontWeight,outline}=getComputedStyle(el);
    return {color,backgroundColor,boxShadow,fontWeight,outline};
  });
  // Project the two visible markers once. This straight route must be
  // selectable at the same midpoint through hover, open and close, without
  // asking the hit tester where to click.
  let midpoint;
  async function marker(name){
    return page.locator('main .spatial-label:visible').filter({has:page.getByText(name,{exact:true})}).evaluate(el=>{
      const canvas=document.querySelector('main .spatial-canvas-host canvas').getBoundingClientRect();
      const node=window.__spatialDebug.diagnose().nodes.find(n=>n.frame?.visible&&n.renderId===el.dataset.renderId);
      if(!node?.screen.inFront)throw Error('所选端点不在画面中');
      return [canvas.left+node.screen.x,canvas.top+node.screen.y];
    });
  }
  async function inspect(){
    await page.mouse.click(...midpoint);
    await page.mouse.move(7,105);
    await connection.waitFor();
    await count(6);
    await fullTitle(printing,'selected');
    await button('返回记录',connection).getByText(printing,{exact:true}).waitFor();
    await button(person,connection).waitFor();
    await connection.getByText('哈雷报告办理情况',{exact:false}).first().waitFor();
    await connection.getByText(/哈雷在 5 月 22 日信中向牛顿报告呈交及学会决定/).first().waitFor();
    const source=connection.getByRole('link',{name:/哈雷致牛顿，1686 年 5 月 22 日/}).first();
    await source.waitFor();
    assert.equal(await source.getAttribute('href'),'https://rcin.org.pl/Content/235304/6087.pdf#page=168');
  }
  async function preview(name){
    await fullTitle(name,'hovered');
    await fullTitle(halley,'selected');
    await heading(halley).waitFor();
    await count(52);
  }
  await openProject('newton');
  await step('进入聚焦预览',async()=>{
    await button('预览').click();await button('返回编辑').waitFor();
    await button('聚焦').click();await count(3);
    await page.waitForTimeout(1100);
  });
  await step('从画布双击引力',()=>focus(gravity,10));
  await step('双击呈交与印刷决定',()=>focus(printing,6));
  await step('悬停通往哈雷的虚线中段，核对右栏对应人物',async()=>{
    const a=await marker(printing),b=await marker(halley);
    midpoint=a.map((v,i)=>(v+b[i])/2);
    console.log('虚线端点与中点',a,b,midpoint);
    await page.mouse.move(...midpoint);
    await highlighted(button(person,routes)).waitFor();
    await heading(printing).waitFor();
    await count(6);
  });
  await step('点击虚线，保留事件并查看哈雷办理印刷的关系及来信来源',inspect);
  await step('关闭路线，回到原来的印刷决定',async()=>{
    await button('返回记录',connection).click();
    await connection.waitFor({state:'hidden'});
    await selected(printing,6);
  });
  await step('再次点击同一段虚线',inspect);
  await step('从路线前往哈雷',async()=>{
    await button(person,connection).click();
    await connection.waitFor({state:'hidden'});
    await selected(halley,10);
  });
  await step('返回上一视点，核对仍是印刷决定',async()=>{
    await button('返回上一视点').click();
    await selected(printing,6);
  });
  await step('从画布双击哈雷',()=>focus(halley,10));
  await step('展开全图，核对哈雷的九个去向',async()=>{
    await button('全图').click();await selected(halley,52);
    assert.equal(await routes.getByRole('button',{name:/^前往 /}).count(),9);
  });
  await step('悬停画布上的《原理》初版，核对右栏只突出同一项',async()=>{
    const before=await appearance(destination(book));
    await page.mouse.move(...await center(book));
    await highlighted(destination(book)).waitFor();
    assert.equal(await highlighted(routes.getByRole('button')).count(),1);
    await preview(book);
    assert.notDeepEqual(await appearance(destination(book)),before,'右栏去向外观未改变');
  });
  for(const name of ['牛顿致哈雷：传递《原理》勘误',letter]){
    await step('悬停右栏的'+name+'，核对画布显示完整信名',async()=>{
      await destination(name).hover();await preview(name);
    });
  }
  await step('移开鼠标，用 Tab 键移到哈雷的来信，核对画布同步突出',async()=>{
    await page.mouse.move(7,105);
    await page.locator('.spatial-label[data-hovered="true"]:visible').waitFor({state:'hidden'});
    const focused=destination(letter).and(page.locator(':focus'));
    let tabs=0;
    for(;tabs<50&&!await focused.isVisible();tabs++)await page.keyboard.press('Tab');
    console.log('到来信的 Tab 次数',tabs);
    assert.ok(await focused.isVisible(),'键盘未能到达哈雷的来信');
    await preview(letter);
  });
  await step('按回车进入信件，核对全图中选中标题完整显示',async()=>{
    await page.keyboard.press('Enter');await selected(letter,52);
  });
}
