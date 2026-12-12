import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}) {
  const gravity='用引力解释天体运动';
  const label=text=>page.getByText(text,{exact:true}).filter({visible:true});
  const canvas=async()=>{
    const rect=await page.locator('canvas:visible').first().boundingBox();
    assert.ok(rect&&rect.width&&rect.height,'未找到可见画布');
    return rect;
  };
  const onCanvas=async text=>{
    const bounds=await canvas();
    const toolbar=await button('适配视图').boundingBox();
    assert.ok(toolbar,'未找到画布工具栏');
    for(const item of await label(text).all()){
      const rect=await item.boundingBox();
      if(!rect)continue;
      const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
      if(rect.x>=bounds.x&&rect.x+rect.width<=bounds.x+bounds.width&&rect.y>=toolbar.y+toolbar.height&&
        rect.y+rect.height<=bounds.y+bounds.height)return {x,y};
    }
    throw Error('画布工具栏下方找不到完整的标题「'+text+'」');
  };
  const right=page.getByRole('region',{name:'选中节点操作'});
  const selected=title=>right.getByRole('heading',{name:title,exact:true}).isVisible();
  await openProject('newton');
  await step('进入预览，点聚焦查看三项发现的总览',async()=>{
    await button('预览').click();
    await button('返回编辑').waitFor();
    await button('聚焦').click();
    await page.waitForTimeout(900);
  });
  await step('点画布中的「用引力解释天体运动」',async()=>{
    const {x,y}=await onCanvas(gravity);
    await page.mouse.click(x,y);
    await page.waitForTimeout(1100);
    assert.ok(await selected(gravity),'右侧属性未显示引力');
  });
  const event='1686 年呈交与印刷决定',halley='埃德蒙·哈雷',book='《原理》1687 初版';
  const distance=async()=>Number(await page.getByLabel('相机距离',{exact:true}).inputValue());
  async function read(title){
    assert.ok(await selected(title),'右侧属性未转到「'+title+'」');
    const point=await onCanvas(title);
    const d=await distance();
    assert.ok(d>0,'相机距离不可读');
    console.log('视点',title,JSON.stringify({...point,d}));
    return {title,...point,d};
  }
  async function inward(title,interval=135){
    const {x,y,width,height}=await canvas();
    await page.mouse.move(x+width/2,y+height/2);
    const ticks=[];
    for(let i=0;i<24&&!await selected(title);i++){
      ticks.push(Date.now());
      await page.mouse.wheel(0,-150);
      await page.waitForTimeout(interval);
    }
    console.log('滚动间隔 ms',ticks.slice(1).map((at,i)=>at-ticks[i]));
    await page.waitForTimeout(1400);
    return read(title);
  }
  const issues=[];
  async function back(expected,route){
    await button('返回上一视点').click();
    await page.waitForTimeout(1400);
    const actual=await read(expected.title);
    const drift=Math.hypot(expected.x-actual.x,expected.y-actual.y);
    if(Math.abs(expected.d-actual.d)>.02||drift>4)
      issues.push(route+'返回「'+expected.title+'」距离 '+expected.d+' → '+actual.d+'，标题偏移 '+drift.toFixed(1)+' 像素');
  }
  let eventFrame,personFrame,adjusted;
  await step('连续向里滚动，读到「'+event+'」',async()=>{eventFrame=await inward(event);});
  await step('连续向里滚动，读到「'+halley+'」',async()=>{personFrame=await inward(halley);});
  await step('从哈雷点右侧《原理》1687 初版',async()=>{
    await right.getByRole('button',{name:/《原理》1687 初版/}).click();
    await page.waitForTimeout(1400);
    await read(book);
  });
  await step('点击返回上一视点，核对原来的哈雷画面',()=>back(personFrame,'按钮进入后'));
  await step('这次从哈雷处连续滚轮进入《原理》',()=>inward(book));
  await step('同样点击返回上一视点，核对哈雷的位置和距离',()=>back(personFrame,'滚轮进入后'));
  await step('再次返回，核对上一层的事件位置和距离',()=>back(eventFrame,'连续两次回退后'));
  await step('沿同一条路线再次滚动到哈雷',async()=>{personFrame=await inward(halley);});
  await step('停在人物层，手动放大后拖动画布',async()=>{
    const {x,y,width,height}=await canvas();
    const sx=x+width*.43,sy=y+height*.4;
    await page.mouse.move(sx,sy);
    await page.mouse.wheel(0,-105);
    await page.waitForTimeout(1200);
    await page.mouse.down();
    await page.mouse.move(sx+30,sy+12,{steps:12});
    await page.mouse.up();
    await page.waitForTimeout(1250);
    adjusted=await read(halley);
    assert.ok(adjusted.d<personFrame.d-.5,'手动缩放没有生效');
    assert.ok(Math.hypot(adjusted.x-personFrame.x,adjusted.y-personFrame.y)>10,'标题没有移动');
  });
  await step('从手动调整后的画面快速滚入《原理》',()=>inward(book,40));
  await step('返回核对手动调整过的哈雷画面',()=>back(adjusted,'快速滚轮后'));
  assert.deepEqual(issues,[],issues.join('。'));
}
