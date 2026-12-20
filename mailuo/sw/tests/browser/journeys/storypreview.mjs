import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {titles} from './readingdensity.mjs';
import {config,download,settle,measure} from '../authoring/files.mjs';

const outlineText=[
  '故事设定','  潮汐档案馆','    保存消失的记忆','  沉没的灯塔',
  '第一章：失踪的信','  林遥发现无主信封','  陈舟带她前往灯塔',
  '第二章：潮声回响','  灯塔播放旧录音','  林遥发现父亲的秘密',
  '人物与线索','  林遥：档案修复师','  陈舟：渡船员','  蓝色信封',
];
export async function run(ctx){
  const {page,step,button,dir}=ctx;
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const names=outlineText.slice(-3).map(s=>s.trim());
  const chapter='第一章细化',top='故事总览';
  let saved,topPositions;
  await step('从大纲新建故事，四个主题、十个下级节点',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const outline=page.getByRole('dialog',{name:'添加大纲'});
    await outline.getByLabel('大纲内容').fill(outlineText.join('\n'));
    await button('添加',outline).click();await settle(page);
  });
  await step('新建章节层并引用同一对人物和信封',async()=>{
    await button('编辑图层').click();
    await editor.getByLabel('图层名称',{exact:true}).fill(top);
    await button('新建图层',editor).click();
    await editor.getByLabel('新图层名称').fill(chapter);await button('添加图层',editor).click();
    const records=editor.getByRole('combobox',{name:'引用已有记录'});
    for(const [i,name] of names.entries()){
      await records.selectOption({label:name});await button('添加节点',editor).click();
      await editor.getByRole('status').filter({hasText:chapter}).getByText(new RegExp((i+1)+' 个节点')).waitFor();
    }
    await button('关闭编辑面板').click();await settle(page);
  });
  await step('选择上层信封，下载作为原始对照',async()=>{
    await button('选择「'+top+'」').click();await button('适配视图').click();await settle(page);
    saved=await download(ctx,'预览之前');
    assert.equal(config(saved).nodeDisplays.length,17);
    const p=(await measure(ctx,saved,top,'author')).nodes.find(n=>n.name==='蓝色信封');
    assert.ok(p.inside);await page.mouse.click(p.x,p.y);await settle(page);
  });
  await step('进入逐层展开，核对当前层的四个主题、选中的信封和下级标题',async()=>{
    await button('预览').click();await button('返回编辑').waitFor();await page.mouse.move(3,58);await settle(page);
    const first=await measure(ctx,saved,top,'top'),next=await measure(ctx,saved,chapter,'below');
    const labels=await titles(page);await writeFile(join(dir,'labels.json'),JSON.stringify(labels,null,2));
    const seen=nodes=>nodes.filter(n=>labels.some(t=>t.id===n.renderId&&t.complete)).map(n=>n.name);
    const complete=seen(first.nodes);
    assert.deepEqual(complete,outlineText.map(text=>text.trim()));
    assert.ok(seen(next.nodes).length,'下层仍应有可辨认的线索');
    const xs=nodes=>nodes.map(n=>n.x);
    const span=nodes=>Math.max(...xs(nodes))-Math.min(...xs(nodes));
    assert.ok(span(next.nodes)>span(first.nodes));
    assert.ok(Math.min(...next.nodes.map(n=>n.y))>Math.max(...first.nodes.map(n=>n.y)));
    topPositions=first.nodes.map(n=>[n.name,n.x,n.y]);
    const byName=new Map(first.nodes.map(n=>[n.name,n]));
    const parents=[],horizontal=[],crossings=[];
    for(const row of outlineText){
      const depth=(row.length-row.trimStart().length)/2;
      const child=byName.get(row.trim()),parent=parents[depth-1];
      parents[depth]=child;
      if(!parent||Math.abs(child.y-parent.y)>1)continue;
      horizontal.push([parent.name,child.name]);
      const y=(child.y+parent.y)/2;
      for(const box of labels)if(box.y+1<y&&y<box.y+box.height-1&&
        box.x+1<Math.max(parent.x,child.x)&&box.x+box.width-1>Math.min(parent.x,child.x))
        crossings.push({parent:parent.name,child:child.name,title:box.title});
    }
    await writeFile(join(dir,'clearance.json'),JSON.stringify({complete,horizontal,crossings},null,2));
    assert.ok(horizontal.length>=6);assert.deepEqual(crossings,[]);
    for(const [i,a] of labels.entries())for(const b of labels.slice(i+1)){
      assert.ok(a.x+a.width<=b.x+1||b.x+b.width<=a.x+1||a.y+a.height<=b.y+1||b.y+b.height<=a.y+1,
        a.title+' 和 '+b.title+' 重叠');
    }
  });
  await step('单击原来缺失的第一章线索，核对标题、焦点和各节点原位置',async()=>{
    const name='林遥发现无主信封';
    const text=page.locator('main .spatial-label:visible .spatial-label-text').filter({hasText:name});
    const box=await text.boundingBox();assert.ok(box);
    // The transparent text pass delegates hit testing to the visible canvas.
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);await settle(page);
    await page.getByRole('heading',{name,exact:true}).waitFor({timeout:4200});
    const switched=await measure(ctx,saved,top,'switched');
    assert.deepEqual(switched.nodes.map(n=>[n.name,n.x,n.y]),topPositions);
  });
  await step('返回编辑，核对主题、引用、图层和位置保持原样',async()=>{
    await button('返回编辑').click();await settle(page);
    assert.deepEqual(await download(ctx,'预览之后'),saved);
  });
}
