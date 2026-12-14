import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  await openProject('newton');
  const layers=page.getByRole('group',{name:'当前视图图层'});
  const person=page.getByRole('heading',{name:'埃德蒙·哈雷',exact:true});
  const people=button('选择「人物」',layers);
  const search=page.getByLabel('搜索知识对象');
  const canvas=page.getByRole('main');
  // The camera may crop a whole layer. Require the exact total in the
  // status bar AND the current projection, not a transient visible subset.
  async function count(n){
    await page.waitForFunction(expected=>{
      const text=document.querySelector('main .canvas-status-count')?.textContent?.trim()??'';
      const match=text.match(/^(\d+) 个可见节点(?: \/ 共 (\d+) 个)?$/);
      if(!match||+match[1]===0||+(match[2]??match[1])!==expected)return false;
      const frame=window.__spatialDebug?.diagnose();
      return frame?.currentFrameSerial!=null&&frame.nodes.filter(item=>item.kind==='record'&&item.frame?.visible).length===expected;
    },n,{timeout:20000});
  }
  const showLayers=()=>page.getByRole('tab',{name:'图层',exact:true}).click();
  const travel=async()=>{
    await page.getByRole('button',{name:/^前往 小事件 · 1705 年预言彗星回归/}).click();
    await page.getByRole('heading',{name:/1705 年预言彗星回归/}).waitFor();
    await count(4);
  };
  await step('从三个科学发现节点开始搜索哈雷',async()=>{
    await count(3);
    await search.click();await search.fill('哈雷');
  });
  await step('选择哈雷，画布只增加他的一个显示',async()=>{
    await page.getByRole('button',{name:/^埃德蒙·哈雷/}).first().click();
    await person.waitFor();
    await count(4);
    await canvas.getByText('埃德蒙·哈雷',{exact:true}).first().waitFor();
  });
  await step('核对图层只计节点，人物层临时显示',async()=>{
    await showLayers();
    await people.getByText('18',{exact:true}).waitFor();
    await button('选择「科学发现」',layers).getByText('3',{exact:true}).waitFor();
    assert.ok(await button('保留显示「人物」',layers).isEnabled());
  });
  await step('跨层到彗星预言，仅新增对应的事件显示',travel);
  await step('返回上一个视点，恢复哈雷的单点显示',async()=>{
    await button('返回上一视点').click();
    await person.waitFor();await count(4);
  });
  await step('保留人物层，显示三个发现和十八个人物',async()=>{
    await button('保留显示「人物」',layers).click();
    await button('隐藏「人物」',layers).waitFor({timeout:20000});await count(21);
  });
  await step('撤销保留，恢复哈雷的单点显示',async()=>{
    await button('撤销').click();await count(4);
  });
  await step('搜索 1705 并勾选小事件，与人物层同时显示',async()=>{
    await search.click();await search.fill('1705');
    await page.getByRole('checkbox',{name:/^多选 1705 年预言彗星回归 · 小事件/}).first().click();
    await count(5);
  });
  await step('退出事件层后仍只保留哈雷',async()=>{
    await showLayers();
    await button('退出临时显示「小事件」',layers).click();
    await person.waitFor();await count(4);
  });
  await step('点选人物层，临时编辑整层',async()=>{
    await people.click();await count(21);
    assert.ok(await button('保留显示「人物」',layers).isEnabled());
  });
  await step('从整层再次跨到事件层',travel);
  await step('回到整层编辑，保留原来的选中节点',async()=>{
    await button('返回上一视点').click();
    await person.waitFor();await count(21);
  });
  await step('在临时编辑层启用画布建点',async()=>{
    await button('画布建点').click();
    await button('退出建点').waitFor();
  });
  const name=page.getByRole('textbox',{name:'节点名称'});
  await step('点选画布空白处并输入名称',async()=>{
    const box=await canvas.locator('canvas:visible').first().boundingBox();
    await page.mouse.click(box.x+box.width*.76,box.y+box.height*.78);
    await name.fill('临时层建点验证');
  });
  await step('创建后核对新增节点和人物层总数',async()=>{
    await button('创建',page.getByRole('form',{name:'新建节点'})).click();
    await people.getByText('19',{exact:true}).waitFor({timeout:20000});
    await count(22);
  });
  await step('退出建点再撤销创建，恢复整层',async()=>{
    await button('退出建点').click();
    await button('撤销').click();
    await people.getByText('18',{exact:true}).waitFor({timeout:20000});
    await count(21);
  });
  await step('退出人物层后恢复三个原始显示',async()=>{
    await button('退出临时显示「人物」',layers).click();
    await button('显示「人物」',layers).waitFor();await count(3);
  });
  const halley=page.getByRole('checkbox',{name:/^多选 埃德蒙·哈雷/}).first();
  const event=page.getByRole('checkbox',{name:/^多选 1705 年预言彗星回归 · 小事件/}).first();
  await step('在搜索结果中勾选哈雷',async()=>{
    await search.click();await search.fill('哈雷');
    await halley.click();await count(4);
    await person.waitFor();
  });
  await step('再勾选彗星预言，保留两个临时层',async()=>{
    await search.fill('1705');await event.click();await count(5);
    await page.getByRole('region',{name:'选中节点操作'}).getByText('已选择 2 个节点',{exact:true}).waitFor();
  });
  await step('取消勾选彗星预言，当前层回到人物',async()=>{
    await event.click();await count(4);
    await showLayers();await person.waitFor();
    await layers.getByRole('button',{name:'选择「人物」',pressed:true}).waitFor();
    await button('显示「小事件」',layers).waitFor();
  });
  await step('取消勾选最后一个临时对象，当前层回到科学发现',async()=>{
    await search.click();await search.fill('哈雷');await halley.click();
    await count(3);await showLayers();
    await layers.getByRole('button',{name:'选择「科学发现」',pressed:true}).waitFor();
    await button('显示「人物」',layers).waitFor();
  });
}
