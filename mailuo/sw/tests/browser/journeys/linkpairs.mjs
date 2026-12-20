import {printedMarks} from '../authoring/printed-marks.mjs';
import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {openDiagram,assertHint,titles} from './readingdensity.mjs';
import {settle} from '../authoring/files.mjs';

// Match UI numbers to the saved node displays, independent of ordering,
// connection geometry, label text, or the application's numbering algorithm.
export async function inspectPairs(page,w){
  const view=w.views[0],displays=view.authoredDisplay.relationDisplays;
  const frame=await page.evaluate(()=>{
    const rect=el=>{const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height};};
    const visible=selector=>[...document.querySelectorAll(selector)].filter(el=>
      el.getClientRects().length&&getComputedStyle(el).visibility==='visible');
    const captions=visible('[data-relation-caption]').map(el=>({id:el.dataset.relationCaption,name:el.textContent,
      number:el.querySelector('[data-link-mark]')?.dataset.linkMark,placement:el.dataset.placement,...rect(el)}));
    const keys=visible('[data-link-mark]').map(el=>({
      prefix:getComputedStyle(el,'::before').content,clipped:el.scrollWidth>el.clientWidth,
      id:captions.find(c=>c.number===el.dataset.linkMark)?.id,node:el.dataset.linkEnd??'',number:el.dataset.linkMark,
      color:getComputedStyle(el).backgroundColor,
      opacity:Number(getComputedStyle(el.closest('[data-relation-caption]')??el).opacity),...rect(el)}));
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
      assert.equal(key.prefix,'"#"');assert.ok(!key.clipped,'编号完整可见 '+key.number);
      assert.equal(key.color,group[0].color);
      const owner=key.node?labels.find(n=>n.id===key.node):caption;
      assert.ok(owner);
      if(!key.node)assert.ok(inside(key,caption),JSON.stringify(key));
      // Endpoint keys may be in the reserved padding or beside a title.
      // Neither form can obscure any title text, button, or other caption.
      for(const box of [...labels,...frame.captions])if(hits(key,box)){
        assert.equal(box,owner,JSON.stringify({key,box}));
        assert.ok(inside(key,box),JSON.stringify({key,box}));
      }
    }
  }
  await assertMarkClearance(page);
  return frame;
}

export async function assertMarkClearance(page){
  const issues=await page.evaluate(()=>{
    const area=el=>el.getBoundingClientRect();
    const hits=(a,b)=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom;
    const host=area(document.querySelector('[data-authored-edge-labels]'));
    const occupied=[];
    for(const text of document.querySelectorAll('.spatial-label[data-visible=true] .spatial-label-text,.spatial-label[data-visible=true] .spatial-label-sub')){
      const range=document.createRange();range.selectNodeContents(text);
      occupied.push(...range.getClientRects());
    }
    for(const el of document.querySelectorAll('.spatial-content-badge,.canvas-toolbar > *,[data-relation-caption]')){
      if(!el.getClientRects().length||getComputedStyle(el).visibility==='hidden')continue;
      occupied.push(area(el));
    }
    const bad=[];
    for(const el of document.querySelectorAll('[data-link-end]')){
      const r=area(el);
      if(r.left<host.left||r.right>host.right||r.top<host.top||r.bottom>host.bottom||
        occupied.some(b=>hits(r,b)))bad.push(el.dataset.linkEnd);
      occupied.push(r);
    }
    return bad;
  });
  assert.deepEqual(issues,[]);
}

// Count separated, filled key shapes and their dark glyphs in the real
// downloaded PNG. This also catches an export cropped above the margin row.
export async function verifyPng(page,bytes,keys){
  const colors=keys.map(key=>key.color);
  const detected=await page.evaluate(printedMarks,{data:bytes.toString('base64'),keys});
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
      assert.equal(await target.locator('[data-link-mark]').getAttribute('data-link-mark'),caption.number);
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
    const [download]=await Promise.all([page.waitForEvent('download'),chooseCommand(button,'视图','导出图片')]);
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
