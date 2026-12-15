// node tests/browser/journeys/run.mjs layercycle /tmp/layers 1440
import assert from 'node:assert/strict';
import {constants,copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run({page,button,dir,openProject,step}){
  const legacy=process.env.MAILUO_LEGACY_LAYER_EDIT==='1';
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const copy=join(dir,'通信与人物.mlproj');
  await copyFile(source,copy,constants.COPYFILE_EXCL);
  const initial=await readFile(copy);
  const {workspace:original}=await decodeProject(initial);
  const person='林舟',branch='来往书信',renamed='书信索引';
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const menuItem=name=>page.getByRole('menuitem',{name,exact:true});
  const contents=name=>page.getByRole('region',{name:'「'+name+'」的节点和关系'});
  const layer=name=>button('选择「'+name+'」');
  const more=name=>button('「'+name+'」的更多操作');
  const order=async(...names)=>assert.deepEqual(
    await page.getByRole('button',{name:/^选择「/}).evaluateAll(items=>items.map(item=>item.getAttribute('aria-label'))),
    names.map(name=>'选择「'+name+'」'));
  const confirm=page.getByRole('region',{name:'删除图层影响'});
  const name=editor.getByRole('textbox',{name:'图层名称',exact:true});
  const download=async title=>{
    const path=join(dir,title+'.mlproj');
    const pending=page.waitForEvent('download');
    await button('下载副本').click();
    await (await pending).saveAs(path);
    await button('关闭项目文件').click();
    const {workspace}=await decodeProject(await readFile(path));
    assert.deepEqual(workspace.relations,original.relations);
    assert.deepEqual(workspace.sources,original.sources);
    assert.deepEqual(workspace.records.filter(r=>r.fields.name!==person),original.records);
    assert.equal(workspace.records.filter(r=>r.fields.name===person).length,1);
    return workspace;
  };

  const measure=edgeResponse({page,dir});
  const edits=[];
  // Withhold only the original capability. Later replies advertise it,
  // but an established session must stay on the negotiated protocol.
  if(legacy)await page.route('**/api/sessions',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const response=await route.fetch(),snapshot=await response.json();
    delete snapshot.capabilities?.directLayerEdit;
    await route.fulfill({response,json:snapshot});
  });
  page.on('request',request=>{
    const op=new URL(request.url()).pathname.split('/').at(-1);
    if(!['preview-layer-action','commit-layer-action'].includes(op))return;
    const {intent,direct}=request.postDataJSON();
    edits.push([op,intent.action.type,direct===true]);
  });
  const commit={kind:'request',operations:['commit-layer-action']};
  await openProject(copy);
  await step('展开通信图层，核对两个人物和一条关系',async()=>{
    await button('展开「通信」的内容').click();
    const list=contents('通信');
    await list.getByText('节点 · 2').waitFor();
    await list.getByText('关系 · 1').waitFor();
    for(const label of ['叶宁','陈冬'])await list.getByRole('button',{name:new RegExp(label)}).first().waitFor();
    await order('通信','人物');
  });
  await step('从通信图层打开新建对象表单，选择人物',async()=>{
    await more('通信').click();
    await menuItem('在此层新建对象').click();
    await page.getByText('目标图层：通信',{exact:true}).waitFor();
    await page.getByRole('combobox',{name:'记录类型',exact:true}).selectOption({label:'人物'});
    await page.getByRole('textbox',{name:'name *',exact:true}).fill(person);
  });
  await step('创建林舟，通信层增至三个节点',async()=>{
    await button('创建新记录').click();
    await contents('通信').getByText('节点 · 3').waitFor();
    await contents('通信').getByText(person,{exact:true}).waitFor();
    await button('关闭编辑面板').click();
  });
  await step('新建来往书信图层',async()=>{
    await button('新建图层').click();
    await editor.getByRole('textbox',{name:'新图层名称',exact:true}).fill(branch);
    const add=button('添加图层',editor);
    await measure(add,{name:'新建图层',event:'click',complete:{all:[commit,{kind:'order',names:['通信','人物',branch]}]}},()=>add.click());
    await layer(branch).waitFor();
    assert.equal(await name.inputValue(),branch);
    await order('通信','人物',branch);
  });
  await step('改名为书信索引，核对目录中的新名称',async()=>{
    await measure(name,{name:'修改图层名称',event:'input',feedback:{kind:'triggerValue',value:renamed},feedbackName:'layer-name',
      complete:{all:[commit,{kind:'order',names:['通信','人物',renamed]}]}},async()=>{
      await name.fill(renamed);await name.press('Tab');
    });
    await layer(renamed).waitFor();
    await order('通信','人物',renamed);
    await button('展开「'+renamed+'」的内容').click();
    await contents(renamed).getByText('没有节点').waitFor();
  });
  for(const [index,label] of ['叶宁',person].entries()){
    await step('引用已有对象'+label+'，在书信索引中添加显示',async()=>{
      await editor.getByRole('combobox',{name:'引用已有对象'}).selectOption({label});
      const insert=button('添加节点显示',editor);
      const list={kind:'text',selector:'[aria-label="「'+renamed+'」的节点和关系"]',text:'节点 · '+(index+1)};
      await measure(insert,{name:'引用已有对象 '+(index+1),event:'click',
        complete:{all:[commit,list,{kind:'scene',count:6+index,newFrame:true,newProjection:true}]}},()=>insert.click());
      await contents(renamed).getByText('节点 · '+(index+1)).waitFor();
      await contents(renamed).getByRole('button',{name:new RegExp(label)}).waitFor();
    });
  }
  const types=['add-layer','rename-layer','add-node','add-node'];
  assert.deepEqual(edits,types.flatMap(type=>legacy?
    [['preview-layer-action',type,false],['commit-layer-action',type,false]]:[['commit-layer-action',type,true]]));
  await step('从图层菜单将书信索引上移到第二层',async()=>{
    await button('关闭编辑面板').click();
    await more(renamed).click();
    await menuItem('上移').click();
    await page.getByText('已调整「书信索引」的顺序，可撤销。',{exact:true}).waitFor();
    await order('通信',renamed,'人物');
  });
  await step('隐藏书信索引，通信与人物仍然显示',async()=>{
    await button('隐藏「'+renamed+'」').click();
    await button('显示「'+renamed+'」').waitFor();
    await button('适配视图').click();
    await page.getByText('5 个可见节点',{exact:true}).waitFor();
    for(const layerName of ['通信','人物'])await button('隐藏「'+layerName+'」').waitFor();
  });
  await step('重新显示书信索引，检查原有的两个节点',async()=>{
    await button('显示「'+renamed+'」').click();
    await button('隐藏「'+renamed+'」').waitFor();
    await contents(renamed).getByText('节点 · 2').waitFor();
    await button('适配视图').click();
    await page.getByText('7 个可见节点',{exact:true}).waitFor();
  });
  let saved;
  await step('下载删除前的三层副本，核对共享记录标识',async()=>{
    saved=await download('删除前');
    const {layers,nodeDisplays}=saved.views[0].authoredDisplay;
    assert.deepEqual(layers.map(l=>l.name),['通信',renamed,'人物']);
    assert.ok(layers.every(l=>l.visible));
    const idsFor=title=>nodeDisplays.filter(n=>n.layerId===layers.find(l=>l.name===title).id).map(n=>n.entityId);
    const id=label=>saved.records.find(r=>r.fields.name===label).id;
    assert.deepEqual(idsFor(renamed).sort(),[id('叶宁'),id(person)].sort());
    assert.ok(idsFor('通信').includes(id(person)));
  });
  async function exerciseRemoval(title,relations){
    const remaining=['通信',renamed,'人物'].filter(n=>n!==title);
    let deleted;
    await step('预览移除「'+title+'」，核对节点和关系的显示数量',async()=>{
      await more(title).click();
      await menuItem('编辑名称和定义').click();
      assert.equal(await name.inputValue(),title);
      await button('删除图层',editor).click();
      await confirm.getByText('少 2 个节点显示、'+relations+' 个关系显示').waitFor();
      assert.match(await confirm.innerText(),/共享记录、关系和来源仍保留/);
    });
    await step('先保留「'+title+'」，下载并确认项目数据未变',async()=>{
      await button('保留图层',confirm).click();
      await confirm.waitFor({state:'hidden'});
      await order('通信',renamed,'人物');
      assert.deepEqual(await download(title+'-取消'),saved);
    });
    await step('再次查看影响并确认移除「'+title+'」',async()=>{
      await button('删除图层',editor).click();
      await confirm.getByRole('status').waitFor({state:'hidden'});
      assert.deepEqual(await confirm.getByRole('alert').allInnerTexts(),[]);
      await button('确认移除图层',confirm).click();
      await layer(title).waitFor({state:'hidden'});
      await button('关闭编辑面板').click();
      await order(...remaining);
    });
    await step('下载移除「'+title+'」后的副本，核对剩余显示和共享关系',async()=>{
      deleted=await download(title+'-删除后');
      const before=saved.views[0].authoredDisplay,after=deleted.views[0].authoredDisplay;
      const removed=before.layers.find(l=>l.name===title).id;
      assert.deepEqual(after.layers,before.layers.filter(l=>l.id!==removed));
      for(const key of ['nodeDisplays','relationDisplays']){
        assert.deepEqual(after[key],before[key].filter(d=>d.layerId!==removed));
      }
      assert.deepEqual(deleted.records,saved.records);
    });
    await step('撤销移除「'+title+'」，核对恢复的图层顺序与原始显示',async()=>{
      await button('撤销').click();
      await layer(title).waitFor();
      await order('通信',renamed,'人物');
      assert.deepEqual(await download(title+'-撤销'),saved);
    });
    await step('重做移除「'+title+'」，核对与第一次删除的结果相同',async()=>{
      await button('重做').click();
      await layer(title).waitFor({state:'hidden'});
      await order(...remaining);
      assert.deepEqual(await download(title+'-重做'),deleted);
    });
  }

  await exerciseRemoval(renamed,0);
  await step('还原书信索引，再测试含关系显示的原图层',async()=>{
    await button('撤销').click();
    await layer(renamed).waitFor();
    await order('通信',renamed,'人物');
  });
  await exerciseRemoval('人物',1);
  assert.deepEqual(await readFile(source),initial);
  assert.deepEqual(await readFile(copy),initial);
}
