import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {settle} from '../authoring/files.mjs';

export async function run({page,step,openProject,dir,width}){
  if(width===1440)await page.setViewportSize({width:1280,height:800});
  await openProject('newton',{read:true});
  const picker=page.getByRole('combobox',{name:'当前视图'});
  const canvas=page.locator('.spatial-canvas-host canvas');
  await settle(page);await picker.waitFor();
  const first=await picker.inputValue(),last=await picker.locator('option').filter({hasText:'从观测到出版'}).getAttribute('value');
  assert.notEqual(first,last);
  const start=await canvas.first().elementHandle();
  const observations=[];
  async function watch(){
    await page.evaluate(()=>{
      const initial=document.querySelector('.spatial-canvas-host canvas');
      const frames=[];window.menuFrames=frames;
      const sample=()=>{
        if(window.menuFrames!==frames||frames.length>2000)return;
        const host=document.querySelector('.spatial-canvas-host');
        const pending=!!document.querySelector('.canvas-frame[data-projection-pending=true],.spatial-presentation-wait');
        frames.push({same:initial===host?.querySelector('canvas'),inert:!!host?.closest('[inert]'),pending,
          feedback:!!document.querySelector('.spatial-loading progress,.spatial-presentation-wait progress'),
          labels:document.querySelectorAll('.spatial-label[data-visible=true]').length});
        requestAnimationFrame(sample);
      };
      sample();
    });
  }
  async function finish(next,n){
    assert.equal(await picker.inputValue(),next);
    await page.waitForFunction(total=>{
      const canvas=document.querySelector('.spatial-canvas-host canvas');
      return canvas&&!canvas.closest('[inert]')&&!document.querySelector('.spatial-presentation-wait,.canvas-frame > .spatial-loading')&&
        window.__spatialDebug?.diagnose().nodes.filter(n=>n.kind==='record'&&n.frame?.visible).length===total;
    },n);
    await settle(page);
    const frames=await page.evaluate(()=>{const frames=window.menuFrames;delete window.menuFrames;return frames;});
    observations.push({next,total:n,frames});
    await writeFile(join(dir,'menu.json'),JSON.stringify(observations));
    assert.ok(frames.every(f=>f.same),'切换时画布被卸载');
    assert.ok(frames.every(f=>!f.pending||f.feedback),'切换等待时缺少进度状态');
    assert.ok(frames.every(f=>!f.pending||f.inert),'新视图就绪前允许了操作');
    assert.ok(frames.at(-1).labels>0&&!frames.at(-1).inert);
    assert.ok(await start.evaluate(el=>el===document.querySelector('.spatial-canvas-host canvas')));
  }
  async function choose(key){
    await picker.click();await page.keyboard.press(key);await page.keyboard.press('Enter');
  }
  await step('从右上角读法菜单切换到从观测到出版，核对全部 69 处显示',async()=>{
    await watch();await choose('End');await finish(last,69);
  });
  await step('切回三项发现，原画布保留且 52 处显示可用',async()=>{
    await watch();await choose('Home');await finish(first,52);
  });
  await step('连续切换三次，迟到的画面不得覆盖最后的读法',async()=>{
    await watch();await choose('End');await choose('Home');await choose('End');await finish(last,69);
  });
}
