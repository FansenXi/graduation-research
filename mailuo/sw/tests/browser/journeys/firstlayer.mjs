import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {createEmptyProject,decodeProject,encodeProject,replaceProjectWorkspace} from '../../../dist/project-files/src/index.js';
import {config,download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,step,dir,openProject}=ctx;
  const first='第一幕　截船',record='钟越',editor=page.getByRole('complementary',{name:'图层编辑器'});
  const name=editor.getByLabel('新图层名称',{exact:true});
  const layer=button('选择「'+first+'」');
  let blank,created,authored;
  async function home(){
    await button('返回工作区首页').click();
    const warning=button('返回首页');await warning.or(button('新建项目')).first().waitFor();
    if(await warning.isVisible())await warning.click();await button('新建项目').waitFor();
  }
  await step('从首页新建项目，直接创建第一层',async()=>{
    await button('新建项目').click();await button('新建图层').waitFor();
    blank=await download(ctx,'空白稿');assert.equal(blank.records.length,0);
    assert.equal(await button('编辑图层').count(),0);
    await button('新建图层').click();await name.waitFor();
    assert.equal(await editor.getByLabel('正在编辑的图层').count(),0);
    assert.equal(await editor.getByLabel('图层名称',{exact:true}).count(),0);
    assert.equal(await editor.getByText('图层0').count(),0);
    assert.equal(await page.getByText('修改待确认',{exact:true}).count(),0);
  });
  await step('取消未提交的层名，再打开仍是空稿',async()=>{
    await name.fill('草稿');assert.ok(await button('新建节点').isDisabled());
    await button('取消',editor).click();
    await editor.waitFor({state:'hidden'});assert.deepEqual(await download(ctx,'取消后'),blank);
    await button('新建图层').click();await name.waitFor();assert.equal(await name.inputValue(),'');
    assert.ok(await name.evaluate(n=>n===document.activeElement));await name.fill(first);
  });
  await step('回车命名，只有这一个图层，尚未创建节点',async()=>{
    await name.press('Enter');await layer.waitFor();
    await editor.getByRole('status').filter({hasText:'0 个节点'}).waitFor();
    await button('关闭编辑面板').click();await editor.waitFor({state:'hidden'});
    created=await download(ctx,'第一幕');
    assert.deepEqual(config(created).layers.map(l=>l.name),[first]);
    assert.equal(config(created).nodeDisplays.length,0);
  });
  await step('撤销恢复无图层的空稿，重做恢复原名和同一图层',async()=>{
    await button('撤销').click();await layer.waitFor({state:'hidden'});
    assert.deepEqual(await download(ctx,'撤销建层'),blank);
    await button('重做').click();await layer.waitFor();
    assert.deepEqual(await download(ctx,'重做建层'),created);
  });
  await step('从空画布建第一个人物，核对图层与人物的归属',async()=>{
    await button('编辑图层').click();await editor.getByLabel('图层名称',{exact:true}).waitFor();
    await button('新建节点').click();await editor.waitFor({state:'hidden'});
    await page.getByLabel('名称',{exact:true}).fill(record);
    await button('创建节点').click();await page.getByRole('main').getByText(record,{exact:true}).first().waitFor();
    authored=await download(ctx,'第一幕终稿');
    const c=config(authored);
    assert.deepEqual(c.layers,config(created).layers);assert.equal(c.nodeDisplays.length,1);
    assert.equal(c.nodeDisplays[0].layerId,c.layers[0].id);assert.equal(c.nodeDisplays[0].entityId,authored.records[0].id);
    await home();
  });
  await openProject(join(dir,'第一幕终稿.mlproj'));
  await step('从下载的文件重开，核对幕名和首位人物',async()=>{
    await layer.waitFor();await page.getByRole('main').getByText(record,{exact:true}).first().waitFor();
    assert.deepEqual(await download(ctx,'重开后'),authored);
    await home();
  });

  // A view can be rendered from records with no authored displays.
  const source=await decodeProject(await createEmptyProject('尚未分层的画布'));
  const w=structuredClone(source.workspace),file=join(dir,'未分层稿件.mlproj');
  w.schema.recordTypes.push({id:'person',version:1,label:'人物',fields:[{id:'name',label:'名称',dataType:'string'}]});
  w.records=['话剧导演','舞台设计'].map((name,i)=>({id:'crew:'+i,typeId:'person',schemaVersion:1,fields:{name},revision:1}));
  w.views=[{id:'production',positions:{'crew:0':{x:-72,y:25},'crew:1':{x:136,y:-24}}}];
  await writeFile(file,await encodeProject(await replaceProjectWorkspace(source,Buffer.from(JSON.stringify(w)))));
  await openProject(file);
  await step('打开已有两位人物的未分层稿件，命名时保留画布内容',async()=>{
    await button('编辑图层').click();await name.waitFor();
    await button('将画布保存为图层',editor).waitFor();
    assert.equal(await editor.getByLabel('正在编辑的图层').count(),0);
    assert.equal(await page.getByText('修改待确认',{exact:true}).count(),0);
    await name.fill('制作团队');
  });
  await step('保存图层，核对两个位置、记录和撤销范围',async()=>{
    await button('将画布保存为图层',editor).click();
    const team=button('选择「制作团队」');await team.waitFor();
    await button('关闭编辑面板').click();
    const saved=await download(ctx,'原图转为图层'),c=config(saved);
    assert.deepEqual(c.layers.map(l=>l.name),['制作团队']);
    assert.deepEqual(saved.records,w.records);
    assert.equal(c.nodeDisplays.length,2);
    for(const node of c.nodeDisplays){
      assert.equal(node.layerId,c.layers[0].id);
      assert.deepEqual(node.position,w.views[0].positions[node.entityId]);
    }
    await button('撤销').click();await team.waitFor({state:'hidden'});
    assert.deepEqual(await download(ctx,'取消分层'),w);
  });
}
