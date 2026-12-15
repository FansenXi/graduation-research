// Build the seven-point riding plan with visible controls, then move a leaf
// and paste a branch with the keyboard. No injected actions or workspace edits.
import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const {center,count,heading}=readingMap(ctx);
  const ride='周六环湖骑行',prep='出发前准备',stop='途中停靠',tire='检查胎压';
  const meet='南门 8 点集合',east='东岸 10 公里',water='补水 10 分钟';
  const nodes=w=>config(w).nodeDisplays;
  const title=(w,n)=>w.records.find(record=>record.id===n.entityId).fields.name;
  const byName=(w,name)=>nodes(w).find(n=>title(w,n)===name);
  async function fit(n){
    await button('适配视图').click();
    await count(n);await settle(page);
  }
  async function selectTitle(name){
    await page.mouse.click(...await center(name));
    await heading(name).waitFor();
  }
  async function add(anchor,action,name,total){
    await step('选「'+anchor+'」，'+action+'「'+name+'」',async()=>{
      await selectTitle(anchor);
      await button(action).click();
      const input=page.getByRole('textbox',{name:'主题名称',exact:true});
      await input.fill(name);await input.press('Enter');
      await input.waitFor({state:'hidden'});
      await heading(name).waitFor();
      await fit(total);
    });
  }
  async function save(name){
    const w=await download(ctx,name);
    await button('关闭项目文件').click();
    return w;
  }
  async function chooseMarker(w,name){
    const scene=await inspectLayer(page,w,config(w).layers[0].name);
    const marker=scene.nodes.find(n=>n.name===name);
    assert.ok(marker?.inside,'画布未显示「'+name+'」');
    await page.mouse.click(marker.x,marker.y);
    await heading(name).waitFor();
    assert.ok(await page.locator('.spatial-canvas-host canvas:focus').isVisible(),'画布未获得键盘焦点');
  }
  async function checkHistory(action,expected){
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
    await fit(7);
    assert.deepEqual(await save(action+'更改上级'),expected);
  }

  await step('新建空白项目，输入骑行主题',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const input=page.getByLabel('名称',{exact:true});
    await input.fill(ride);await input.press('Enter');
    await count(1);
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await fit(1);
  });
  await add(ride,'添加子主题',prep,2);
  await add(prep,'添加同级主题',stop,3);
  await add(prep,'添加子主题',tire,4);
  await add(tire,'添加同级主题',meet,5);
  await add(stop,'添加子主题',east,6);
  await add(east,'添加同级主题',water,7);
  let original,moved;
  await step('核对骑行计划的七个主题、两条分支和四个叶子',async()=>{
    original=await save('七个主题');
    assert.equal(original.records.length,7);assert.equal(nodes(original).length,7);
    assert.deepEqual(original.relations,[]);
    assert.deepEqual(config(original).relationDisplays,[]);
    for(const [child,parent] of [[ride,null],[prep,ride],[stop,ride],[tire,prep],[meet,prep],[east,stop],[water,stop]]){
      assert.equal(byName(original,child).mailuoParentDisplayId,parent?byName(original,parent).id:undefined,child);
    }
  });
  const change=page.getByRole('dialog',{name:'更改上级主题'});
  await step('把检查胎压从出发前准备改到途中停靠，先核对目标',async()=>{
    await selectTitle(tire);
    await page.getByTitle('更改上级主题',{exact:true}).click();
    const parent=change.getByRole('combobox',{name:'上级主题'});
    assert.equal(await parent.locator('option:checked').innerText(),prep);
    assert.ok(!(await parent.locator('option').allTextContents()).includes(tire));
    await parent.selectOption({label:stop});
  });
  await step('确定后核对只有检查胎压的上级改变',async()=>{
    await button('确定',change).click();
    await change.waitFor({state:'hidden'});
    await fit(7);
    moved=await save('更改上级后');
    const expected=structuredClone(original);
    byName(expected,tire).mailuoParentDisplayId=byName(expected,stop).id;
    assert.deepEqual(moved,expected);
  });
  await step('一次撤销恢复原来两组安排',()=>checkHistory('撤销',original));
  await step('一次重做恢复新安排',()=>checkHistory('重做',moved));
  await step('剪切准备分支，选中其子节点时不能移到子节点下',async()=>{
    await chooseMarker(moved,prep);
    await page.keyboard.press('Control+x');
    await button('粘贴已剪切节点').waitFor();
    await chooseMarker(moved,meet);await page.keyboard.press('Control+v');
    await button('关闭粘贴面板').waitFor();
    assert.equal(await button('移到「'+meet+'」下').count(),0);
    await button('关闭粘贴面板').click();
  });
  await step('在途中停靠下粘贴准备分支，取消时保留剪切，再确认',async()=>{
    await chooseMarker(moved,stop);
    for(const confirm of [false,true]){
      await button('粘贴已剪切节点').click();
      await button('移到「'+stop+'」下').click();
      const parent=change.getByRole('combobox',{name:'上级主题'});
      assert.equal(await parent.locator('option:checked').innerText(),stop);
      assert.ok(!(await parent.locator('option').allTextContents()).includes(meet));
      await button(confirm?'确定':'取消',change).click();
      await change.waitFor({state:'hidden'});
    }
    await button('粘贴已剪切节点').waitFor({state:'hidden'});
    await fit(7);
    const expected=structuredClone(moved);
    byName(expected,prep).mailuoParentDisplayId=byName(expected,stop).id;
    assert.deepEqual(await save('剪切分支改上级'),expected);
  });
  await step('撤销后原分支与子项完整恢复',()=>checkHistory('撤销',moved));
  await step('点准备节点，按 Ctrl+C 复制准备和南门集合',async()=>{
    await chooseMarker(moved,prep);
    await page.keyboard.press('Control+c');
    await button('粘贴副本').waitFor();
  });
  await step('点途中停靠节点，核对粘贴目标和数量',async()=>{
    await chooseMarker(moved,stop);
    assert.match(await button('粘贴副本').innerText(),/到「途中停靠」下\s*·\s*2/);
  });
  await step('按 Ctrl+V 后下载，核对独立副本挂在选中主题下且子项随行',async()=>{
    await page.keyboard.press('Control+v');
    await page.getByRole('status').filter({hasText:'已粘贴独立副本'}).waitFor();
    await fit(9);
    const pasted=await save('跨分支粘贴');
    assert.equal(pasted.records.length,9);assert.equal(nodes(pasted).length,9);
    assert.deepEqual(pasted.relations,[]);
    for(const old of nodes(moved))assert.deepEqual(nodes(pasted).find(n=>n.id===old.id),old);
    const copies=nodes(pasted).filter(n=>!nodes(moved).some(old=>old.id===n.id));
    for(const node of copies)assert.ok(!moved.records.some(r=>r.id===node.entityId));
    const branch=copies.find(n=>title(pasted,n)===prep);
    const child=copies.find(n=>title(pasted,n)===meet);
    assert.equal(branch.mailuoParentDisplayId,byName(moved,stop).id);
    assert.equal(child.mailuoParentDisplayId,branch.id);
  });
}
