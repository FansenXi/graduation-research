import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {openDiagram,assertHint,titles} from './readingdensity.mjs';
import {settle} from '../authoring/files.mjs';

// Match UI numbers to the saved node displays, independent of ordering,
// connection geometry, label text, or the application's numbering algorithm.
async function inspectPairs(page,w){
  const view=w.views[0],displays=view.authoredDisplay.relationDisplays;
  const frame=await page.evaluate(()=>{
    const rect=el=>{const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height};};
    const visible=selector=>[...document.querySelectorAll(selector)].filter(el=>
      el.getClientRects().length&&getComputedStyle(el).visibility==='visible');
    const captions=visible('[data-relation-caption]').map(el=>({id:el.dataset.relationCaption,name:el.textContent,
      number:el.dataset.pairNumber,placement:el.dataset.placement,...rect(el)}));
    const keys=visible('[data-relation-key]').map(el=>({id:el.dataset.relationKey,node:el.dataset.endpoint,number:el.textContent,
      color:getComputedStyle(el).backgroundColor,...rect(el)}));
    return {captions,keys};
  });
  const labels=await titles(page);
  assert.equal(frame.captions.length,displays.length);
  assert.equal(frame.keys.length,displays.length*3);
  assert.equal(new Set(frame.captions.map(c=>c.number)).size,displays.length);
  assert.equal(labels.filter(n=>n.complete).length,w.records.length);
  const inside=(r,b)=>b&&r.x>=b.x-.1&&r.y>=b.y-.1&&r.x+r.width<=b.x+b.width+.1&&r.y+r.height<=b.y+b.height+.1;
  const hits=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
  for(const list of [frame.keys,[...labels,...frame.captions]])for(const [i,a] of list.entries())
    for(const b of list.slice(i+1))assert.ok(!hits(a,b),JSON.stringify([a,b]));
  for(const display of displays){
    const caption=frame.captions.find(c=>c.id===display.id);
    const relation=w.relations.find(r=>r.id===display.relationId);
    assert.equal(caption.name,w.schema.relationTypes.find(t=>t.id===relation.typeId).label);
    assert.match(caption.number,/^[1-9]\d*$/);
    const group=frame.keys.filter(k=>k.id===display.id);
    const expected=display.branches.map(b=>JSON.stringify(['node-display',view.id,b.nodeDisplayId]));
    assert.deepEqual(group.map(k=>k.node).sort(),['',...expected].sort());
    for(const key of group){
      assert.equal(key.number,caption.number);
      assert.equal(key.color,group[0].color);
      assert.ok(inside(key,key.node?labels.find(n=>n.id===key.node):caption),JSON.stringify(key));
    }
  }
  return frame;
}

// Count separated, filled key shapes and their dark glyphs in the real
// downloaded PNG. This also catches an export cropped above the margin row.
async function verifyPng(page,bytes,keys){
  const colors=keys.map(key=>key.color);
  const detected=await page.evaluate(async({data,colors})=>{
    const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();
    const canvas=document.createElement('canvas'),width=canvas.width=image.width,height=canvas.height=image.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
    const pixels=ctx.getImageData(0,0,width,height).data;
    const palette=new Map(colors.map(color=>[color.match(/\d+/g).map(Number).reduce((n,c)=>n*256+c,0),color]));
    const value=i=>pixels[4*i]*65536+pixels[4*i+1]*256+pixels[4*i+2];
    const seen=new Uint8Array(width*height),found=[];
    for(let i=0;i<seen.length;i++){
      if(seen[i])continue;
      const rgb=value(i);
      if(!palette.has(rgb))continue;
      const stack=[i];seen[i]=1;
      let count=0,left=width,right=0,top=height,bottom=0;
      while(stack.length){
        const p=stack.pop(),x=p%width,y=Math.floor(p/width);
        left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);count++;
        for(const n of [p-1,p+1,p-width,p+width])if(n>=0&&n<seen.length&&!seen[n]&&value(n)===rgb){
          seen[n]=1;stack.push(n);
        }
      }
      if(count<45)continue;
      let dark=0;
      for(let y=top+2;y<=bottom-2;y++)for(let x=left+2;x<=right-2;x++)
        if(pixels[(y*width+x)*4+1]<100)dark++;
      if(dark>=3)found.push(palette.get(rgb));
    }
    return found;
  },{data:bytes.toString('base64'),colors});
  assert.deepEqual(detected.sort(),colors.sort());
}

export async function run(ctx){
  const {page,step,button,dir,width}=ctx;
  const w=await openDiagram(ctx,'editorial');
  let initial;
  const captions=page.locator('button[data-relation-caption]:visible');
  await step('核对 14 个名称和 28 个端点，检查共用节点及两位数',async()=>{
    initial=await inspectPairs(page,w);
    await writeFile(join(dir,'pairs.json'),JSON.stringify(initial,null,2));
    if(width===1024)assert.ok(initial.captions.some(c=>c.placement==='margin'));
  });
  for(const display of w.views[0].authoredDisplay.relationDisplays){
    const caption=initial.captions.find(c=>c.id===display.id);
    await step('悬停核对「'+caption.name+'」两端及提示位置',async()=>{
      const target=captions.filter({hasText:caption.name});
      await target.hover();
      await assertHint(page,'[data-relation-endpoints]',display.branches.map(b=>w.records.find(r=>r.id===b.participantId).fields.name));
      assert.equal(await page.locator('[data-relation-trace]').getAttribute('data-relation-trace'),display.id);
      assert.equal(await target.getAttribute('data-pair-number'),caption.number);
      assert.equal(await page.locator('.spatial-label[data-traced]').count(),2);
    });
  }
  await step('键盘聚焦并打开下缘或近线名称，核对详情',async()=>{
    await page.mouse.move(5,95);
    const caption=initial.captions.find(c=>c.placement==='margin')??initial.captions[0];
    const target=captions.filter({hasText:caption.name});
    await target.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await page.locator('[data-relation-trace]').waitFor();
    assert.equal(await page.locator('[data-relation-trace]').getAttribute('data-relation-trace'),caption.id);
    await page.keyboard.press('Enter');
    await page.getByRole('region',{name:'关系详情'}).getByText(caption.name+'的复核说明',{exact:true}).waitFor();
    await button('关闭关系详情').click();
    await settle(page);
  });
  await step('导出 PNG，按像素检查每个数字底色和文字',async()=>{
    const [download]=await Promise.all([page.waitForEvent('download'),button('导出图片').click()]);
    const file=join(dir,'diagram.png');await download.saveAs(file);
    await verifyPng(page,await readFile(file),initial.keys);
  });
  await step('改变窗口大小，核对同一关系的编号保持不变',async()=>{
    await page.setViewportSize(width===1024?{width:1600,height:960}:{width:1280,height:800});
    await settle(page);
    const next=await inspectPairs(page,w);
    const mapping=frame=>new Map(frame.captions.map(c=>[c.id,c.number]));
    assert.deepEqual(mapping(next),mapping(initial));
  });
}
