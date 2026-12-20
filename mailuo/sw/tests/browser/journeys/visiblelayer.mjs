import assert from 'node:assert/strict';
import {readingMap} from './linked.mjs';
import {config,download,settle} from '../authoring/files.mjs';

// Start at the home page and exercise actual layer controls in the editor.
export async function run(ctx){
  const {page,step,button,width}=ctx;
  if(width===1440)await page.setViewportSize({width:1280,height:800});
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const layer=name=>button('选择「'+name+'」');
  const labels=page.locator('main .spatial-label-text');
  let first,second;
  async function weights(expected){
    await page.waitForFunction(expected=>{
      const weights=new Map(window.__spatialDebug?.diagnose()?.layerWeights??[]);
      return Object.entries(expected).every(([id,value])=>Math.abs(weights.get(id)-value)<.04);
    },expected,{timeout:25000});
  }
  async function title(name){
    await labels.filter({hasText:name}).first().waitFor({state:'visible',timeout:15000});
  }
  await step('首页新建三节点图，检查单层标题',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const outline=page.getByRole('dialog',{name:'添加大纲'});
    await outline.getByLabel('大纲内容').fill('港口变化\n  开放使用\n  码头停用');
    await button('添加',outline).click();await settle(page);await title('港口变化');
    const saved=await download(ctx,'单层');
    first=config(saved).layers[0].id;await weights({[first]:1});
  });
  await step('添加第二层并引用两个节点，检查两层的视觉主次',async()=>{
    await button('新建图层').click();await editor.getByLabel('新图层名称').fill('材料视角');
    await button('添加图层',editor).click();
    const nodes=editor.getByRole('combobox',{name:'引用已有对象'});
    for(const name of ['开放使用','码头停用']){
      await nodes.selectOption({label:name});await button('添加节点显示',editor).click();
      await editor.getByRole('status').filter({hasText:'材料视角'}).getByText(name==='开放使用'?/1 个节点/:/2 个节点/).waitFor();
    }
    await button('关闭编辑面板').click();
    const saved=await download(ctx,'两层');
    second=config(saved).layers.find(l=>l.name==='材料视角').id;
    await weights({[first]:.3,[second]:1});
    await layer('材料视角').getByText('材料视角',{exact:true}).waitFor();
  });
  await step('隐藏当前编辑层，原层标题和节点恢复清晰且编辑层保持选中',async()=>{
    await button('隐藏「材料视角」').click();await button('显示「材料视角」').waitFor();
    await weights({[first]:1});await title('港口变化');await title('开放使用');await title('码头停用');
    assert.equal(await layer('材料视角').getAttribute('aria-pressed'),'true');
    await button('画布建点').click();
    await page.getByText('目标图层已隐藏，请先显示图层。',{exact:true}).waitFor();
    await button('「材料视角」的更多操作').click();
    await page.getByRole('menuitem',{name:'编辑名称和定义'}).click();
    assert.equal(await editor.getByLabel('图层名称',{exact:true}).inputValue(),'材料视角');
    await button('关闭编辑面板').click();
  });
  await step('切回原层，重新显示第二层并切换视觉主次',async()=>{
    await layer('图层0').click();await weights({[first]:1});
    await button('显示「材料视角」').click();await button('隐藏「材料视角」').waitFor();
    await weights({[first]:1,[second]:.3});await title('港口变化');
    await layer('材料视角').click();await weights({[first]:.3,[second]:1});
    await button('「材料视角」的更多操作').click();
    await page.getByRole('menuitem',{name:'在此层新建对象'}).click();
    await page.getByText('目标图层：材料视角',{exact:true}).waitFor();
    await button('关闭编辑面板').click();
  });
  await step('全部隐藏后显示原层，编辑层保持隐藏及选中',async()=>{
    await button('隐藏「材料视角」').click();await button('显示「材料视角」').waitFor();
    await button('隐藏「图层0」').click();await button('显示「图层0」').waitFor();
    await page.waitForFunction(()=>!(window.__spatialDebug?.diagnose()?.nodes??[]).some(n=>n.kind==='record'&&n.frame?.visible));
    await button('显示「图层0」').click();await button('隐藏「图层0」').waitFor();
    await weights({[first]:1});await title('港口变化');
    assert.equal(await layer('材料视角').getAttribute('aria-pressed'),'true');
  });
  await step('单击亮起图层的可见标题，切换实际编辑目标，隐藏层继续隐藏',async()=>{
    const {center,heading}=readingMap(ctx);
    await button('适配视图').click();await settle(page);
    const camera=()=>page.evaluate(()=>window.__spatialDebug.snapshot().camera);
    const before=await camera();
    await page.mouse.click(...await center('码头停用'));await settle(page);
    await heading('码头停用').waitFor({timeout:4000});
    assert.equal(await layer('图层0').getAttribute('aria-pressed'),'true');
    assert.equal(await layer('材料视角').getAttribute('aria-pressed'),'false');
    const after=await camera();
    for(const key of ['distance','yaw','pitch','zoom'])assert.ok(Math.abs(before[key]-after[key])<.005,key);
    for(const [i,value] of before.target.entries())assert.ok(Math.abs(value-after.target[i])<.005);
    const saved=await download(ctx,'选中原层节点');
    assert.equal(config(saved).layers.find(l=>l.id===second).visible,false);
  });
}
