import assert from 'node:assert/strict';
import {setup} from '../authoring/queued-nodes.mjs';

export async function run(ctx){
  const {page,step}=ctx;
  const {input}=await setup(ctx);
  const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
  const form=page.getByRole('form',{name:'新建节点'});
  const writes=[];
  page.on('request',request=>{if(request.url().endsWith('/commit-canvas-node'))writes.push(request.url());});
  for(const [corner,dx,dy] of [['左上',14,80],['右上',-14,80],['右下',-14,-58],['左下',14,-58]]){
    await step('靠近画布'+corner+'角，完整显示命名框与按钮',async()=>{
      const box=await canvas.boundingBox();
      const x=box.x+dx+(dx<0?box.width:0),y=box.y+dy+(dy<0?box.height:0);
      await page.mouse.click(x,y);
      await input.fill('分册边注 · '+corner);
      const rect=await form.boundingBox();
      assert.ok(rect.x>=box.x&&rect.x+rect.width<=box.x+box.width,'两端均须在画布内');
      assert.ok(rect.y>=box.y&&rect.y+rect.height<=box.y+box.height,'完整的名称与操作均须在画布内');
      assert.ok(rect.y>y||rect.y+rect.height<y,'浮层不得遮挡落点');
    });
    await step('按 Esc 放弃草稿，继续选择下一个位置',async()=>{
      await input.press('Escape');
      await form.waitFor({state:'detached'});
      assert.deepEqual(writes,[]);
    });
  }
}
