import {focusAndFit} from './linked.mjs';
import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  const gravity='用引力解释天体运动',event='1686 年呈交与印刷决定';
  const halley='埃德蒙·哈雷',newton='艾萨克·牛顿',book='《原理》1687 初版';
  const discoveries=['白光由不同色光组成',gravity,'预言彗星再次回归'];
  const main=page.getByRole('main');
  const canvas=main.locator('canvas:visible').first();
  const layers=page.getByRole('group',{name:'当前视图图层'});
  const inspector=page.getByRole('region',{name:'选中节点操作'});
  const heading=name=>inspector.getByRole('heading',{name,exact:true});
  const modeButton=(name,pressed)=>page.getByRole('button',{name,exact:true,pressed});
  const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;

  // Text in the inspector, search results and status bar must never stand in for a canvas label.
  async function titles(names){
    const view=await canvas.boundingBox();
    assert.ok(view?.width&&view?.height,'画布不可见');
    const status=await main.getByText(/[0-9]+\s*个(?:可见)?节点/).first().boundingBox();
    assert.ok(status,'画布节点计数不可见');
    const bottom=Math.min(view.y+view.height,status.y);
    const controls=[];
    for(const name of ['适配视图','逐层展开','空间','聚焦','全图']){
      const control=button(name);
      if(await control.isVisible())controls.push(await control.boundingBox());
    }
    const placed=new Map();
    for(const name of names){
      const labels=main.getByText(name,{exact:true}).filter({visible:true});
      const boxes=await Promise.all((await labels.all()).map(label=>label.boundingBox()));
      const box=boxes.find(b=>b&&b.width>0&&b.height>0&&b.x>=view.x&&b.y>=view.y&&
        b.x+b.width<=view.x+view.width&&b.y+b.height<=bottom);
      assert.ok(box,'画布内没有完整的标题「'+name+'」');
      assert.ok(!controls.some(control=>control&&overlap(control,box)),'工具栏挡住「'+name+'」');
      for(const [other,prev] of placed)assert.ok(!overlap(box,prev),'画布标题重叠「'+other+'」与「'+name+'」');
      placed.set(name,box);
    }
    return placed;
  }
  async function focusTitle(name,total){
    const box=(await titles([name])).get(name);
    await focusAndFit(page,button,[box.x+box.width/2,box.y+box.height/2],total);
    await heading(name).waitFor();
  }
  async function inspect(count,names,mode){
    if(mode){
      await modeButton('空间',false).waitFor();
      await modeButton('聚焦',mode==='聚焦').waitFor();
      await modeButton('全图',mode==='全图').waitFor();
    }
    const countText=new RegExp('(?:^|[^0-9])'+count+'\\s*个(?:可见)?节点');
    await main.getByText(countText).first().waitFor();
    await page.waitForTimeout(1250);
    const visible=await main.innerText();
    assert.doesNotMatch(visible,/\d+(?:\.\d+)?\s*fps\b/i,'默认画布出现帧率');
    assert.doesNotMatch(visible,/跨层分支\s*·\s*\d+\s*处样式未生效|\d+\s*项作者样式目标需要检查/,'画布出现样式诊断警告');
    assert.match(visible,countText,'稳定后画布节点数不符');
    console.log(mode??'编辑',count,'个节点',JSON.stringify([...await titles(names)]));
  }

  await openProject('newton');
  const undo=button('撤销'),initialUndo=await undo.isEnabled();
  await step('核对编辑画布只展示三项发现',()=>inspect(3,discoveries));
  await step('从图层页搜索哈雷',async()=>{
    const field=page.getByLabel('搜索知识对象');
    await field.click();
    await field.fill('哈雷');
    await page.getByRole('region',{name:'搜索结果'}).waitFor();
  });
  await step('点选埃德蒙·哈雷，只临时带出这一人',async()=>{
    const results=page.getByRole('region',{name:'搜索结果'});
    await results.getByRole('button',{name:/^埃德蒙·哈雷/}).first().click();
    await heading(halley).waitFor();
    await inspect(4,[...discoveries,halley]);
  });
  await step('切回图层，核对人物层处于临时查看',async()=>{
    await page.getByRole('tab',{name:'图层',exact:true}).click();
    await button('退出临时显示「人物」',layers).waitFor();
    await inspect(4,[...discoveries,halley]);
  });
  await step('退出人物层，确认恢复三个发现',async()=>{
    await button('退出临时显示「人物」',layers).click();
    await button('显示「人物」',layers).waitFor();
    await inspect(3,discoveries);
    assert.equal(await undo.isEnabled(),initialUndo);
  });
  await step('进入预览，点聚焦查看三项发现',async()=>{
    await button('预览').click();
    await button('返回编辑').waitFor();
    await button('聚焦').click();
    await inspect(3,discoveries,'聚焦');
  });
  await step('双击引力，查看同层同伴和七个直接去向',async()=>{
    await focusTitle(gravity,10);
    await inspect(10,[gravity,event],'聚焦');
  });
  await step('双击画布上的呈交与印刷决定',async()=>{
    await focusTitle(event,6);
    await inspect(6,[event,halley],'聚焦');
  });
  await step('从事件直接双击画布上的哈雷',async()=>{
    await focusTitle(halley,10);
    await inspect(10,[halley,book],'聚焦');
  });
  await step('点击右栏的《原理》初版，核对牛顿和哈雷',async()=>{
    await inspector.getByRole('button',{name:/《原理》1687 初版/}).click();
    await heading(book).waitFor();
    await inspect(7,[book,newton,halley],'聚焦');
  });
  await step('切到全图，核对 52 个节点和当前著作',async()=>{
    await button('全图').click();
    await inspect(52,[book],'全图');
    assert.ok(await heading(book).isVisible());
  });
  await step('重新聚焦，核对七个节点和两位人物',async()=>{
    await button('聚焦').click();
    await inspect(7,[book,newton,halley],'聚焦');
    assert.ok(await heading(book).isVisible());
  });
  await step('返回上一视点，直接回到哈雷',async()=>{
    await button('返回上一视点').click();
    await heading(halley).waitFor();
    await inspect(10,[halley,book],'聚焦');
  });
  await step('返回编辑，核对三项发现、人物层和撤销状态',async()=>{
    await button('返回编辑').click();
    await button('预览').waitFor();
    await button('显示「人物」',layers).waitFor();
    await inspect(3,discoveries);
    assert.equal(await undo.isEnabled(),initialUndo,'临时查看或阅读改变了撤销状态');
  });
}
