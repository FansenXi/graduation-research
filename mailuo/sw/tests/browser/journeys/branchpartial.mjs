// The same two-person selection intersects a three-party delivery and a
// binary relationship to the absent courier. Only the delivery is a choice.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createEmptyProject,decodeProject,encodeProject,replaceProjectWorkspace} from '../../../dist/project-files/src/index.js';
import {config,download,load,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';

const sender='叶宁',recipient='陈冬',courier='林秋';
async function delivery(){
  const project=await decodeProject(await createEmptyProject('书信递送练习'));
  const w=structuredClone(project.workspace),layerId='letters';
  w.schema.recordTypes.push({id:'person',version:1,label:'人物',fields:[{id:'name',label:'姓名',dataType:'string'}]});
  const role=label=>({label,min:1,max:1});
  w.schema.relationTypes.push(
    {id:'delivery',version:1,label:'书信递送',roles:{sender:role('发信人'),recipient:role('收信人'),carrier:role('信使')},fields:[]},
    {id:'contact',version:1,label:'联络',roles:{from:role('联系人'),to:role('对方')},fields:[]});
  const nodeDisplays=[];
  for(const [id,name,x,y] of [['a',sender,0,0],['b',recipient,240,0],['c',courier,120,140]]){
    w.records.push({id,typeId:'person',schemaVersion:1,fields:{name}});
    nodeDisplays.push({id:'node-'+id,entityId:id,layerId,position:{x,y},fixed:true});
  }
  w.relations.push(
    {id:'letter',typeId:'delivery',schemaVersion:1,roles:{sender:['a'],recipient:['b'],carrier:['c']},fields:{}},
    {id:'call',typeId:'contact',schemaVersion:1,roles:{from:['a'],to:['c']},fields:{}});
  const relationDisplays=w.relations.map(({id,roles})=>({id:'line-'+id,relationId:id,layerId,
    branches:Object.entries(roles).map(([role,[participantId]])=>({
      id:id+'-'+role,role,participantId,nodeDisplayId:'node-'+participantId}))}));
  w.views=[{id:'mail',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
    layers:[{id:layerId,name:'通信',visible:true}],nodeDisplays,relationDisplays}}];
  return encodeProject(await replaceProjectWorkspace(project,new TextEncoder().encode(JSON.stringify(w))));
}

export async function run(ctx){
  const {page,dir,button,step,openProject}=ctx;
  const file=join(dir,'三方递送.mlproj'),bytes=await delivery();
  await writeFile(file,bytes,{flag:'wx'});
  const base=await load(file);
  const dialog=page.getByRole('dialog').filter({has:button('确认复制')});
  const selected=page.getByRole('region',{name:'选中节点操作'}).getByText('已选择 2 个节点',{exact:true});
  const fresh=(before,after)=>after.filter(row=>!before.some(old=>old.id===row.id));
  async function selectPair(){
    await button('适配视图').click();await settle(page);
    const geometry=await inspectLayer(page,base,'通信');
    const click=async name=>{
      const n=geometry.nodes.find(node=>node.name===name);
      assert.ok(n?.inside,'画布上找不到'+name);
      await page.mouse.click(n.x,n.y);
    };
    await click(sender);
    await page.keyboard.down('Control');
    try{await click(recipient);}finally{await page.keyboard.up('Control');}
    await selected.waitFor();
  }
  async function save(name){
    const w=await download(ctx,name);
    await button('关闭项目文件').click();
    return w;
  }
  async function copy(mode){
    await button('复制'+mode).click();
    await dialog.waitFor();
    const text=await dialog.innerText();
    assert.ok(text.includes(courier),'应列出未选参与者林秋');
    assert.match(text,/信使/);
    assert.equal(await dialog.getByText('保留选中部分',{exact:true}).count(),1);
    assert.equal(await dialog.getByText('跳过此关系',{exact:true}).count(),1);
  }
  async function paste(mode,decision){
    await dialog.getByText(decision,{exact:true}).click();
    await button('确认复制',dialog).click();
    await dialog.waitFor({state:'hidden'});
    if(decision==='跳过此关系'){
      // Cancel a different copy mode. The earlier duplicate must still paste.
      await copy('引用');
      await button('取消复制',dialog).click();
      await selected.waitFor();
    }
    await button('粘贴'+mode).click();
    await settle(page);
    const w=await save(mode+'-'+decision);
    for(const key of ['records','relations'])for(const before of base[key])
      assert.deepEqual(w[key].find(row=>row.id===before.id),before);
    const added=fresh(config(base).nodeDisplays,config(w).nodeDisplays);
    assert.equal(added.length,2);
    const entities=added.map(n=>w.records.find(r=>r.id===n.entityId));
    assert.deepEqual(entities.map(r=>r.fields.name).sort(),[sender,recipient].sort());
    assert.equal(w.records.length,mode==='副本'?5:3);
    for(const node of added)assert.equal(['a','b'].includes(node.entityId),mode==='引用');
    const lines=fresh(config(base).relationDisplays,config(w).relationDisplays);
    assert.equal(lines.length,decision==='跳过此关系'?0:1);
    if(lines.length){
      const [line]=lines;
      assert.deepEqual(line.branches.map(b=>b.role).sort(),['recipient','sender']);
      assert.deepEqual(line.branches.map(b=>b.nodeDisplayId).sort(),added.map(n=>n.id).sort());
      assert.equal(line.relationId==='letter',mode==='引用');
    }
    return w;
  }
  async function undo(){
    await button('撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    await settle(page);
  }

  await openProject(file);
  await step('按住 Ctrl 选择发信人和收信人，复制副本时仅询问三方递送',async()=>{
    await selectPair();await copy('副本');
  });
  await step('取消复制后保留两人选区，下载核对原图未变',async()=>{
    await button('取消复制',dialog).click();await dialog.waitFor({state:'hidden'});
    await selected.waitFor();
    assert.deepEqual(await save('取消后'),base);
  });
  await step('跳过递送关系，取消另一次引用复制，再粘贴上次的独立副本',async()=>{
    await copy('副本');
    const skipped=await paste('副本','跳过此关系');
    assert.deepEqual(skipped.relations,base.relations);
  });
  await step('撤销跳过关系的粘贴，重新选择两人',async()=>{
    await undo();assert.deepEqual(await save('撤销跳过'),base);
    await selectPair();await copy('副本');
  });
  let kept;
  await step('保留选中部分，检查独立关系的角色和缺失信使的待补状态',async()=>{
    kept=await paste('副本','保留选中部分');
    const added=fresh(base.records,kept.records);
    const id=name=>added.find(r=>r.fields.name===name).id;
    const relations=fresh(base.relations,kept.relations);
    assert.equal(relations.length,1);
    const [letter]=relations;
    assert.equal(letter.typeId,'delivery');
    assert.deepEqual(letter.roles,{sender:[id(sender)],recipient:[id(recipient)],carrier:[]});
    assert.equal(letter.mailuoRelationCompletion.status,'incomplete');
    assert.deepEqual(letter.mailuoRelationCompletion.missing,[{role:'carrier',minimum:1,actual:0}]);
  });
  await step('撤销再重做，连同待补角色一起恢复',async()=>{
    await undo();assert.deepEqual(await save('撤销保留'),base);
    await button('重做').click();
    await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.deepEqual(await save('重做保留'),kept);
  });
  await step('回到原图，同组选区改用复制引用',async()=>{
    await undo();await selectPair();await copy('引用');
  });
  await step('引用只显示所选两人的分支，原关系仍完整，原文件未改写',async()=>{
    const reference=await paste('引用','保留选中部分');
    assert.deepEqual(reference.records,base.records);
    assert.deepEqual(reference.relations,base.relations);
    assert.deepEqual(await readFile(file),Buffer.from(bytes));
  });
  await step('撤销引用粘贴，改为复制两人及部分递送关系，回到首页',async()=>{
    await undo();await selectPair();await copy('副本');
    await dialog.getByText('保留选中部分',{exact:true}).click();
    await button('确认复制',dialog).click();await button('粘贴副本').waitFor();
    await button('返回工作区首页').click();
    const unsaved=page.getByRole('dialog',{name:'未保存的修改'});
    await unsaved.or(button('新建项目')).first().waitFor();
    if(await unsaved.isVisible())await button('返回首页',unsaved).click();
    await button('新建项目').waitFor();
  });
  await step('空项目按 Ctrl+V，核对缺失角色、选中参与者以及外部关系',async()=>{
    await button('新建项目').click();await button('粘贴跨项目副本').waitFor();
    await page.keyboard.press('Control+v');await button('适配视图').waitFor();
    await settle(page);
    const w=await save('跨项目待补关系');
    assert.deepEqual(w.records.map(r=>r.fields.name).sort(),[sender,recipient].sort());
    const id=name=>w.records.find(r=>r.fields.name===name).id;
    assert.equal(w.relations.length,1);
    const [letter]=w.relations;
    assert.equal(letter.typeId,'delivery');
    assert.deepEqual(letter.roles,{sender:[id(sender)],recipient:[id(recipient)],carrier:[]});
    assert.equal(letter.mailuoRelationCompletion.status,'incomplete');
    assert.deepEqual(letter.mailuoRelationCompletion.missing,[{role:'carrier',minimum:1,actual:0}]);
    assert.deepEqual(config(w).relationDisplays[0].branches.map(b=>b.role).sort(),['recipient','sender']);
    assert.deepEqual(await readFile(file),Buffer.from(bytes));
  });
}
