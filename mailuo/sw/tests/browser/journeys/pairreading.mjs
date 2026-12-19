import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step,dir,openProject}=ctx;
  const {center}=readingMap(ctx);
  await openProject('newton',{read:true});
  const entry='预言彗星再次回归',prediction='1705 年预言彗星回归',returning='1758 年末再次观测到彗星';
  const reader=page.getByRole('region',{name:'记录内容'}),compare=page.getByRole('region',{name:'关联比较'});
  const search=compare.getByRole('searchbox',{name:'对比对象'});
  const frames={};
  async function capture(key){
    await settle(page);
    const frame=await page.evaluate(()=>{
      const box=el=>{
        const r=el.getBoundingClientRect();
        return {x:r.x,y:r.y,w:r.width,h:r.height,overflow:el.scrollWidth-el.clientWidth};
      };
      return {camera:window.__spatialDebug.snapshot().camera,
        canvas:box(document.querySelector('.spatial-canvas-host')),
        panel:box(document.querySelector('.properties-dock')),
        text:document.querySelector('.canvas-status-count')?.textContent,
        bodies:[...document.querySelectorAll('.ob-record-body')].map(box),
        header:[...document.querySelectorAll('.ob-controls b,.ob-partner')].map(box),
        planes:[...document.querySelectorAll('[data-reading-plane]')].filter(n=>n.style.visibility==='visible').map(e=>({title:e.textContent,...box(e)})),
        labels:[...document.querySelectorAll('[data-relation-caption]')].filter(n=>n.getBoundingClientRect().width).map(e=>({title:e.textContent,...box(e)})),
        hot:[...document.querySelectorAll('.spatial-label[data-selected=true]')].map(box),
      };
    });
    frames[key]=frame;
    await writeFile(join(dir,'layout.json'),JSON.stringify(frames,null,2));
    if(frame.bodies.length){
      assert.equal(frame.bodies.length,2);
      const [a,b]=frame.bodies;
      assert.ok(a.w>=200&&b.w>=200&&a.x+a.w<b.x&&Math.abs(a.y-b.y)<1,'两段正文未并排对齐');
      assert.ok(frame.header[0].x<b.x&&frame.header[1].x>=b.x-2,'标题必须对应下方正文');
      assert.ok([frame.panel,...frame.bodies,...frame.header].every(r=>r.overflow<2),'正文横向溢出');
      for(const l of frame.labels)for(const p of frame.planes){
        assert.ok(l.x>=p.x+p.w||p.x>=l.x+l.w||l.y>=p.y+p.h||p.y>=l.y+l.h,l.title+' 与 '+p.title+' 重叠');
      }
    }
    return frame;
  }
  await step('从首页打开彗星导读，读 1705 年预言',async()=>{
    await page.mouse.click(...await center(entry));
    await button('读正文').click();
    await reader.getByRole('button',{name:/前往 .*1705 年预言彗星回归/}).click();
    await reader.getByRole('heading',{name:prediction,exact:true}).waitFor();
    await capture('prediction');
  });
  await step('单击 1758 年的观测，确认正文同步更新',async()=>{
    await page.mouse.click(...await center(returning));
    await reader.getByRole('heading',{name:returning,exact:true}).waitFor();
    assert.match(await reader.innerText(),/1758 年 12 月 25 日/);
    await capture('original');
  });
  await step('从观测进入比较，选择预言',async()=>{
    await button('比较').click();await search.waitFor();
    assert.ok(await search.evaluate(e=>e===document.activeElement));
    await page.keyboard.type('1705');
    await compare.locator('.ob-choices button').filter({has:page.getByText(prediction,{exact:true})}).click();
    await compare.locator('.ob-partner').waitFor();
    const first=compare.getByRole('region',{name:'内容 · '+returning});
    const second=compare.getByRole('region',{name:'内容 · '+prediction});
    assert.match(await first.innerText(),/1758 年 12 月 25 日/);
    assert.match(await second.innerText(),/1531、1607、1682/);
    await capture('pair');
  });
  const errata='牛顿致哈雷：传递《原理》勘误';
  await step('更换对象，查同一天的三条结果，方向键定位信件',async()=>{
    await compare.locator('.ob-partner').click();await search.waitFor();
    assert.ok(await search.evaluate(e=>e===document.activeElement));
    await page.keyboard.type('1686-10-18');
    const list=compare.locator('.ob-choices button');
    const items=await list.allInnerTexts();
    assert.equal(items.length,3);
    const i=items.findIndex(text=>text.includes(errata));
    assert.ok(i>0);
    await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowUp');
    assert.ok(await search.evaluate(e=>e===document.activeElement));
    for(let k=0;k<=i;k++)await page.keyboard.press('ArrowDown');
    assert.ok(await list.nth(i).evaluate(e=>e===document.activeElement));
    await capture('search');
  });
  await step('回车确认勘误信，再从画布选回预言',async()=>{
    await page.keyboard.press('Enter');
    await compare.locator('.ob-partner').filter({hasText:errata}).waitFor();
    await capture('letter');
    await compare.locator('.ob-partner').click();await search.waitFor();await settle(page);
    await page.mouse.click(...await center(prediction));
    await compare.locator('.ob-partner').filter({hasText:prediction}).waitFor();
    await capture('again');
  });
  await step('退出并核对观测正文与画布位置',async()=>{
    await button('返回记录',compare).click();
    await reader.getByRole('heading',{name:returning,exact:true}).waitFor();
    const back=await capture('back');
    assert.equal(back.panel.w,frames.original.panel.w);
    assert.equal(back.canvas.w,frames.original.canvas.w);
    assert.equal(back.text,frames.original.text);
    for(const key of ['distance','yaw','pitch','fitDistance','extraZoom'])assert.equal(back.camera[key],frames.original.camera[key]);
    assert.deepEqual(back.camera.target,frames.original.camera.target);
  });
}
