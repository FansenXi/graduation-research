// Pause the first worker at script load. Nothing in this journey writes
// application state except normal editor controls.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {config,download,load,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,openProject,button,dir}=ctx;
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source),copy=join(dir,'中断排布.mlproj');
  await writeFile(copy,bytes,{flag:'wx'});
  const original=await load(copy),{layers,nodeDisplays}=config(original);
  const [first,second]=layers.filter(layer=>nodeDisplays.some(n=>n.layerId===layer.id&&n.position));
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const box=editor.getByRole('checkbox',{name:'自动排布',exact:true});
  const modal=page.getByRole('dialog',{name:'启用自动排布'});
  const open=async layer=>{
    await button('「'+layer.name+'」的更多操作').click();
    await page.getByRole('menuitem',{name:'编辑名称和定义'}).click();
    assert.equal(await editor.getByLabel('图层名称',{exact:true}).inputValue(),layer.name);
    assert.equal(await box.isChecked(),false);
    await box.click();await modal.waitFor();
  };
  const save=async name=>{
    const w=await download(ctx,name);
    await button('关闭项目文件').click();return w;
  };
  const geometry=async()=>{
    await page.locator('.canvas-frame[data-projection-pending="true"]').waitFor({state:'hidden'});
    await settle(page);
    return page.evaluate(()=>window.__spatialDebug.diagnose().nodes
      .filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>[n.renderId,n.frame.position]));
  };
  await openProject(copy);
  let initial,manual,automatic,placed;
  await step('同时显示两层，保存手动位置与画面',async()=>{
    for(const layer of [first,second])if(!layer.visible){
      await button('显示「'+layer.name+'」').click();await button('隐藏「'+layer.name+'」').waitFor();
    }
    await button('适配视图').click();
    initial=await save('手动');manual=await geometry();
    assert.equal(manual.length,config(initial).nodeDisplays.filter(n=>config(initial).layers.some(l=>l.id===n.layerId&&l.visible)).length);
  });
  const log={starts:0,commits:[]},gate=Promise.withResolvers(),started=Promise.withResolvers();
  page.on('request',r=>{
    if(new URL(r.url()).pathname.endsWith('/commit-layer-action'))log.commits.push(r.postDataJSON().requestId);
  });
  await page.route('**/assets/canvas-layout.worker-*.js',async route=>{
    log.starts++;started.resolve();await gate.promise;await route.continue();
  });
  try{
    await step('让第一层试算停在加载阶段，检查确认前没有提交',async()=>{
      // A worker request may reach the route without a page request event.
      // Observe the handler that actually owns the pause.
      const timer=setTimeout(()=>started.reject(Error('试算未启动')),20000);
      try{await Promise.all([open(first),started.promise]);}
      finally{clearTimeout(timer);}
      assert.equal(log.commits.length,0);
    });
    await step('取消第一层，核对下载文件和已显示的位置',async()=>{
      await button('取消',modal).click();await modal.waitFor({state:'hidden'});
      await button('关闭编辑面板').click();
      assert.deepEqual(await save('取消后'),initial);
      assert.deepEqual(await geometry(),manual);assert.equal(log.commits.length,0);
    });
    await step('确认另一层，提交成功后才允许旧试算返回',async()=>{
      await open(second);
      const [reply]=await Promise.all([page.waitForResponse('**/commit-layer-action'),button('启用自动排布',modal).click()]);
      assert.equal(reply.status(),200);assert.equal(log.commits.length,1);
      gate.resolve();
      await editor.getByRole('checkbox',{name:'自动排布',exact:true,checked:true,disabled:false}).waitFor();
      assert.equal(await box.isChecked(),true);
      await button('关闭编辑面板').click();
      placed=await geometry();assert.notDeepEqual(placed,manual);assert.equal(placed.length,manual.length);
      automatic=await save('只修改第二层');
      assert.equal(config(automatic).layers.find(l=>l.id===second.id).mailuoLayoutMode,'auto');
      for(const n of config(automatic).nodeDisplays){
        if(n.layerId===second.id)assert.ok(!Object.hasOwn(n,'position')&&!Object.hasOwn(n,'fixed'));
        else assert.deepEqual(n,config(initial).nodeDisplays.find(prev=>prev.id===n.id));
      }
    });
    await step('撤销一次即回到两层原始位置',async()=>{
      await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
      assert.deepEqual(await save('撤销后'),initial);assert.deepEqual(await geometry(),manual);
    });
    await step('独立重做第二层，核对结果与先前画面完全一致',async()=>{
      await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
      assert.deepEqual(await save('重做后'),automatic);assert.deepEqual(await geometry(),placed);
      assert.equal(log.starts,1);assert.equal(log.commits.length,1);
      assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
    });
  }finally{
    gate.resolve();
    await page.unrouteAll({behavior:'wait'});
    await writeFile(join(dir,'interruption.json'),JSON.stringify({...log,manual,placed},null,2));
  }
}
