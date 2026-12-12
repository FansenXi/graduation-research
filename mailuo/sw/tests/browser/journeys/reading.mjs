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
  const selected=async title=>{
    const bounds=await canvas();
    for(const item of await label(title).all()){
      const rect=await item.boundingBox();
      if(rect&&rect.x>bounds.x+bounds.width&&rect.y<240)return true;
    }
    return false;
  };
  await openProject('newton');
  await step('进入预览，查看三项发现的总览',async()=>{
    await button('预览').click();
    await button('返回编辑').waitFor();
    await page.waitForTimeout(900);
  });
  await step('点画布中的「用引力解释天体运动」',async()=>{
    const {x,y}=await onCanvas(gravity);
    await page.mouse.click(x,y);
    await page.waitForTimeout(1100);
    assert.ok(await selected(gravity),'右侧属性未显示引力');
  });
  for(const title of ['1686 年呈交与印刷决定','埃德蒙·哈雷','《原理》1687 初版']){
    await step('在画布内连续向里滚动，读到「'+title+'」',async()=>{
      const {x,y,width,height}=await canvas();
      await page.mouse.move(x+width/2,y+height/2);
      for(let i=0;i<12&&!await selected(title);i++){
        await page.mouse.wheel(0,-150);
        await page.waitForTimeout(135);
      }
      await page.waitForTimeout(1250);
      assert.ok(await selected(title),'右侧属性未转到「'+title+'」');
      await onCanvas(title);
    });
  }
  await step('核对《原理》与两位人物的标题都在画布内、工具栏下方',async()=>{
    for(const title of ['《原理》1687 初版','艾萨克·牛顿','埃德蒙·哈雷'])await onCanvas(title);
  });
  await step('返回上一视点，回到哈雷',async()=>{
    await button('返回上一视点').click();
    await page.waitForTimeout(1400);
    assert.ok(await selected('埃德蒙·哈雷'),'未返回哈雷');
    await onCanvas('埃德蒙·哈雷');
  });
}
