// Open the unmodified example and turn on automatic placement one layer
// at a time. The preview, confirmation, new frame and saved data are distinct.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,load,settle} from '../authoring/files.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx,{immediate=false}={}){
  const {page,button,dir,openProject,step}=ctx,measure=edgeResponse(ctx);
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source),copy=join(dir,'逐层排布.mlproj');
  await writeFile(copy,bytes,{flag:'wx'});
  const original=await load(copy),{layers,nodeDisplays}=config(original);
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const toggle=editor.getByRole('checkbox',{name:'自动排布',exact:true});
  const dialog=page.getByRole('dialog',{name:'启用自动排布'});
  const prompt='[role="dialog"][aria-label="启用自动排布"]';
  const control='.authored-layer-editor .layer-editor-group:first-of-type input[type="checkbox"]';
  const saved=async name=>{
    const w=await download(ctx,name);await button('关闭项目文件').click();
    for(const key of ['records','relations','sources'])assert.deepEqual(w[key],original[key]);
    assert.deepEqual(config(w).relationDisplays,config(original).relationDisplays);
    assert.deepEqual(config(w).nodeDisplays.map(n=>n.id),nodeDisplays.map(n=>n.id));
    return w;
  };
  await openProject(copy);
  await step('逐层打开隐藏图层，保留全部节点和关系',async()=>{
    for(const layer of layers)if(!layer.visible){
      await button('显示「'+layer.name+'」').click();
      await button('隐藏「'+layer.name+'」').waitFor();
    }
    await button('适配视图').click();await settle(page);
  });
  const changed=[];
  for(const layer of layers){
    if(!nodeDisplays.some(n=>n.layerId===layer.id&&n.position))continue;
    const ask=async()=>{
      await button('「'+layer.name+'」的更多操作').click();
      await page.getByRole('menuitem',{name:'编辑名称和定义'}).click();
      assert.equal(await editor.getByLabel('图层名称',{exact:true}).inputValue(),layer.name);
      assert.equal(await toggle.isChecked(),false);
      const preview=await measure(toggle,{name:layer.name+' · 勾选',event:'click',
        feedback:{kind:'visible',selector:control+':disabled'},feedbackName:'disabled-control',
        complete:{kind:'visible',selector:prompt}},()=>toggle.click());
      assert.equal(preview.requests.filter(r=>r.operation.startsWith('commit')).length,0);
      await dialog.waitFor();
    };
    const apply=async()=>{
      const confirm=button('启用自动排布',dialog);
      const sample=await measure(confirm,{name:layer.name+' · 确认',event:'click',
        feedback:{kind:'hidden',selector:prompt},feedbackName:'dialog-closed',
        complete:{all:[{kind:'visible',selector:control+':checked:enabled'},
          {kind:'request',operations:['commit-layer-action']},
          {kind:'scene',count:nodeDisplays.length,newFrame:true,newProjection:true}]}},()=>confirm.click());
      assert.equal(sample.requests.filter(r=>r.operation==='commit-layer-action'&&r.status===200).length,1);
      assert.ok(sample.publishedMs>=0&&sample.publishedMs<=sample.resultMs);
      assert.ok(await toggle.isChecked());changed.push(layer.id);
      await button('关闭编辑面板').click();
      // A stale counter can survive indefinitely on a sleeping canvas.
      // Check actual marker centres after the final HUD update, outside timing.
      await settle(page);
      const inView=await page.evaluate(()=>{
        const canvas=document.querySelector('.spatial-canvas-host canvas');
        return window.__spatialDebug.diagnose().nodes.filter(n=>n.kind==='record'&&n.frame?.visible&&
          n.screen?.inFront&&n.screen.x>=0&&n.screen.x<canvas.clientWidth&&n.screen.y>=0&&n.screen.y<canvas.clientHeight).length;
      });
      const total=nodeDisplays.length;
      assert.equal(await page.locator('.canvas-status-count').innerText(),
        inView+' 个可见节点'+(inView<total?' / 共 '+total+' 个':''));
    };
    if(immediate){
      // No screenshot or artificial reading interval between the two clicks.
      await step('勾选「'+layer.name+'」自动排布后立即确认，核对新一帧',async()=>{await ask();await apply();});
    }else{
      await step('在「'+layer.name+'」的图层设置里勾选自动排布，检查确认窗',ask);
      await step('确认「'+layer.name+'」自动排布，核对勾选状态和新一帧',apply);
    }
  }
  assert.ok(changed.length>=2);
  let all;
  await step('下载全部自动排布的项目，检查每个显示的坐标和归属',async()=>{
    all=await saved('全部自动');
    for(const id of changed){
      assert.equal(config(all).layers.find(l=>l.id===id).mailuoLayoutMode,'auto');
      assert.ok(config(all).nodeDisplays.filter(n=>n.layerId===id).every(n=>!Object.hasOwn(n,'position')&&!Object.hasOwn(n,'fixed')));
    }
    for(const n of config(all).nodeDisplays)assert.equal(n.layerId,nodeDisplays.find(old=>old.id===n.id).layerId);
  });
  await step('撤销最后一层，核对原有手动位置和其他层',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const undone=await saved('撤销最后一层'),last=changed.at(-1);
    for(const n of config(undone).nodeDisplays){
      const expected=n.layerId===last?original:all;
      assert.deepEqual(n,config(expected).nodeDisplays.find(old=>old.id===n.id));
    }
  });
  await step('重做最后一层，核对下载内容并检查原文件未变',async()=>{
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.deepEqual(await saved('重做最后一层'),all);
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
  });
}
