import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {shortCaptionDiagram} from '../fixtures/short-captions.mjs';
import {settle} from '../authoring/files.mjs';
import {assertMarkClearance,verifyPng} from './linkpairs.mjs';

// Two single-layer stories exercise short links near the viewport boundary,
// long selected titles and both participant-role directions.
export async function run({page,step,openProject,dir,button}){
  const cases=[['port',false],['port',true],['book',false],['book',true]];
  for(const [index,[kind,reverse]] of cases.entries()){
    const fixture=await shortCaptionDiagram(kind,reverse),file=join(dir,`${kind}-${reverse}.mlproj`);
    await writeFile(file,fixture.bytes);await openProject(file);
    const caption=page.locator('[data-relation-caption]').filter({hasText:fixture.caption});
    let number;
    await step(`${kind} ${reverse?'反向':'正向'} · 选择人物并检查近线名称`,async()=>{
      await settle(page);await caption.waitFor({state:'visible'});
      number=await caption.locator('[data-link-mark]').getAttribute('data-link-mark');
      const rid=JSON.stringify(['node-display','map',fixture.nodeId]);
      const point=await page.evaluate(id=>{const n=window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===id);
        const canvas=document.querySelector('[data-spatial-canvas]').getBoundingClientRect();
        return {x:canvas.x+n.screen.x,y:canvas.y+n.screen.y};},rid);
      await page.mouse.click(point.x,point.y);await settle(page);
      if(kind==='port'){await button('连线').click();await settle(page);}
      assert.notEqual(await caption.getAttribute('data-placement'),'margin');
      assert.equal(await caption.locator('[data-link-mark]').getAttribute('data-link-mark'),number);
      const box=await caption.boundingBox();assert.ok(box);
      assert.ok(Math.hypot(box.x+box.width/2-point.x,box.y+box.height/2-point.y)<170,JSON.stringify({box,point}));
      const collisions=await caption.evaluate(el=>{
        const r=el.getBoundingClientRect(),hits=b=>r.left<b.right&&b.left<r.right&&r.top<b.bottom&&b.top<r.bottom;
        return [...document.querySelectorAll('.spatial-label[data-visible=true],[data-link-end],[data-relation-caption],.canvas-toolbar > *')]
          .filter(item=>item!==el&&item.getClientRects().length&&getComputedStyle(item).visibility!=='hidden'&&hits(item.getBoundingClientRect()))
          .map(item=>item.textContent||item.dataset.linkEnd);
      });
      assert.deepEqual(collisions,[]);await assertMarkClearance(page);
      if(kind==='port'){await button('退出连线').click();await settle(page);}
      await page.locator('button[data-relation-caption]').filter({hasText:fixture.caption}).waitFor();
    });
    await step(`${kind} ${reverse?'反向':'正向'} · 悬停和键盘打开`,async()=>{
      await caption.hover();await page.locator('[data-relation-trace]').waitFor();
      assert.equal(await page.locator('[data-relation-trace]').getAttribute('data-relation-trace'),await caption.getAttribute('data-relation-caption'));
      assert.equal(await page.locator('.spatial-label[data-traced]').count(),2);
      await caption.focus();
      assert.equal(await caption.evaluate(el=>document.activeElement===el),true,'选中人物时，关系名称应获得键盘焦点');
      await page.keyboard.press('Enter');await page.getByRole('region',{name:'关系详情'}).waitFor();
      await button('关闭关系详情').click();await settle(page);
      await caption.click();await page.getByRole('region',{name:'关系详情'}).waitFor();
      await button('关闭关系详情').click();await settle(page);
      const canvas=await page.locator('[data-spatial-canvas]').boundingBox();
      await page.mouse.click(canvas.x+8,canvas.y+canvas.height-80);await settle(page);
      await page.mouse.move(5,95);await caption.focus();await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab');
      assert.equal(await caption.evaluate(el=>document.activeElement===el),true,'关系名称应获得键盘焦点');
      await page.keyboard.press('Enter');await page.getByRole('region',{name:'关系详情'}).waitFor();
      await button('关闭关系详情').click();await settle(page);
    });
    await step(`${kind} ${reverse?'反向':'正向'} · 选中人物并导出编号`,async()=>{
      const rid=JSON.stringify(['node-display','map',fixture.nodeId]);
      const point=await page.evaluate(id=>{const n=window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===id);
        const canvas=document.querySelector('[data-spatial-canvas]').getBoundingClientRect();
        return {x:canvas.x+n.screen.x,y:canvas.y+n.screen.y};},rid);
      await page.mouse.click(point.x,point.y);await settle(page);
      assert.equal(await caption.locator('[data-link-mark]').getAttribute('data-link-mark'),number);
      const keys=await page.locator('[data-link-mark]:visible').evaluateAll(nodes=>nodes.map(el=>({color:getComputedStyle(el).backgroundColor,opacity:.85})));
      assert.equal(keys.length,fixture.workspace.relations.length*3);
      const [download]=await Promise.all([page.waitForEvent('download'),chooseCommand(button,'视图','导出图片')]);
      const path=join(dir,`${kind}-${reverse}.png`);await download.saveAs(path);await verifyPng(page,await readFile(path),keys);
    });
    if(index<cases.length-1)await step('回到首页',async()=>{
      await page.getByText('脉络首页',{exact:true}).click();if(await button('返回首页').isVisible())await button('返回首页').click();
      await button('打开项目').waitFor();
    });
  }
}
