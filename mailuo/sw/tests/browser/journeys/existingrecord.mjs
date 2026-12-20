import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {halley,readingMap} from './linked.mjs';

export async function run(context){
  const {page,button,step,dir,openProject}=context;
  const {panel,heading,click}=readingMap(context);
  // Project writes and history replay can outlive the runner's default action timeout.
  const savedState={timeout:60000};
  const count=n=>page.getByRole('main').getByText(n+' 个可见节点',{exact:true}).waitFor(savedState);
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source);
  const input=join(dir,'牛顿编辑输入.mlproj'),output=join(dir,'牛顿编辑后.mlproj');
  await writeFile(input,bytes,{flag:'wx'});
  const {workspace:original,manifest}=await decodeProject(bytes);
  const display=workspace=>workspace.views.find(view=>view.id===manifest.defaultViewId).authoredDisplay;
  const comet='预言彗星再次回归';
  const edited={name:'哈雷预言彗星回归',description:'哈雷比较三次彗星观测，预言彗星将在 1758 年前后回归。',date_hint:'1705'};
  const person={name:halley,description:'天文学家，推动牛顿的《原理》出版，后来研究彗星的回归周期。',date_hint:'1656–1742'};
  const idea={name:'彗星回归的周期性',description:'哈雷比较 1531、1607、1682 年的记录，提出三次观测可能来自同一颗彗星。',date_hint:'1705'};
  const nasa='src:nasa-comet-return-1758',books=['src:comet','src:comet-ed'];
  const reading=page.getByRole('region',{name:'记录内容'});
  const nasaItem=reading.getByRole('listitem').filter({hasText:'NASA：哈雷彗星'});
  const ready=()=>page.getByRole('button',{name:'项目文件',exact:true,disabled:false}).waitFor(savedState);
  async function fill(values){
    for(const [field,value] of Object.entries(values)){
      const input=page.locator('#field-'+field);
      await input.click();await input.fill(value);await input.press('Tab');
      await ready();
      assert.equal(await input.inputValue(),value);
    }
  }
  async function searchSource(label,term){
    const search=page.getByRole('searchbox',{name:'搜索'+label,exact:true});
    await search.click();await search.fill(term);await search.press('Enter');
  }
  async function addSource(term,n){
    await searchSource('添加参考来源',term);
    await button('移除参考来源第 '+n+' 个来源').waitFor();
    await ready();
  }
  async function checkReader(record){
    await heading(record.name).waitFor();
    await reading.getByText(record.description,{exact:true}).waitFor();
    await reading.getByText(record.date_hint,{exact:true}).waitFor();
  }
  const close=()=>button('关闭编辑面板').click();
  const layer=page.getByRole('region',{name:'「科学发现」的节点和关系'});
  async function fromLayer(name){
    if(!await layer.isVisible())await button('展开「科学发现」的内容').click();
    await button(name,layer).click();await heading(name).waitFor();
  }

  await openProject(input);
  await step('点画布上的预言彗星再次回归，查阅记录',async()=>{
    await count(3);await click(comet,3);
  });
  await step('打开编辑记录，核对原有名称、说明及两条来源',async()=>{
    await button('编辑记录',panel).click();
    assert.equal(await page.locator('#field-name').inputValue(),comet);
    assert.equal(await page.locator('#field-description').inputValue(),original.records.find(r=>r.fields.name===comet).fields.description);
    await button('移除参考来源第 2 个来源').waitFor();
  });
  await step('修改名称和说明，补记时间 1705',()=>fill(edited));
  await step('搜索 NASA，把回归观测年表加入记录来源',()=>addSource('NASA',3));
  await step('同一来源也作为说明字段的依据',async()=>{
    const evidence=page.getByRole('region',{name:'说明的依据文献'});
    await button('关联文献',evidence).click();
    await searchSource('为说明选择已有文献','NASA');
    await evidence.getByRole('button',{name:/^解除说明与NASA/}).waitFor(savedState);
    await ready();
  });
  const both='依据字段：说明 · 记录来源';
  await step('关闭编辑面板，核对新名称、时间、说明和来源用途',async()=>{
    await close();await checkReader(edited);
    await nasaItem.getByText(both,{exact:true}).scrollIntoViewIfNeeded(savedState);
  });
  await step('撤销说明的文献关联，保留记录来源',async()=>{
    await button('撤销').click();await ready();
    await nasaItem.getByText('记录来源',{exact:true}).scrollIntoViewIfNeeded(savedState);
    await checkReader(edited);
  });
  await step('重做关联，核对同一来源的两种用途',async()=>{
    await button('重做').click();await ready();
    await nasaItem.getByText(both,{exact:true}).scrollIntoViewIfNeeded(savedState);
  });
  await step('通过搜索查找隐藏图层中的埃德蒙·哈雷',async()=>{
    const search=page.getByLabel('搜索知识对象');
    await search.click();await search.fill(halley);
    const result=page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/^埃德蒙·哈雷/}).first();
    assert.match(await result.innerText(),/临时查看/);
    await result.click();
    await heading(halley).waitFor();await count(4);
  });
  await step('只改人物说明，核对生卒年仍为 1656–1742',async()=>{
    await button('编辑记录',panel).click();
    await fill({description:person.description});
    await close();await checkReader(person);
  });
  await step('切回图层，在科学发现层选择新建对象',async()=>{
    await page.getByRole('tab',{name:'图层',exact:true}).click();
    await button('退出临时显示「人物」').click();await count(3);
    await button('「科学发现」的更多操作').click();
    await page.getByRole('menuitem',{name:'在此层新建对象'}).click();
    await page.getByText('目标图层：科学发现',{exact:true}).waitFor();
  });
  await step('选择科学命题，填写名称、说明、时间和两条参考来源',async()=>{
    const type=page.getByRole('combobox',{name:'记录类型',exact:true});
    const options=await type.locator('option').allTextContents();
    const index=options.indexOf('科学命题');assert.notEqual(index,-1);
    await type.click();await page.keyboard.press('Home');
    for(let i=0;i<index;i++)await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await type.locator('option:checked').innerText(),'科学命题');
    await fill(idea);
    await addSource('俄克拉何马大学',1);await addSource('史密森尼图书馆',2);
  });
  await step('创建科学命题，在原图层新增一个显示',async()=>{
    await button('创建新记录').click();await count(4);
    await close();
    await fromLayer(idea.name);await checkReader(idea);
  });
  await step('撤销新建，原有记录的改动仍在',async()=>{
    await button('撤销').click();await ready();await count(3);
    assert.equal(await button(idea.name,layer).count(),0);
    await fromLayer(edited.name);await checkReader(edited);
  });
  await step('重做新建，核对科学命题和来源',async()=>{
    await button('重做').click();await ready();await count(4);
    await fromLayer(idea.name);await checkReader(idea);
    assert.equal(await reading.getByRole('link').count(),2);
  });
  await step('预览全部 53 个节点，查阅新增的科学命题',async()=>{
    await button('预览').click();await button('返回编辑').waitFor();await count(53);
    await fromLayer(idea.name);await checkReader(idea);
    assert.equal(await button('编辑记录',panel).count(),0);
  });
  await step('预览改名后的发现，核对新添来源',async()=>{
    await fromLayer(edited.name);await checkReader(edited);
    await nasaItem.getByText(both,{exact:true}).scrollIntoViewIfNeeded(savedState);
  });
  await step('返回编辑，核对仍仅显示科学发现层',async()=>{
    await button('返回编辑').click();await count(4);
  });
  const files=page.getByRole('region',{name:'项目文件'});
  const guard=page.getByRole('dialog',{name:'未保存的修改'});
  await step('下载副本，逐项核对两个更改、一条新记录及全部未触及内容',async()=>{
    const pending=page.waitForEvent('download',savedState);
    await button('下载副本').click();await (await pending).saveAs(output);
    const saved=await readFile(output);
    const {workspace:after}=await decodeProject(saved);
    const expected=structuredClone(original);
    const revised=expected.records.find(r=>r.fields.name===comet);
    Object.assign(revised.fields,edited);
    revised.fields.source_ids.push(nasa);
    revised.mailuoFieldSources.fields.find(f=>f.fieldId==='description').sourceIds.push(nasa);
    const changedPerson=expected.records.find(r=>r.fields.name===halley);
    changedPerson.fields.description=person.description;
    // Five independent changes on the discovery, one on the person. Replaying a
    // history entry restores its revision without creating another edit.
    revised.revision=(revised.revision??0)+5;
    changedPerson.revision=(changedPerson.revision??0)+1;
    const added=after.records.find(r=>r.fields.name===idea.name);
    assert.ok(added);
    assert.equal(added.typeId,'history.idea');
    assert.equal(added.revision,1);
    assert.deepEqual(added.fields,{...idea,source_ids:books});
    assert.ok(!expected.records.some(r=>r.id===added.id));
    const displays=display(after).nodeDisplays.filter(n=>n.entityId===added.id);
    assert.equal(displays.length,1);
    assert.equal(displays[0].layerId,'four-layer:discoveries');
    assert.ok(!display(original).nodeDisplays.some(n=>n.id===displays[0].id));
    // The three original discoveries form a connected row. An unrelated
    // fourth record must not look like a waypoint on either existing line.
    const {x,y}=displays[0].position;
    assert.ok(y!==0||x< -300||x>300,'新增节点落在已有连线上');
    after.records=after.records.filter(r=>r.id!==added.id);
    display(after).nodeDisplays=display(after).nodeDisplays.filter(n=>n.entityId!==added.id);
    assert.deepEqual(after,expected);
    const digest=buffer=>createHash('sha256').update(buffer).digest('hex');
    await writeFile(join(dir,'verification.json'),JSON.stringify({original:digest(bytes),saved:digest(saved),
      unchangedRecords:original.records.length-2,unchangedRelations:original.relations.length,unchangedSources:original.sources.length,
      unchangedDisplays:display(original).nodeDisplays.length,edited,person,added,displays},null,2));
  });
  await step('从项目文件打开刚下载的副本',async()=>{
    await button('项目文件').click();
    await files.waitFor();assert.ok(await button('写回原文件',files).isDisabled());
    await files.getByText('仅可下载副本',{exact:true}).waitFor();
    await button('打开项目',files).click();await guard.waitFor();
    const pending=page.waitForEvent('filechooser');
    await button('切换并打开',guard).click();await (await pending).setFiles(output);
    await guard.waitFor({...savedState,state:'hidden'});
    await files.getByText(basename(output),{exact:true}).waitFor(savedState);
    await button('关闭项目文件').click();await count(4);
  });
  await step('重开后从图层查阅科学命题，核对两条来源',async()=>{
    await fromLayer(idea.name);await checkReader(idea);
    assert.equal(await reading.getByRole('link').count(),2);
  });
  await step('重开后查阅改名的发现，确认原件与输入副本未变',async()=>{
    await fromLayer(edited.name);await checkReader(edited);
    await nasaItem.getByText(both,{exact:true}).scrollIntoViewIfNeeded(savedState);
    assert.deepEqual(await readFile(source),bytes);
    assert.deepEqual(await readFile(input),bytes);
  });
}
