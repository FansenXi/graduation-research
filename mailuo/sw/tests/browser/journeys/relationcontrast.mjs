import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {openDiagram,titles} from './readingdensity.mjs';
import {settle} from '../authoring/files.mjs';

// Optional input is a single-layer project downloaded by a trial author.
// The built-in diagram also exercises two-digit keys and shared endpoints.
export async function run(ctx){
  const {page,step,dir,button,openProject}=ctx;
  if(process.env.MAILUO_RELATION_FILE)await openProject(process.env.MAILUO_RELATION_FILE);
  else await openDiagram(ctx,'editorial');
  const captions=page.locator('button[data-relation-caption]:visible');
  const measure=async key=>{
    const labels=await captions.evaluateAll(els=>els.map(el=>({
      id:el.dataset.relationCaption,opacity:+getComputedStyle(el).opacity,text:el.textContent,
      number:el.querySelector('[data-link-mark]')?.dataset.linkMark
    })));
    const ends=await page.locator('[data-link-end]:visible').evaluateAll(els=>els.map(el=>({
      number:el.dataset.linkMark,opacity:+getComputedStyle(el).opacity
    })));
    await writeFile(join(dir,key+'.json'),JSON.stringify({labels,ends},null,2));
    return {labels,ends};
  };
  for(const mode of ['编辑','预览']){
    if(mode==='预览')await step('切到预览',async()=>{
      await button('预览').click();
      await button('返回编辑').waitFor();
      await settle(page);
    });
    await step(mode+'中选中主题，核对关系名称和两端编号的可读性',async()=>{
      await page.mouse.move(6,100);
      await settle(page);
      const before=await measure(mode+'-before');
      const available=await titles(page);
      const title=available.find(item=>item.complete);
      assert.ok(title);
      await page.mouse.click(title.x+title.width/2,title.y+title.height/2);
      await page.locator('.spatial-label[data-selected=true][data-visible=true]').first().waitFor();
      await page.mouse.move(6,100);
      await settle(page);
      const {labels,ends}=await measure(mode+'-after');
      assert.ok(labels.length>0&&before.labels.length>0);
      if(!process.env.MAILUO_RELATION_FILE)assert.equal(labels.length,14);
      console.log(mode,labels.length,ends.length,'最浅名称及编号',Math.min(...[...labels,...ends].map(item=>item.opacity)));
      assert.ok([...labels,...ends].every(item=>item.opacity>=.6));
      for(const label of labels){
        if(label.number)assert.equal(ends.filter(item=>item.number===label.number).length,2);
      }
      for(const end of ends)assert.ok(labels.some(label=>label.number===end.number));
    });
    await step(mode+'中悬停名称，确认追踪的是同一条关系和两个端点',async()=>{
      const target=captions.first();
      await target.hover();
      await page.locator('[data-relation-trace]').waitFor();
      assert.equal(await target.getAttribute('data-traced'),await target.getAttribute('data-relation-caption'));
      assert.equal((await target.getAttribute('aria-description')).split('\n').length,2);
    });
  }
}
