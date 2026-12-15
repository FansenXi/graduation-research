import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,load,settle} from '../authoring/files.mjs';
import {decodeProject} from '../../../dist/project-files/src/index.js';

// The project is opened from the home page through the file chooser. State
// assertions read exported projects; the debug view only observes rendered positions.
export async function run(ctx){
  const {page,button,step,openProject}=ctx;
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const bytes=await readFile(source),original=await load(source);
  const ids=['node:a:letters','node:b:letters'];
  const display=(w,id)=>config(w).nodeDisplays.find(n=>n.id===id);
  const render=id=>JSON.stringify(['node-display',original.views[0].id,id]);
  const canvas=page.locator('.spatial-canvas-host canvas').first();
  const point=async id=>{
    const box=await canvas.boundingBox();
    const node=await page.evaluate(renderId=>window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===renderId),render(id));
    assert.ok(node?.frame?.visible&&node.screen.inFront,`节点 ${id} 不在画面中`);
    return {x:box.x+node.screen.x,y:box.y+node.screen.y};
  };
  const camera=()=>page.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  const drag=async(p,dx,dy)=>{await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(p.x+dx,p.y+dy,{steps:12});await page.mouse.up();};
  const status=text=>page.getByRole('status').filter({hasText:text}).first().waitFor({timeout:30000});
  await openProject('demo');
  await step('选择模式下单击、双击与空白平移',async()=>{
    assert.equal(await button('选择').getAttribute('aria-pressed'),'true');
    let a=await point(ids[0]);await page.mouse.move(a.x,a.y);
    assert.equal(await canvas.evaluate(el=>getComputedStyle(el).cursor),'move');
    await page.mouse.click(a.x,a.y);
    await page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name:'叶宁',exact:true}).waitFor();
    const before=await camera();
    const b=await point(ids[1]);await page.mouse.dblclick(b.x,b.y,{delay:70});await settle(page);
    const after=await camera();
    assert.ok(Math.hypot(...after.map((v,i)=>v-before[i]))>.01,'双击应定位到节点');
    const box=await canvas.boundingBox(),start={x:box.x+box.width*.8,y:box.y+box.height*.85};
    const panBefore=await camera();await drag(start,50,30);await settle(page);
    const panAfter=await camera();assert.ok(Math.hypot(...panAfter.map((v,i)=>v-panBefore[i]))>.01,'空白拖动应平移画布');
    await button('适配视图').click();await settle(page);
  });
  let single;
  await step('选择模式直接拖动并在松手前看到节点移动',async()=>{
    const a=await point(ids[0]),before=await camera();
    await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(a.x+70,a.y+40,{steps:12});
    await page.waitForTimeout(200);const preview=await point(ids[0]);
    assert.ok(Math.hypot(preview.x-a.x-70,preview.y-a.y-40)<8,'松手前预览应跟随指针');
    await page.mouse.up();await status('已移动 1 个节点显示');await settle(page);
    const after=await camera();assert.ok(Math.hypot(...after.map((v,i)=>v-before[i]))<.01,'拖动节点时画布不应平移');
    single=await save('单节点移动');
    assert.notDeepEqual(display(single,ids[0]).position,display(original,ids[0]).position);
    for(const n of config(original).nodeDisplays.filter(n=>n.id!==ids[0]))assert.deepEqual(display(single,n.id),n);
    assert.deepEqual(single.records,original.records);assert.deepEqual(single.relations,original.relations);
    assert.deepEqual(config(single).relationDisplays,config(original).relationDisplays);
  });
  await step('撤销和重做单节点拖动',async()=>{
    await button('撤销').click();await status('已撤销');const undone=await save('单节点撤销');
    assert.deepEqual(config(undone).nodeDisplays,config(original).nodeDisplays);
    await button('重做').click();await status('已重做');assert.deepEqual(await save('单节点重做'),single);
  });
  await step('首笔提交尚未返回时继续拖动，落点与撤销次序保持一致',async()=>{
    let release;const gate=new Promise(resolve=>{release=resolve;});let first=true;
    const pattern='**/*-position-offset';
    await page.route(pattern,async route=>{if(first){first=false;await gate;}await route.continue();});
    try{
      const a=await point(ids[0]),request=page.waitForRequest(pattern);
      await drag(a,35,20);const revision=(await request).postDataJSON().expectedRevision;
      await page.waitForTimeout(200);const b=await point(ids[0]);
      assert.ok(Math.hypot(b.x-a.x-35,b.y-a.y-20)<8,'未提交的第一笔应保留预览');
      await drag(b,30,-15);await page.waitForTimeout(200);const c=await point(ids[0]);
      assert.ok(Math.hypot(c.x-a.x-65,c.y-a.y-5)<8,'第二笔应从预览位置继续');
      const second=page.waitForResponse(r=>r.url().endsWith('/commit-position-offset')&&
        r.request().postDataJSON().expectedRevision===revision+1,{timeout:30000});
      release();assert.equal((await second).status(),200);await settle(page);
      const burst=await save('连续拖动');assert.notDeepEqual(display(burst,ids[0]).position,display(single,ids[0]).position);
      await button('撤销').click();await status('已撤销');const firstMove=await save('撤销连续第二笔');
      assert.notDeepEqual(display(firstMove,ids[0]).position,display(single,ids[0]).position);
      await button('撤销').click();await status('已撤销');assert.deepEqual(await save('撤销连续两笔'),single);
      await button('重做').click();await status('已重做');assert.deepEqual(await save('重做连续第一笔'),firstMove);
      await button('重做').click();await status('已重做');assert.deepEqual(await save('重做连续两笔'),burst);
      await button('撤销').click();await status('已撤销');await button('撤销').click();await status('已撤销');
    }finally{release();await page.unroute(pattern);}
  });
  let multi;
  await step('多选后拖动其中一个节点，两个节点一起移动',async()=>{
    let a=await point(ids[0]),b=await point(ids[1]);
    await page.mouse.click(a.x,a.y);await page.keyboard.down('Control');await page.mouse.click(b.x,b.y);await page.keyboard.up('Control');
    await page.waitForTimeout(300);a=await point(ids[0]);await drag(a,45,30);await status('已移动 2 个节点显示');
    multi=await save('多节点移动');
    for(const id of ids)assert.notDeepEqual(display(multi,id).position,display(single,id).position);
    const d=ids.map(id=>({x:display(multi,id).position.x-display(single,id).position.x,y:display(multi,id).position.y-display(single,id).position.y}));
    assert.ok(Math.hypot(d[0].x-d[1].x,d[0].y-d[1].y)<.001);
    for(const n of config(single).nodeDisplays.filter(n=>!ids.includes(n.id)))assert.deepEqual(display(multi,n.id),n);
  });
  await step('按 Esc 取消拖动，再撤销和重做多节点移动',async()=>{
    const a=await point(ids[0]);await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(a.x+40,a.y+25,{steps:8});
    await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await save('取消拖动'),multi);
    await button('撤销').click();await status('已撤销');assert.deepEqual(await save('多节点撤销'),single);
    await button('重做').click();await status('已重做');assert.deepEqual(await save('多节点重做'),multi);
  });
  let auto;
  await step('将通信层设为自动排布',async()=>{
    await button('「通信」的更多操作').click();await page.getByRole('menuitem',{name:'编辑名称和定义'}).click();
    const editor=page.getByRole('complementary',{name:'图层编辑器'}),box=editor.getByRole('checkbox',{name:'自动排布'});
    await box.click();const dialog=page.getByRole('dialog',{name:'启用自动排布'});await dialog.waitFor();await button('启用自动排布',dialog).click();
    await editor.getByRole('checkbox',{name:'自动排布',checked:true,disabled:false}).waitFor({timeout:30000});await button('关闭编辑面板').click();
    auto=await save('自动排布');assert.equal(config(auto).layers.find(l=>l.id==='layer:letters').mailuoLayoutMode,'auto');
  });
  await step('自动排布时拖动节点等待确认，取消后仍可从空白处平移',async()=>{
    await settle(page);const a=await point(ids[0]);await page.mouse.move(a.x,a.y);
    assert.equal(await canvas.evaluate(el=>getComputedStyle(el).cursor),'move');
    const before=await camera();await drag(a,55,35);
    const dialog=page.getByRole('dialog',{name:'切换为手动排布'});
    await dialog.waitFor({timeout:30000});
    assert.deepEqual(await camera(),before,'自动排布时拖动节点也不应平移');
    await button('取消',dialog).click();await status('已取消移动');await settle(page);
    const restored=await point(ids[0]);
    assert.ok(Math.hypot(restored.x-a.x,restored.y-a.y)<3,'取消后节点应回到原位');
    const box=await canvas.boundingBox();
    await drag({x:box.x+box.width*.8,y:box.y+box.height*.85},50,30);await settle(page);
    const after=await camera();assert.ok(Math.hypot(...after.map((v,i)=>v-before[i]))>.01,'空白拖动应平移画布');
    assert.equal(await dialog.isVisible(),false);
    assert.deepEqual(await save('自动层选择拖动'),auto);
  });
  let movedAuto;
  await step('移动工具保留自动层确认和取消',async()=>{
    await button('移动').click();let a=await point(ids[0]);await drag(a,55,35);
    const dialog=page.getByRole('dialog',{name:'切换为手动排布'});await dialog.waitFor({timeout:30000});
    await button('取消',dialog).click();await dialog.waitFor({state:'hidden'});assert.deepEqual(await save('取消转手动'),auto);
    a=await point(ids[0]);await drag(a,55,35);await dialog.waitFor({timeout:30000});
    await button('移动并转为手动排布',dialog).click();await status('已移动');movedAuto=await save('确认转手动');
    assert.equal(config(movedAuto).layers.find(l=>l.id==='layer:letters').mailuoLayoutMode,'manual');
    await button('撤销').click();await status('已撤销');assert.deepEqual(await save('撤销转手动'),auto);
    await button('重做').click();await status('已重做');assert.deepEqual(await save('重做转手动'),movedAuto);
  });
  await step('连线工具仍以单击选起点',async()=>{
    await button('连线').click();const a=await point(ids[0]);await page.mouse.click(a.x,a.y);
    await page.getByText('起点：叶宁',{exact:true}).waitFor();await button('退出连线').click();
    assert.deepEqual(await save('连线工具'),movedAuto);
  });
  await step('建点工具中的节点拖动仍由画布处理',async()=>{
    await button('画布建点').click();await button('退出建点').waitFor();
    const a=await point(ids[0]),before=await camera();await drag(a,45,25);await settle(page);
    const after=await camera();assert.ok(Math.hypot(...after.map((v,i)=>v-before[i]))>.01);
    await button('退出建点').click();assert.deepEqual(await save('建点工具'),movedAuto);
  });
  await step('预览模式拖动节点不改项目',async()=>{
    await button('预览').click();await button('返回编辑').waitFor();await settle(page);
    const a=await point(ids[0]);await drag(a,45,25);await settle(page);
    await button('返回编辑').click();await button('预览').waitFor();assert.deepEqual(await save('预览拖动'),movedAuto);
    assert.deepEqual(await readFile(source),bytes);
  });
  await step('从项目文件重开已下载副本，核对写回的节点位置',async()=>{
    await button('项目文件').click();
    const files=page.getByRole('region',{name:'项目文件'}),guard=page.getByRole('dialog',{name:'未保存的修改'});
    await button('打开项目',files).click();await guard.waitFor();
    const chooser=page.waitForEvent('filechooser');await button('切换并打开',guard).click();
    await (await chooser).setFiles(join(ctx.dir,'重做转手动.mlproj'));
    await guard.waitFor({state:'hidden'});await files.getByText('重做转手动.mlproj',{exact:true}).waitFor();
    await button('关闭项目文件').click();assert.deepEqual(await save('重开核对'),movedAuto);
    assert.deepEqual(await readFile(source),bytes);
  });
  await step('从首页打开可写副本，拖动后写回原文件',async()=>{
    await button('返回工作区首页').click();await button('新建项目').waitFor();
    const filename='直接拖动写回.mlproj';
    // Only the native picker is substituted; OPFS supplies the writable file and backup.
    await page.evaluate(async({filename,bytes})=>{
      const handle=await (await navigator.storage.getDirectory()).getFileHandle(filename,{create:true});
      const stream=await handle.createWritable();await stream.write(Uint8Array.from(bytes));await stream.close();
      Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>[handle]});
    },{filename,bytes:Array.from(bytes)});
    const readDisk=()=>page.evaluate(async filename=>{
      const file=await (await (await navigator.storage.getDirectory()).getFileHandle(filename)).getFile();
      return Array.from(new Uint8Array(await file.arrayBuffer()));
    },filename).then(data=>Buffer.from(data));
    await button('打开项目').click();await button('写回原文件').waitFor({timeout:30000});await settle(page);
    const a=await point(ids[0]);await drag(a,50,35);await status('已移动 1 个节点显示');
    assert.deepEqual(await readDisk(),bytes,'写回前原文件应保持不变');
    await button('项目文件').click();const files=page.getByRole('region',{name:'项目文件'});
    const pending=page.waitForEvent('download');await button('下载项目副本',files).click();
    const expected=await decodeProject(await readFile(await(await pending).path()));
    await button('写回原文件',files).click();
    await files.getByText('已写回「'+filename+'」，原文件备份已保留。',{exact:true}).waitFor({timeout:30000});
    const saved=await decodeProject(await readDisk());assert.deepEqual(saved.workspace,expected.workspace);
    assert.notDeepEqual(display(saved.workspace,ids[0]).position,display(original,ids[0]).position);
    for(const n of config(original).nodeDisplays.filter(n=>n.id!==ids[0]))assert.deepEqual(display(saved.workspace,n.id),n);
    assert.deepEqual(await readFile(source),bytes);
  });
}
