import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {checkCanvasCount} from './canvas-count.mjs';

function observeOpening(){
  const changes=[];
  let previous=null;
  const start=performance.now();
  function sample(){
    const count=document.querySelector('main .canvas-status-count')?.textContent?.trim();
    const labels=[...document.querySelectorAll('main .spatial-label[data-visible=true][data-kind=record]')];
    const visible=labels.filter(label=>Number(label.style.opacity)>0).length;
    const key=JSON.stringify([count,visible]);
    if(key!==previous){
      changes.push({ms:Math.round(performance.now()-start),count,visible});
      previous=key;
    }
    frame=requestAnimationFrame(sample);
  }
  let frame=requestAnimationFrame(sample);
  const mutation=new MutationObserver(()=>{
    if(!document.querySelector('.canvas-status-count'))return;
    cancelAnimationFrame(frame);
    sample();
  });
  mutation.observe(document.body,{childList:true,characterData:true,subtree:true});
  window.__openingSample=()=>{mutation.disconnect();cancelAnimationFrame(frame);return changes;};
}

export async function run({openProject,page,step,dir,button}){
  await page.evaluate(observeOpening);
  await openProject('newton',{read:true});
  await step('首屏出现节点后核对可见数量，不点击唤醒画布',async()=>{
    await checkCanvasCount(page,52);
    const changes=await page.evaluate(()=>window.__openingSample());
    await writeFile(join(dir,'opening.json'),JSON.stringify(changes,null,2));
    assert.ok(changes.some(frame=>frame.visible>0));
    assert.deepEqual(changes.filter(frame=>frame.visible>0&&frame.count!=='52 个可见节点'),[]);
  });
  await step('在入口层直接打开书页，确认记录和正文相符',async()=>{
    const titles=['白光由不同色光组成','用引力解释天体运动','预言彗星再次回归'];
    const books=page.locator('button.spatial-content-badge[data-reading-entry]:visible');
    assert.equal(await books.count(),titles.length);
    for(const title of titles)await books.and(page.getByRole('button',{name:new RegExp(title)})).waitFor();
    assert.equal(await button('详情').getAttribute('aria-expanded'),'false');
    await books.and(page.getByRole('button',{name:/白光由不同色光组成/})).click();
    const content=page.getByRole('region',{name:'记录内容'});
    await content.getByRole('heading',{name:titles[0]}).waitFor();
    assert.match(await content.innerText(),/棱镜/);
    assert.equal(await button('详情').getAttribute('aria-expanded'),'true');
    assert.equal(await books.count(),0);
  });
}
