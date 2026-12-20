import assert from 'node:assert/strict';
import {openDiagram,titles} from './readingdensity.mjs';
import {inspectPairs} from './linkpairs.mjs';
import {settle} from '../authoring/files.mjs';

// These titles each need to wrap above their endpoint key at 1024 px.
// Selecting them must keep the complete title and its key in place.
export async function run(ctx){
  const {page,step}=ctx;
  const workspace=await openDiagram(ctx,'editorial',2);
  for(const name of ['交通校样','教育校样','港务校样']){
    await step('选中带编号的完整标题 · '+name,async()=>{
      const peers=await titles(page);
      const before=peers.find(item=>item.title===name);
      assert.ok(before?.complete);
      if(page.viewportSize().width===1024)assert.ok(before.lines>=2,'窄窗口中测量折行后的标题');
      const cameraBefore=await page.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
      await page.mouse.click(before.x+before.width/2,before.y+8);
      await page.waitForFunction(id=>[...document.querySelectorAll('.spatial-label')]
        .some(el=>el.dataset.renderId===id&&el.dataset.selected==='true'),before.id);
      await page.mouse.move(5,95);
      await settle(page);
      const after=(await titles(page)).find(item=>item.id===before.id);
      assert.deepEqual(after,before);
      assert.deepEqual(await page.evaluate(()=>window.__spatialDebug.snapshot().camera.target),cameraBefore);
      await page.waitForFunction(()=>[...document.querySelectorAll('[data-link-mark]')]
        .filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility==='visible').length===42);
      await inspectPairs(page,workspace);
      assert.deepEqual(await titles(page),peers,'换选带编号的节点不应重排相邻完整标题');
    });
  }
}
