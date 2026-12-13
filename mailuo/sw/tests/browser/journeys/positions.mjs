import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,load} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,dir,openProject,step}=ctx;
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const bytes=await readFile(source),input=join(dir,'双层位置测试.mlproj');
  await writeFile(input,bytes,{flag:'wx'});
  const original=await load(input);
  const layerId='layer:letters',nodeId='node:a:letters';
  const byId=w=>config(w).nodeDisplays.find(n=>n.id===nodeId);
  const inLayer=w=>config(w).nodeDisplays.filter(n=>n.layerId===layerId);
  const other=w=>config(w).nodeDisplays.filter(n=>n.layerId!==layerId);
  const layer=w=>config(w).layers.find(l=>l.id===layerId);
  const states={};
  async function check(key){
    const saved=await download(ctx,key);
    await button('关闭项目文件').click();
    for(const field of ['records','relations','sources'])assert.deepEqual(saved[field],original[field]);
    assert.deepEqual(other(saved),other(original));
    assert.deepEqual(saved.views[0].positions,original.views[0].positions);
    assert.deepEqual(config(saved).relationDisplays,config(original).relationDisplays);
    states[key]={layer:layer(saved),displays:inLayer(saved)};
    await writeFile(join(dir,'positions.json'),JSON.stringify(states,null,2));
    return saved;
  }
  const x=page.getByRole('spinbutton',{name:'横坐标',exact:true});
  const y=page.getByRole('spinbutton',{name:'纵坐标',exact:true});
  const ready=()=>page.getByRole('button',{name:'项目文件',exact:true,disabled:false}).waitFor({timeout:30000});
  async function inputValue(field,value){
    await field.click();await field.fill(String(value));await field.press('Tab');
    const manual=button('移动并转为手动排布');
    await manual.or(page.getByRole('button',{name:'项目文件',exact:true,disabled:false})).first().waitFor();
    assert.equal(await manual.isVisible(),false,'通信层已有作者坐标，无需再次转为手动排布');
    await ready();
    assert.equal(Number(await field.inputValue()),value);
  }
  const contents=page.getByRole('region',{name:'「通信」的节点和关系'});
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const auto=editor.getByRole('checkbox',{name:'自动排布',exact:true});
  const confirm=page.getByRole('dialog',{name:'启用自动排布'});
  const close=()=>button('关闭编辑面板').click();
  const place=button('在画布点选新位置');
  const layoutReady=checked=>page.getByRole('checkbox',{name:'自动排布',exact:true,checked,disabled:false}).waitFor({timeout:30000});
  async function openLayout(){
    await button('「通信」的更多操作').click();
    await page.getByRole('menuitem',{name:'编辑名称和定义'}).click();
    await editor.waitFor();
    assert.equal(await editor.getByRole('textbox',{name:'图层名称',exact:true}).inputValue(),'通信');
  }
  await openProject(input);
  await step('展开通信图层，选择叶宁的通信显示',async()=>{
    await button('展开「通信」的内容').click();
    await button('叶宁',contents).click();
    await button('移动此节点显示').waitFor();
  });
  await step('打开移动面板，核对通信坐标 10、20',async()=>{
    await button('移动此节点显示').click();await place.waitFor();
    assert.equal(Number(await x.inputValue()),10);assert.equal(Number(await y.inputValue()),20);
  });
  await step('逐项输入负数与小数，下载核对另一层的同名显示未变',async()=>{
    await inputValue(x,-34.5);await inputValue(y,74);
    const saved=await check('数值位置');
    assert.deepEqual(byId(saved).position,{x:-34.5,y:74});
    assert.deepEqual(inLayer(saved)[1],inLayer(original)[1]);
  });
  await step('在移动面板撤销纵坐标，保留横坐标',async()=>{
    await button('撤销上一步').click();
    await page.waitForFunction(field=>Number(field.value)===20,await y.elementHandle());
    assert.deepEqual(byId(await check('撤销纵坐标')).position,{x:-34.5,y:20});
  });
  await step('重做纵坐标修改',async()=>{
    await button('重做上一步').click();
    await page.waitForFunction(field=>Number(field.value)===74,await y.elementHandle());
    assert.deepEqual(byId(await check('重做纵坐标')).position,{x:-34.5,y:74});
  });
  await step('开启画布放置，按 Esc 取消，坐标保持不变',async()=>{
    await place.click();await button('取消画布放置').waitFor();
    await page.keyboard.press('Escape');await place.waitFor();
    assert.equal(Number(await x.inputValue()),-34.5);assert.equal(Number(await y.inputValue()),74);
  });
  await step('再次放置，在画布空白处点选新位置',async()=>{
    await place.click();await button('取消画布放置').waitFor();
    const rect=await page.getByRole('main').boundingBox();
    await page.mouse.click(rect.x+rect.width*.62,rect.y+rect.height*.33);
    await place.waitFor();
    await page.waitForFunction(field=>field.value!==''&&Number(field.value)!==-34.5,await x.elementHandle());
    await ready();
    const saved=await check('画布放置');
    const point=byId(saved).position;
    assert.notDeepEqual(point,{x:-34.5,y:74});
    assert.deepEqual(point,{x:Number(await x.inputValue()),y:Number(await y.inputValue())});
    assert.deepEqual(inLayer(saved)[1],inLayer(original)[1]);
  });
  await step('从通信图层菜单打开定义，申请启用自动排布',async()=>{
    await close();await openLayout();await layoutReady(false);
    await auto.click();await confirm.waitFor();
  });
  await step('取消切换，确认手动坐标保留',async()=>{
    await button('取消',confirm).click();await layoutReady(false);await close();
    assert.deepEqual(inLayer(await check('取消排布')),states['画布放置'].displays);
  });
  await step('确认启用自动排布，检查仅通信层释放坐标',async()=>{
    await openLayout();await auto.click();await button('启用自动排布',confirm).click();
    await layoutReady(true);await close();
    const saved=await check('自动排布');
    assert.equal(layer(saved).mailuoLayoutMode,'auto');
    assert.ok(inLayer(saved).every(n=>!Object.hasOwn(n,'position')&&!Object.hasOwn(n,'fixed')));
  });
  await step('关闭自动排布，保存画布上的两个位置',async()=>{
    await openLayout();await layoutReady(true);await auto.click();await layoutReady(false);await close();
    const saved=await check('固定当前排布');
    assert.equal(layer(saved).mailuoLayoutMode,'manual');
    assert.ok(inLayer(saved).every(n=>n.fixed&&Number.isFinite(n.position.x)&&Number.isFinite(n.position.y)));
    assert.notDeepEqual(inLayer(saved)[0].position,inLayer(saved)[1].position);
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(input),bytes);
  });
}
