import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {download} from '../authoring/files.mjs';

// Starts at the real home page, operates the rendered canvas and checks the downloaded project.
export async function run(ctx){
  const {page,step,button,openProject}=ctx;
  const original=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const bytes=await readFile(original),{workspace:initial}=await decodeProject(bytes);
  const target=initial.records.find(record=>record.fields.name==='叶宁');
  assert.ok(target);
  const originalDisplays=initial.views[0].authoredDisplay.nodeDisplays.filter(node=>node.entityId===target.id);
  assert.ok(originalDisplays.length>1,'共享节点应在多个图层显示');
  const rename=page.getByRole('dialog',{name:'重命名节点'}),input=rename.getByRole('textbox',{name:'节点名称'});
  const removal=page.getByRole('dialog',{name:'选区删除预览'});
  async function settle(){await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);}
  async function scene(){
    await settle();
    return page.evaluate(()=>{
      const {camera,viewOffset,selectedId}=window.__spatialDebug.snapshot(),rect=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      return {camera,selectedId,nodes:window.__spatialDebug.diagnose().nodes.filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>({
        id:n.entityId,render:n.renderId,x:n.screen.x+rect.left,y:n.screen.y+rect.top,
        error:Math.hypot(n.screen.x-viewOffset.x-viewOffset.width/2,n.screen.y-viewOffset.y-viewOffset.height/2)
      }))};
    });
  }
  async function select(center=false){
    const before=await scene(),node=before.nodes.find(item=>item.id===target.id);
    assert.ok(node,'画布应显示目标节点');
    if(center)await page.mouse.dblclick(node.x,node.y);else await page.mouse.click(node.x,node.y);
    await page.waitForFunction(id=>window.__spatialDebug?.snapshot()?.selectedId===id,target.id);
    await page.waitForTimeout(800);
    const after=await scene(),chosen=after.nodes.find(item=>item.render===node.render);
    assert.ok(chosen);
    if(center)assert.ok(chosen.error<1,'双击应定位到画布中心');
    else assert.deepEqual(after.camera,before.camera,'单击只选择，不移动镜头');
    return JSON.parse(node.render).at(-1);
  }
  async function capture(name){const saved=await download(ctx,name);if(await button('关闭项目文件').isVisible())await button('关闭项目文件').click();return saved;}
  function checkData(saved,name,missingId){
    const record=saved.records.find(item=>item.id===target.id);
    assert.ok(record);assert.equal(record.fields.name,name);
    assert.deepEqual({...record.fields,name:target.fields.name},target.fields);
    assert.deepEqual(saved.records.filter(item=>item.id!==target.id),initial.records.filter(item=>item.id!==target.id));
    assert.deepEqual(saved.sources,initial.sources);
    assert.deepEqual(saved.sourceVersions,initial.sourceVersions);
    assert.deepEqual(saved.citations,initial.citations);
    assert.deepEqual(saved.relations,initial.relations);
    const displays=saved.views[0].authoredDisplay.nodeDisplays.filter(item=>item.entityId===target.id);
    assert.deepEqual(displays,originalDisplays.filter(item=>item.id!==missingId));
  }
  await openProject('demo');
  let selectedDisplay;
  await step('单击画布节点选择，双击定位',async()=>{
    selectedDisplay=await select();await select(true);
    assert.ok(originalDisplays.some(item=>item.id===selectedDisplay));
  });
  await step('F2 打开当前名称，取消不保存',async()=>{
    await page.keyboard.press('F2');await rename.waitFor();
    assert.ok((await rename.innerText()).includes('在 '+originalDisplays.length+' 处显示'));
    assert.equal(await input.inputValue(),'叶宁');
    assert.deepEqual(await input.evaluate(el=>[el.selectionStart,el.selectionEnd]),[0,'叶宁'.length]);
    await input.fill('临时名称');await page.keyboard.press('Escape');await rename.waitFor({state:'hidden'});
    assert.equal(await page.locator('.spatial-canvas-host canvas').evaluate(el=>document.activeElement===el),true,'取消后恢复画布焦点');
    checkData(await capture('取消改名'),'叶宁');
  });
  await step('空名称被阻止，焦点回到输入框',async()=>{
    await select();await page.keyboard.press('F2');await rename.waitFor();await input.fill('');await page.keyboard.press('Enter');
    await rename.getByRole('alert').waitFor();assert.equal(await rename.getByRole('alert').innerText(),'请填写节点名称。');
    assert.equal(await input.evaluate(el=>document.activeElement===el),true);
    await page.keyboard.press('Backspace');assert.equal(await removal.count(),0);
    await page.keyboard.press('Escape');await rename.waitFor({state:'hidden'});
  });
  await step('文本框焦点中退格和 F2 不触发画布命令',async()=>{
    const search=page.getByRole('textbox',{name:'搜索知识对象'});
    await search.fill('abc');await page.keyboard.press('Backspace');assert.equal(await search.inputValue(),'ab');
    await page.keyboard.press('Home');await page.keyboard.press('Delete');assert.equal(await search.inputValue(),'b');
    await page.keyboard.press('F2');assert.equal(await rename.count(),0);assert.equal(await removal.count(),0);
    await search.fill('');await select();
  });
  await step('输入法组合期间回车不会提交，结束后回车保存',async()=>{
    await page.keyboard.press('F2');await rename.waitFor();
    await input.evaluate(el=>{el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:229,isComposing:true,bubbles:true,cancelable:true}));});
    assert.equal(await rename.isVisible(),true);
    await input.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
    await input.fill('叶宁新名');await page.keyboard.press('Enter');await rename.waitFor({state:'hidden'});
    await page.locator('.spatial-label-text',{hasText:'叶宁新名'}).first().waitFor();
    assert.equal(await page.locator('.spatial-canvas-host canvas').evaluate(el=>document.activeElement===el),true,'保存后恢复画布焦点');
    checkData(await capture('保存改名'),'叶宁新名');
  });
  await step('撤销与重做名称',async()=>{
    await page.locator('.spatial-canvas-host canvas').focus();await page.keyboard.press('Control+z');
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    checkData(await capture('撤销改名'),'叶宁');
    await page.locator('.spatial-canvas-host canvas').focus();await page.keyboard.press('Control+Shift+z');await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    checkData(await capture('重做改名'),'叶宁新名');
  });
  await step('Delete 显示影响预览并取消',async()=>{
    selectedDisplay=await select();await page.keyboard.press('Delete');await removal.waitFor();
    await button('确认移除显示',removal).waitFor();
    const impact=await removal.innerText();
    assert.match(impact,/仅从图层移除/);assert.match(impact,/项目保留记录和关系/);
    assert.match(impact,/3 条关系分支/);assert.doesNotMatch(impact,/0 (项|组|处)/);
    await button('取消',removal).click();await removal.waitFor({state:'hidden'});
    checkData(await capture('取消移除'),'叶宁新名');
  });
  await step('多选后 Delete 预览所有选中的显示',async()=>{
    selectedDisplay=await select();
    const layer=originalDisplays.find(item=>item.id===selectedDisplay).layerId;
    const other=initial.views[0].authoredDisplay.nodeDisplays.find(item=>item.layerId===layer&&item.entityId!==target.id);
    assert.ok(other);
    const current=await scene(),node=current.nodes.find(item=>JSON.parse(item.render).at(-1)===other.id);
    assert.ok(node);
    await page.keyboard.down('Control');await page.mouse.click(node.x,node.y);await page.keyboard.up('Control');
    await page.getByText('已选择 2 个节点',{exact:true}).first().waitFor();
    await page.keyboard.press('F2');assert.equal(await rename.count(),0);
    await page.keyboard.press('Delete');await removal.waitFor();await button('确认移除显示',removal).waitFor();
    assert.match(await removal.innerText(),/选择了 2 处显示/);
    await button('取消',removal).click();await removal.waitFor({state:'hidden'});
    checkData(await capture('取消多选移除'),'叶宁新名');
  });
  await step('Backspace 确认移除当前显示，保留共享记录和另一处显示',async()=>{
    selectedDisplay=await select();await page.keyboard.press('Backspace');await button('确认移除显示',removal).click();
    await removal.waitFor({state:'hidden'});checkData(await capture('确认移除'),'叶宁新名',selectedDisplay);
  });
  await step('撤销和重做移除显示',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    checkData(await capture('撤销移除'),'叶宁新名');
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    checkData(await capture('重做移除'),'叶宁新名',selectedDisplay);
    assert.deepEqual(await readFile(original),bytes);
  });
}
