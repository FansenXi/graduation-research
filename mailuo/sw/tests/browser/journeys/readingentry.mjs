import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {settle} from '../authoring/files.mjs';

// Observe projected centres, then use real pointer input. Deliberately enter
// through a crowded record marker, without the book shortcut or side panel.
export async function run({page,openProject,step,button,dir}){
  const manuscript='《原理》付印手稿',edition='《原理》1687 初版';
  const reader=page.getByRole('region',{name:'记录内容'});
  const compare=page.getByRole('region',{name:'关联比较'});
  const heading=name=>reader.getByRole('heading',{name,exact:true});
  const results=[];
  await openProject('newton',{read:true});await settle(page);
  const pick=async id=>{
    const center=await page.evaluate(id=>{
      const host=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const n=window.__spatialDebug.diagnose().nodes.find(n=>n.entityId===id&&n.frame?.visible&&n.screen.inFront);
      return n&&[host.x+n.screen.x,host.y+n.screen.y];
    },id);
    assert.ok(center,id);await page.mouse.click(...center);await page.mouse.move(8,105);await settle(page);
    const seen=await page.evaluate(()=>{
      const el=document.querySelector('.spatial-read-action');
      const r=el.getBoundingClientRect();
      const hit=r.width>0&&r.height>0&&[.15,.5,.85].every(x=>document.elementFromPoint(r.x+x*r.width,r.y+r.height/2)===el);
      const overlapping=[...document.querySelectorAll('.spatial-label[data-visible="true"],[data-relation-caption],.canvas-toolbar button')].filter(title=>{
        const t=title.getBoundingClientRect();
        return t.width&&t.height&&r.width&&r.height&&t.right>r.left&&t.bottom>r.top&&t.left<r.right&&t.top<r.bottom;
      }).map(e=>e.textContent);
      return {hit,overlapping,action:el.innerText,box:r.toJSON(),selected:document.querySelector('.spatial-label[data-selected=true]')?.innerText};
    });
    results.push({id,center,...seen});await writeFile(join(dir,'actions.json'),JSON.stringify(results,null,2));
    assert.notEqual(await button('详情').getAttribute('aria-expanded'),'true');
    assert.ok(seen.hit,id+' 正文入口不可点击');assert.deepEqual(seen.overlapping,[]);assert.equal(seen.action,'读正文');
  };
  await step('单击底层密集区域的付印手稿，检查正文入口与相邻标题',async()=>{
    await pick('r:ms69');
    const caption=page.locator('button[data-relation-caption]:visible').filter({hasText:'由此底稿排印初版'});
    await caption.waitFor();
    const position=await caption.evaluate(el=>{
      const host=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const nodes=window.__spatialDebug.diagnose().nodes.filter(n=>['r:ms69','r:principia'].includes(n.entityId)&&n.frame?.visible);
      const box=el.getBoundingClientRect(),center=box.x-host.x+box.width/2;
      const middle=(nodes[0].screen.x+nodes[1].screen.x)/2;
      return {width:host.width,placement:el.dataset.placement,center,middle,offset:Math.abs(center-middle)};
    });
    await writeFile(join(dir,'relation.json'),JSON.stringify(position,null,2));
    assert.ok(position.offset<position.width/4,'关系名远离两端 '+JSON.stringify(position));
  });
  await step('打开手稿，直接从标题下方进入比较',async()=>{
    await button('读正文').click();await heading(manuscript).waitFor();await settle(page);
    const tool=await button('比较',reader).boundingBox(),title=await heading(manuscript).boundingBox();
    const summary=await reader.locator('.record-lead').first().boundingBox();
    assert.ok(tool.y>=title.y&&tool.y+tool.height<=summary.y&&tool.y>0,'常用操作应在正文之前');
  });
  await step('按初版查找另一方，并排核读两份内容',async()=>{
    await button('比较',reader).click();
    await compare.getByRole('searchbox',{name:'对比对象'}).fill('1687 初版');
    await compare.locator('.ob-choices button').filter({has:page.getByText(edition,{exact:true})}).click();
    for(const name of [manuscript,edition])await compare.getByRole('region',{name:'内容 · '+name}).waitFor();
  });
  await step('返回手稿，收起详情，依次选中不同层的节点',async()=>{
    await button('返回记录',compare).click();await heading(manuscript).waitFor();await button('详情').click();
    await reader.waitFor({state:'hidden'});await settle(page);
    for(const id of ['guide:gravity','guide:comet','event:comet-return','r:principia','r:ms69'])await pick(id);
    await button('读正文').click();await heading(manuscript).waitFor();
  });
}
