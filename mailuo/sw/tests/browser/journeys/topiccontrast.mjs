// Compare the rendered ink with the surrounding canvas, including all
// inherited opacity. CSS color alone misses fading inherited from a wrapper.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

async function contrast(page,element){
  const image=await element.screenshot();
  return page.evaluate(async data=>{
    const img=new Image();
    img.src='data:image/png;base64,'+data;await img.decode();
    const c=document.createElement('canvas');c.width=img.width;c.height=img.height;
    const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
    const rgba=ctx.getImageData(0,0,c.width,c.height).data;
    function linear(x){const v=x/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}
    const values=[];
    for(let i=0;i<rgba.length;i+=4){
      values.push(.2126*linear(rgba[i])+.7152*linear(rgba[i+1])+.0722*linear(rgba[i+2]));
    }
    values.sort((a,b)=>a-b);
    // Require multiple ink pixels rather than a single bright outlier.
    return (values[values.length-5]+.05)/(values[Math.floor(values.length/2)]+.05);
  },image.toString('base64'));
}

export async function run(ctx){
  const {page,button,step,dir}=ctx;
  const {center,heading,count}=readingMap(ctx);
  const root='旅行计划',children=['交通','住宿','美食'];
  await step('新建旅行计划，点击根主题',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const field=page.getByLabel('名称',{exact:true});
    await field.fill(root);await field.press('Enter');await count(1);await settle(page);
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await page.mouse.click(...await center(root));await heading(root).waitFor();
  });
  await step('Tab 添加子主题，Enter 连续添加两个同级主题',async()=>{
    for(const [i,name] of children.entries()){
      await page.keyboard.press(i?'Enter':'Tab');
      const input=page.getByLabel('主题名称',{exact:true});await input.fill(name);await input.press('Enter');
      await heading(name).waitFor();await settle(page);
    }
    // In a narrow viewport the author keeps the current zoom after adding a sibling.
    // Request a full view only when a comparison needs both titles on screen.
    if(!(await page.getByRole('main').getByText('4 个可见节点',{exact:true}).isVisible())){
      await button('适配视图').click();await settle(page);
    }
    await page.mouse.move(8,80);await count(4);
  });
  await step('选中美食时，检查交通和住宿两处未选标题的实际对比度',async()=>{
    const ratios={};
    for(const name of children.slice(0,2)){
      const label=page.locator('main .spatial-label[data-visible="true"] .spatial-label-text').filter({hasText:name});
      ratios[name]=await contrast(page,label);
    }
    await writeFile(join(dir,'contrast.json'),JSON.stringify(ratios,null,2));
    for(const [name,value] of Object.entries(ratios))assert.ok(value>=4.5,name+' contrast '+value);
  });
  await step('移除单个叶节点时，只显示实际影响',async()=>{
    await page.mouse.click(...await center(children[2]));await heading(children[2]).waitFor();
    await page.keyboard.press('Delete');
    const preview=page.getByRole('dialog',{name:'选区删除预览'});
    await button('确认移除显示',preview).waitFor();
    const text=await preview.innerText();
    assert.match(text,/美食/);assert.match(text,/保留记录和关系/);
    assert.doesNotMatch(text,/0 (处|组|条|项)|共享节点/);
  });
  await step('取消后选择父主题，提示三个保留的子主题将独立',async()=>{
    await button('取消').click();await page.mouse.click(...await center(root));await heading(root).waitFor();
    await page.keyboard.press('Delete');
    const preview=page.getByRole('dialog',{name:'选区删除预览'});
    await preview.getByText('3 个子主题将成为独立主题。').waitFor();
  });
  const long='确认目的地与出行预算以及行程日期并提前预订交通和景点门票';
  await step('新增长标题后取消选择，核对画布中的两行文字',async()=>{
    await button('取消').click();
    await page.mouse.click(...await center(root));await heading(root).waitFor();
    await page.keyboard.press('Tab');
    const input=page.getByLabel('主题名称',{exact:true});
    await input.fill(long);await input.press('Enter');await heading(long).waitFor();await settle(page);
    await button('适配视图').click();await settle(page);await count(5);
    const scene=await page.locator('[data-spatial-host]').boundingBox();
    await page.mouse.click(scene.x+45,scene.y+98);await heading(long).waitFor({state:'hidden'});
    await page.mouse.move(8,80);await settle(page);
    await readingMap(ctx).fullTitle(long,'visible');
  });
  await step('从视图导出当前画面 PNG，验证末行末字确实出现在图片上',async()=>{
    const rect=await page.locator('main .spatial-label[data-visible="true"] .spatial-label-text').filter({hasText:long}).evaluate(el=>{
      const range=document.createRange(),host=el.closest('[data-spatial-host]').getBoundingClientRect();
      const text=el.firstChild;range.setStart(text,text.length-1);range.setEnd(text,text.length);
      const b=range.getBoundingClientRect();
      return {x:b.x-host.x,y:b.y-host.y,width:b.width,height:b.height};
    });
    await button('视图').click();
    const [file]=await Promise.all([page.waitForEvent('download'),button('导出当前画面 PNG').click()]);
    const path=join(dir,'旅行计划.png');await file.saveAs(path);
    const data=(await readFile(path)).toString('base64');
    const ink=await page.evaluate(async({data,rect})=>{
      const img=new Image();img.src='data:image/png;base64,'+data;await img.decode();
      const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height;
      const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
      const pixels=ctx.getImageData(rect.x,rect.y,rect.width,rect.height).data;
      return pixels.filter((v,i)=>i%4===1&&v>95).length;
    },{data,rect});
    assert.ok(ink>10,'PNG 中缺少最后一个字');
  });
}
