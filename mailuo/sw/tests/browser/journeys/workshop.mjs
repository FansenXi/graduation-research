import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {names,workshop,root} from '../authoring/plan.mjs';
import {download,measure,settle,config} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,openProject,dir}=ctx;
  page.setDefaultTimeout(60000);
  const original=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(original);
  const newton=process.env.AUTHOR_BASE==='newton';
  if(newton){
    const copy=join(dir,'编辑练习.mlproj');
    await writeFile(copy,bytes,{flag:'wx'});
    await openProject(copy);
  }else await step('从首页创建独立项目',async()=>{
    await button('新建项目').click();
    await button('新建节点').click();
    await page.getByLabel('名称',{exact:true}).fill(root);
    await button('创建节点').click();
    await page.getByRole('main').getByText(root,{exact:true}).first().waitFor();
    await button('关闭编辑面板').click();
  });
  await drawLayer(ctx,workshop,newton?'科学发现':'图层0',newton?names.slice(0,6):names);
  assert.deepEqual(await readFile(original),bytes);
}

export async function drawLayer(ctx,layer,previous,labels){
  const {page,step,button,dir}=ctx;
  const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
  const heading=page.getByRole('textbox',{name:'新图层名称',exact:true});
  await step('从工具栏新建图层 · '+layer,async()=>{
    await button('新建图层').click();await heading.fill(layer);
    await page.getByLabel('默认为节点自动选择最优位置').uncheck();
  });
  await step('添加手动布局图层',async()=>{
    await button('添加图层').click();
    await page.getByRole('combobox',{name:'正在编辑的图层'}).locator('option:checked').filter({hasText:layer}).waitFor({state:'attached'});
    await button('关闭编辑面板').click();await settle(page);
  });
  await step('只保留新图层可见，开始画布建点',async()=>{
    await button('隐藏「'+previous+'」').click();
    await button('画布建点').click();await settle(page);
  });
  const input=page.getByRole('textbox',{name:'节点名称'}),clicks=[],timings=[];
  for(const [i,name] of labels.entries()){
    await step('建点 · '+name,async()=>{
      const box=await canvas.boundingBox();
      const x=box.x+box.width*(.12+.152*(i%6)),y=box.y+box.height*(.26+.17*Math.floor(i/6));
      await page.mouse.move(x,y);
      assert.equal(await canvas.evaluate(el=>getComputedStyle(el).cursor),'crosshair','the blank point must be available');
      await page.mouse.click(x,y);
      await input.fill(name);
      const submit=button('创建',page.getByRole('form',{name:'新建节点'}));
      const start=performance.now();
      await submit.click();
      await input.waitFor({state:'hidden'});
      await page.getByText((i+1)+' 个可见节点',{exact:true}).first().waitFor();
      timings.push({name,submitToVisibleMs:performance.now()-start});
      clicks.push({name,x,y});
      if(i===0){
        // In placement mode a caption and a free spot have different
        // pointer targets. Tapping the text must not create a duplicate.
        const title=page.locator('.spatial-label[data-visible=true] .spatial-label-text').filter({hasText:name}).first();
        await title.waitFor();const rect=await title.boundingBox();
        const center=[rect.x+rect.width/2,rect.y+rect.height/2];
        await page.mouse.move(...center);
        assert.equal(await canvas.evaluate(el=>getComputedStyle(el).cursor),'pointer');
        await page.mouse.click(...center);await settle(page);
        assert.equal(await input.count(),0);
        await page.mouse.move(x,y);
        assert.equal(await canvas.evaluate(el=>getComputedStyle(el).cursor),'pointer');
      }
    });
  }
  await writeFile(join(dir,'submit-to-visible.json'),JSON.stringify(timings,null,2));
  let w;
  await step('退出建点，下载并核对手动布局',async()=>{
    await page.keyboard.press('Escape');
    w=await download(ctx,'nodes');
    const geometry=await measure(ctx,w,layer,'nodes');
    assert.deepEqual(geometry.nodes.map(n=>n.name).sort(),[...labels].sort());
    const offsets=clicks.map(c=>{
      const n=geometry.nodes.find(n=>n.name===c.name);
      return {...c,dx:n.x-c.x,dy:n.y-c.y};
    });
    await writeFile(join(dir,'offsets.json'),JSON.stringify(offsets,null,2));
    assert.ok(offsets.every(p=>Math.hypot(p.dx,p.dy)<2),'手动坐标与实际落点偏移 ≥ 2 像素');
    assert.ok(geometry.nodes.every(n=>n.inside));
    const saved=config(w).nodeDisplays.filter(d=>d.layerId===geometry.layerId);
    assert.ok(saved.every(d=>d.fixed&&d.position));
  });
  return w;
}
