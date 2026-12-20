import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';
import {titles} from './readingdensity.mjs';

export async function run(ctx){
  const {page,button,step,dir}=ctx,{center,heading,count}=readingMap(ctx);
  const root='周末露营',main=['地点','装备','食物','行程','安全'];
  const safety=['急救包','天气预报','紧急联系人'],gear=['帐篷','睡袋','头灯与备用电池'],tent=['地钉','防雨布'];
  const families=[[root,main],[main[4],safety],[main[1],gear],[gear[0],tent]];
  const field=page.getByLabel('主题名称',{exact:true});
  async function append(items){
    for(const [i,name] of items.entries()){
      await page.keyboard.press(i?'Enter':'Tab');await field.fill(name);
      await field.press('Enter');await heading(name).waitFor();await page.locator('main canvas:focus').waitFor();
    }
  }
  const fit=async()=>{await button('适配视图').click();await page.mouse.move(8,100);await settle(page);};
  const pick=async name=>{await page.mouse.click(...await center(name));await heading(name).waitFor();};
  await step('用 Tab 和回车建立周末露营计划、五个主题和三项安全准备',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const name=page.getByLabel('名称',{exact:true});await name.fill(root);await name.press('Enter');
    await count(1);await settle(page);await button('关闭编辑面板').click();await pick(root);
    await append(main);await append(safety);await fit();
  });
  await step('添加装备和帐篷的分支，适配视图后选中帐篷',async()=>{
    await pick(main[1]);await append(gear);await fit();
    await pick(gear[0]);await append(tent);await fit();
    await pick(gear[0]);await page.mouse.move(7,80);await settle(page);
  });
  const inspect=async (file,expected=14)=>{
    const labels=await titles(page);
    const points=await page.evaluate(()=>{
      const rect=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      return Object.fromEntries(window.__spatialDebug.diagnose().nodes.filter(n=>n.kind==='record'&&n.frame?.visible)
        .map(n=>[n.renderId,{x:rect.x+n.screen.x,y:rect.y+n.screen.y}]));
    });
    // Both copies of the tent have the same two children. A name alone
    // cannot locate those leaves, so do not invent an edge to either one.
    const byName=new Map();
    for(const {title,id} of labels)byName.set(title,byName.has(title)?undefined:points[id]);
    const horizontal=[],crossings=[];
    for(const [parent,kids] of families)for(const child of kids){
      const a=byName.get(parent),b=byName.get(child);
      if(!a||!b||Math.abs(a.y-b.y)>1)continue;
      // A same-level pair's curve is a horizontal segment in screen space.
      // Check real title boxes, not the layout solver's collision flags.
      horizontal.push([parent,child]);
      const y=(a.y+b.y)/2;
      for(const box of labels)if(box.y+1<y&&y<box.y+box.height-1&&
        box.x+1<Math.max(a.x,b.x)&&box.x+box.width-1>Math.min(a.x,b.x)){
        crossings.push({parent,child,title:box.title});
      }
    }
    await writeFile(join(dir,file+'.json'),JSON.stringify({labels,points,horizontal,crossings},null,2));
    assert.equal(labels.length,expected);
    for(const label of labels)assert.ok(label.complete,'未完整显示 '+label.title);
    assert.ok(horizontal.length,'应有同一高度的父子节点');
    assert.deepEqual(crossings,[]);
    return labels;
  };
  await step('画面边缘的短标题完整可见，横向分支不从文字中间穿过',async()=>{
    await inspect('overview');
  });
  await step('悬停并单击边缘的标题，不改变原来的命中区域',async()=>{
    const [x,y]=await center(safety[1]);
    await page.mouse.move(x,y);await settle(page);await page.mouse.click(x,y);
    await heading(safety[1]).waitFor();await settle(page);
    const current=(await inspect('selected')).find(label=>label.title===safety[1]);
    assert.ok(current.x<=x&&x<=current.x+current.width&&current.y<=y&&y<=current.y+current.height);
  });
  await step('复制帐篷一组，再补充三项食物和三个地点主题',async()=>{
    await pick(gear[0]);await button('复制副本').click();await pick(main[1]);
    await button('粘贴副本').click();await heading(gear[0]).waitFor();
    await page.locator('main canvas:focus').waitFor();await page.keyboard.press('F2');
    const rename=page.getByLabel('节点名称',{exact:true});await rename.fill('备用帐篷');await rename.press('Enter');
    await heading('备用帐篷').waitFor();await fit();
    for(const [parent,kids] of [[main[2],['饮用水','晚餐','早餐']],[main[0],['营地预约','停车与路线','厕所与水源']]]){
      await pick(parent);await append(kids);await fit();
      families.push([parent,kids]);
    }
    await count(23);
  });
  await step('核对六组分支和中心标题，再单击边缘的五字标题',async()=>{
    const labels=await inspect('extended',23);
    assert.equal(labels.find(label=>label.title===root).lines,1,'中心标题应能放入一行');
    await pick('停车与路线');
  });
  await step('折叠一个两字主题，未选中时也能看到完整的折叠数量',async()=>{
    await pick(gear[0]);await button('折叠分支').click();await button('展开分支').waitFor();
    await fit();await pick(main[0]);await page.mouse.move(6,90);await settle(page);
    await count(21);
    const countLabel=page.getByRole('main').getByText('已折叠 · 2',{exact:true});
    await countLabel.waitFor();
    const bounds=await countLabel.evaluate(el=>({width:el.clientWidth,ink:el.scrollWidth}));
    await writeFile(join(dir,'folded.json'),JSON.stringify(bounds));
    assert.ok(bounds.width>0&&bounds.width>=bounds.ink);
  });
}
