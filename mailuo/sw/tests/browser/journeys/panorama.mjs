import assert from 'node:assert/strict';

// One continuous session, including layer changes through visible titles.
// Inspect rendered labels and accessibility state, never the application model.
export async function run({page,step,button,openProject}){
  const main=page.getByRole('main');
  const heading=name=>page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name,exact:true});
  const gravity='用引力解释天体运动',event='1686 年呈交与印刷决定';
  const halley='埃德蒙·哈雷',book='《原理》1687 初版',newton='艾萨克·牛顿';
  const label=name=>main.locator('.spatial-label:visible').getByText(name,{exact:true}).filter({visible:true}).first();
  const bounds=async name=>{
    const box=await label(name).boundingBox();
    assert.ok(box,'画布标题不可见 '+name);
    return box;
  };
  async function state(subject,previous,others=[]){
    await page.getByRole('button',{name:'全图',exact:true,pressed:true}).waitFor();
    await main.getByText('52 个可见节点',{exact:true}).waitFor();
    if(subject)await heading(subject).waitFor();
    await page.waitForTimeout(1150);
    const canvas=await main.locator('canvas:visible').first().boundingBox();
    const toolbar=await button('适配视图').boundingBox();
    const boxes=[];
    for(const name of [subject,previous,...others].filter(Boolean)){
      const box=await bounds(name);
      assert.ok(box.y>=toolbar.y+toolbar.height&&box.y+box.height<=canvas.y+canvas.height&&
        box.x>=canvas.x&&box.x+box.width<=canvas.x+canvas.width,'画布边缘遮挡 '+name);
      for(const b of boxes)assert.ok(b.x+b.width<=box.x||box.x+box.width<=b.x||
        b.y+b.height<=box.y||box.y+box.height<=b.y,'重点标题相互覆盖 '+name);
      boxes.push(box);
    }
    const titles=await main.locator('.spatial-label:visible').evaluateAll(labels=>labels.map(el=>{
      const css=getComputedStyle(el);
      return {name:el.innerText.trim(),color:css.color,opacity:Number(css.opacity),size:parseFloat(css.fontSize)};
    }));
    console.log('全图',subject,JSON.stringify(titles));
    if(!subject)return;
    const current=titles.find(t=>t.name===subject);
    assert.ok(current&&current.opacity>.95&&current.size>=15);
    assert.equal(titles.filter(t=>t.color===current.color).length,1,'当前对象没有独立的选中色');
    assert.ok(titles.some(t=>t.opacity>.15&&t.opacity<.6),'没有可辨认的次要标题');
    if(previous)assert.ok(titles.some(t=>t.name===previous&&t.color!==current.color&&t.opacity>.75));
  }
  async function choose(name,previous,others){
    const box=await bounds(name);
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.move(8,100);
    await state(name,previous,others);
  }
  await openProject('newton');
  const undo=await button('撤销').isEnabled();
  await step('直接打开全图，四层 52 个节点同时在场',async()=>{
    await button('全图').click();
    await state(undefined,undefined,[gravity]);
  });
  await step('在全图点引力，突出呈交与印刷决定',()=>choose(gravity,undefined,[event]));
  await step('在同一张图点事件，核对来路和哈雷',()=>choose(event,gravity,[halley]));
  await step('在全图点哈雷，核对来路和初版',()=>choose(halley,event,[book]));
  await step('点初版，核对哈雷、牛顿和书名',()=>choose(book,halley,[newton]));
  await step('从初版返回哈雷，全图仍有 52 个节点',async()=>{
    await button('返回上一视点').click();
    await state(halley,event,[book]);
  });
  await step('返回编辑，图层持久状态与撤销历史未变',async()=>{
    await button('返回编辑').click();
    await main.getByText('3 个可见节点',{exact:true}).waitFor();
    assert.equal(await button('撤销').isEnabled(),undo);
    await page.waitForTimeout(1000);
  });
}
