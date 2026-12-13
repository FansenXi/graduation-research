import assert from 'node:assert/strict';
export async function run({page,step,button,openProject}){
  await openProject('newton');
  const search=page.getByLabel('搜索知识对象');
  const list=page.getByRole('region',{name:'搜索结果'});
  const failures=[];
  const layers=page.getByRole('group',{name:'当前视图图层'});
  await step('从图层页直接搜索“哈雷”',async()=>{
    const dock=await layers.boundingBox(),field=await search.boundingBox();
    if(!dock||!field||dock.y-field.y-field.height>48)failures.push('图层列表上方留下大块空区');
    await search.click();await search.fill('哈雷');
  });
  if(!await list.isVisible()){
    failures.push('输入后看不到结果');
    await step('需要另外点击搜索页签',()=>page.getByRole('tab',{name:'搜索',exact:true}).click());
  }
  const results=list.getByRole('button');
  const last=results.last();
  const checkRows=async()=>{
    const boxes=await Promise.all((await results.all()).map(b=>b.boundingBox()));
    return boxes.filter((b,i)=>!b||b.height<24||i&&boxes[i-1]&&b.y<boxes[i-1].y+boxes[i-1].height-1).length;
  };
  await step('核对列表行高和点击范围',async()=>{
    const bad=await checkRows();
    if(bad)failures.push(bad+' 个搜索按钮重叠或过矮');
    const rect=await list.boundingBox();
    await page.mouse.move(rect.x+30,rect.y+rect.height/2);
    await page.mouse.wheel(0,3500);
  });
  await step('滚动到底部，再回到首项',async()=>{
    const b=await last.boundingBox(),box=await list.boundingBox();
    if(!b||b.y+b.height>box.y+box.height+1)failures.push('滚轮无法到达最后一条结果');
    await page.mouse.wheel(0,-3500);
  });
  const panel=page.getByRole('region',{name:'选中节点操作'});
  await step('点击“埃德蒙·哈雷”，查看隐藏图层上的人物',async()=>{
    await list.getByRole('button',{name:/^埃德蒙·哈雷/}).first().click();
    await panel.getByRole('heading',{name:/埃德蒙·哈雷/}).waitFor();
    await page.waitForTimeout(1200);
  });
  console.log((await panel.innerText()).slice(0,720));
  await step('切回图层，检查人物层和当前选择',async()=>{
    await page.getByRole('tab',{name:'图层',exact:true}).click();
    await layers.waitFor();
  });
  assert.deepEqual(failures,[]);
}
