// AUTHOR_INPUT may name an existing .mlproj; otherwise use a generated tree.
// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs manualbranch evidence/manualbranch 1440
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {convertWorkspaceToCurrentProject} from '../../../dist/project-files/src/index.js';
import {config,download,load,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';

function generated(){
 const records=['测试根主题','测试交通','测试住宿'].map((name,i)=>({id:'r:'+i,typeId:'test.type',schemaVersion:1,fields:{name},revision:1}));
 const nodes=[[0,0,null],[-150,0,'n:0'],[150,0,'n:0']].map(([x,y,parent],i)=>({id:'n:'+i,entityId:'r:'+i,layerId:'l',position:{x,y},fixed:true,...(parent?{mailuoParentDisplayId:parent}:{})}));
 return {format:'mailuo-workspace',formatVersion:'0.5.3',id:'manual-branch-generated',exchange:{format:'mailuo-exchange',version:1},
  schema:{recordTypes:[{id:'test.type',version:1,label:'测试',fields:[{id:'name',label:'名称',dataType:'string'}]}],relationTypes:[]},records,relations:[],sources:[],
  views:[{id:'default',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,layers:[{id:'l',name:'图层',visible:true,mailuoLayoutMode:'manual'}],nodeDisplays:nodes,relationDisplays:[]}}]};
}
const byName=(w,name)=>{const record=w.records.find(r=>r.fields.name===name);assert.ok(record,name);const node=config(w).nodeDisplays.find(n=>n.entityId===record.id);assert.ok(node,name);return node;};
export async function run(ctx){
 const {page,step,button,openProject,dir}=ctx;
 let input=process.env.AUTHOR_INPUT,target='交通';
 if(!input){input=join(dir,'generated.mlproj');target='测试交通';await writeFile(input,await convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(generated())),{name:'生成树',sourceName:'generated.json'}));}
 const original=await load(input),anchor=byName(original,target),parent=config(original).nodeDisplays.find(n=>n.id===anchor.mailuoParentDisplayId);
 assert.ok(parent&&anchor.position.x<parent.position.x,'测试目标需要位于父主题左侧');
 async function save(name){const w=await download(ctx,name);await button('关闭项目文件').click();return w;}
 async function select(w,n){await button('适配视图').click();await settle(page);
  const geometry=await inspectLayer(page,w,config(w).layers.find(l=>l.id===n.layerId).name);
  const point=geometry.nodes.find(x=>x.renderId===JSON.stringify(['node-display',w.views[0].id,n.id]));assert.ok(point?.inside);
  await page.mouse.click(point.x,point.y);await page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name:target,exact:true}).waitFor();}
 await openProject(input);
 await step('选择左侧主题并新建子主题',async()=>{
  await select(original,anchor);await page.keyboard.press('Tab');const title=page.getByLabel('主题名称',{exact:true});
  await title.fill('手动方向子项');await title.press('Enter');await title.waitFor({state:'hidden'});
  const panel=page.getByRole('region',{name:'选中节点操作'});
  await panel.getByRole('heading',{name:'手动方向子项',exact:true}).waitFor();
  await button('添加同级主题',panel).click();
  const dialog=page.getByRole('dialog',{name:'添加同级主题'});
  await dialog.getByLabel('主题名称',{exact:true}).fill('手动方向同级');await button('添加',dialog).click();
  await panel.getByRole('heading',{name:'手动方向同级',exact:true}).waitFor();
 });
 let created;
 await step('核对新子项位置和原有坐标',async()=>{
  created=await save('新子项');const child=byName(created,'手动方向子项');
  const sibling=byName(created,'手动方向同级');
  assert.equal(child.mailuoParentDisplayId,anchor.id);assert.ok(child.position.x<anchor.position.x);
  assert.equal(sibling.mailuoParentDisplayId,anchor.id);assert.equal(sibling.position.x,child.position.x);assert.notEqual(sibling.position.y,child.position.y);
  for(const before of config(original).nodeDisplays)assert.deepEqual(config(created).nodeDisplays.find(n=>n.id===before.id),before);
 });
 await step('撤销并重做子项',async()=>{
  await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
  let undone=await save('撤销同级');assert.equal(undone.records.some(r=>r.fields.name==='手动方向同级'),false);
  await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
  undone=await save('撤销');assert.equal(undone.records.some(r=>r.fields.name==='手动方向子项'),false);
  await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
  await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
  const redone=await save('重做');assert.deepEqual(byName(redone,'手动方向子项'),byName(created,'手动方向子项'));assert.deepEqual(byName(redone,'手动方向同级'),byName(created,'手动方向同级'));
 });
 await step('从首页重开副本并核对坐标',async()=>{
  await page.goto(new URL('/',page.url()).href);await button('新建项目').waitFor();
  // Opening via the visible home-page control is intentional.
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button('打开项目').click()]);
  await chooser.setFiles(join(dir,'重做.mlproj'));await button('下载副本').waitFor({timeout:30000});
  const reopened=await save('重开');assert.deepEqual(byName(reopened,'手动方向子项'),byName(created,'手动方向子项'));assert.deepEqual(byName(reopened,'手动方向同级'),byName(created,'手动方向同级'));
 });
}
