import assert from 'node:assert/strict';
import {readingMap,gravity,printing,halley} from './linked.mjs';

export async function run(context){
  const {page,step,button,openProject,width}=context;
  const {routes,count,destination,center,selected,fullTitle}=readingMap(context);
  const newton='艾萨克·牛顿',edition='《原理》1687 初版',comets='《彗星概要》1705';
  const search=page.getByLabel('搜索知识对象');
  const result=page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/^埃德蒙·哈雷/}).first();
  const space=page.getByRole('button',{name:'空间',exact:true,pressed:true});
  const inspect=routes.getByTitle('查看与「'+edition+'」的关联',{exact:true});
  const connection=page.getByRole('region',{name:'阅读路线'});
  const undo=button('撤销');
  const people=routes.getByRole('group',{name:'人物',exact:true});
  // Fixed marker centres measured in the unmodified 52-node desktop captures
  // at the edition step. Keep using these points after switching books: neither
  // live hit testing nor a displaced title may retarget the pointer.
  const markers=width===1024
    ?{[newton]:[468,425],[halley]:[491,425],[edition]:[469,514],[comets]:[490,514]}
    :{[newton]:[685,505],[halley]:[712,505],[edition]:[685,606],[comets]:[709,606]};
  let departure;
  async function subject(name){
    await space.waitFor();
    await selected(name,52);
  }
  async function atMarker(name){
    console.log('悬停',name,markers[name]);
    await page.mouse.move(...markers[name]);
    await fullTitle(name,'hovered');
  }
  async function participants(names){
    const targets=people.getByRole('button',{name:/^前往 人物 · /});
    assert.deepEqual((await targets.allInnerTexts()).sort(),[...names].sort());
    for(const name of names)await fullTitle(name,'reading-target');
  }
  async function returned(){
    await subject(halley);
    const at=await center(halley);
    assert.ok(Math.hypot(at[0]-departure[0],at[1]-departure[1])<4,'哈雷未回到出发视点');
    assert.equal(await search.inputValue(),halley);
  }
  await openProject('newton');
  await count(3);
  const initialUndo=await undo.isEnabled();
  await step('点预览，选择空间，核对原取景保留四层共 52 个节点',async()=>{
    await button('预览').click();await button('空间').click();await space.waitFor();await count(52);
    await page.waitForTimeout(1300);
  });
  await step('在空间里搜索埃德蒙·哈雷',async()=>{
    await search.click();await search.fill(halley);await result.waitFor();
  });
  await step('点搜索结果，核对哈雷的九个去向',async()=>{
    await result.click();await subject(halley);
    assert.equal(await routes.getByRole('button',{name:/^前往 /}).count(),9);
    departure=await center(halley);
  });
  await step('点初版旁的关联图标，核对付印关系和史料',async()=>{
    await inspect.click();await connection.waitFor();await count(52);
    await fullTitle(halley,'selected');
    await connection.getByText(/《原理》的写作与付印/).first().waitFor();
    await connection.getByRole('link',{name:/皇家学会：《原理》手稿与初版/}).first().waitFor();
  });
  await step('按 Esc 回到哈雷，焦点仍在初版的关联图标',async()=>{
    await page.keyboard.press('Escape');await connection.waitFor({state:'hidden'});
    await inspect.and(page.locator(':focus')).waitFor();
    await subject(halley);
  });
  await step('点右栏初版，核对上层连到牛顿和哈雷',async()=>{
    await destination(edition).click();await page.mouse.move(7,105);
    await subject(edition);await participants([newton,halley]);
  });
  await step('悬停两位人物的圆点，逐一核对右栏去向',async()=>{
    for(const name of [halley,newton]){
      await atMarker(name);
      await button('前往 人物 · '+name,people).and(page.locator('[data-highlighted=true]')).waitFor();
    }
  });
  await step('悬停初版右边的方块，核对彗星概要的完整书名',()=>atMarker(comets));
  await step('点同一方块，核对彗星概要只连到哈雷',async()=>{
    await page.mouse.click(...markers[comets]);await page.mouse.move(7,105);
    await subject(comets);await participants([halley]);
  });
  await step('仍在原位逐个悬停初版、哈雷和牛顿，核对换书没有移动节点',async()=>{
    for(const name of [edition,halley,newton])await atMarker(name);
    await fullTitle(comets,'selected');
    assert.equal(await button('前往 人物 · '+newton,people).count(),0);
  });
  await step('返回上一视点，先回到刚读过的初版',async()=>{
    await button('返回上一视点').click();await subject(edition);
  });
  await step('再次返回，回到哈雷的出发镜头',async()=>{
    await button('返回上一视点').click();await returned();
  });
  await step('从哈雷上溯到印刷决定',async()=>{
    await button('前往 小事件 · '+printing,routes).click();
    await subject(printing);
  });
  await step('从印刷决定上溯到用引力解释天体运动',async()=>{
    await button('前往 科学发现 · '+gravity,routes).click();
    await subject(gravity);
  });
  const history=page.getByRole('banner').locator('details').filter({has:page.locator('summary').filter({hasText:/^来路/})});
  await step('打开来路，核对从哈雷到印刷决定的路线',async()=>{
    await history.locator('summary').click();
    await history.getByRole('button',{name:/1686 年呈交与印刷决定/}).waitFor();
    await history.getByRole('button',{name:/埃德蒙·哈雷/}).waitFor();
  });
  await step('从来路跨两站返回哈雷',async()=>{
    await history.getByRole('button',{name:/埃德蒙·哈雷/}).click();
    await returned();
    assert.equal(await history.isVisible(),false);
  });
  await step('退出预览，核对三项发现和撤销状态',async()=>{
    await button('返回编辑').click();await count(3);await button('预览').waitFor();
    assert.equal(await undo.isEnabled(),initialUndo);
  });
}
