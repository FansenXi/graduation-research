// From a blank project to three editable generations, then a complete
// duplicate and a shared reference. Only use exported IDs to distinguish
// appearances with identical titles when clicking on the rendered canvas.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,dir,step,button,openProject}=ctx;
  const {panel,center,heading,count}=readingMap(ctx);
  const root='周六环湖骑行',prep='出发前准备',tire='检查胎压',meet='南门集合';
  const nodes=w=>config(w).nodeDisplays;
  const record=(w,id)=>w.records.find(r=>r.id===id);
  const title=(w,n)=>record(w,n.entityId).fields.name;
  async function save(name){
    const w=await download(ctx,name);
    await button('关闭项目文件').click();
    return w;
  }
  async function select(w,display){
    await button('适配视图').click();
    await settle(page);
    const geometry=await inspectLayer(page,w,config(w).layers[0].name);
    const node=geometry.nodes.find(n=>n.renderId===JSON.stringify(["node-display",w.views[0].id,display.id]));
    assert.ok(node?.inside,'找不到「'+title(w,display)+'」的图上位置');
    await page.mouse.click(node.x,node.y);
    await heading(title(w,display)).waitFor();
  }
  async function paste(mode,expectedCount){
    await button('复制'+mode).click();
    await button('粘贴'+mode).click();
    await settle(page);
    await button('适配视图').click();
    await count(expectedCount);await settle(page);
  }
  async function create(key,name){
    const zoom=await page.evaluate(()=>window.__spatialDebug.snapshot().camera.extraZoom);
    await page.keyboard.press(key);
    const input=page.getByLabel('主题名称',{exact:true});
    await input.fill(name);
    await input.press('Enter');
    await input.waitFor({state:'hidden'});
    await heading(name).waitFor();
    await settle(page);
    const marker=page.getByRole('main').locator('.spatial-label').filter({hasText:name}).first();
    await marker.waitFor({state:'visible'});
    await page.waitForFunction(label=>{
      const el=[...document.querySelectorAll('.spatial-label')].find(e=>e.querySelector('.spatial-label-text')?.textContent===label);
      if(!el)return false;
      const box=el.getBoundingClientRect(),viewport=el.parentElement.getBoundingClientRect();
      return box.width>0&&box.left>=viewport.left&&box.right<=viewport.right&&box.top>=viewport.top&&box.bottom<=viewport.bottom;
    },name);
    assert.equal(await page.evaluate(()=>window.__spatialDebug.snapshot().camera.extraZoom),zoom);
    await settle(page);
  }
  async function rename(text){
    await button('编辑记录',panel).click();
    const input=page.locator('#field-name');
    await input.fill(text);
    await input.press('Tab');
    await button('关闭编辑面板').click();
    await heading(text).waitFor();
    await settle(page);
  }
  async function history(name){
    await button(name).click();
    await page.getByRole('status').filter({hasText:'已'+name}).waitFor();
    await settle(page);
  }

  await step('新建骑行计划，在画布点主主题',async()=>{
    await button('新建项目').click();
    await button('新建节点').click();
    const field=page.getByLabel('名称',{exact:true});
    await field.fill(root);await field.press('Enter');
    await count(1);
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await settle(page);
    await page.mouse.click(...await center(root));
    await heading(root).waitFor();
  });
  await step('按 Tab 添加子主题「出发前准备」',()=>create('Tab',prep));
  await step('继续按 Tab 添加下一级「检查胎压」',()=>create('Tab',tire));
  await step('按 Enter 添加同级「南门集合」',()=>create('Enter',meet));
  let base,original,leafA,leafB;
  await step('下载核对每个父项都指向本图的显示，普通关系仍为空',async()=>{
    base=await save('主题结构');
    assert.equal(base.records.length,4);
    assert.equal(nodes(base).length,4);
    assert.deepEqual(base.relations,[]);
    assert.deepEqual(config(base).relationDisplays,[]);
    const byName=name=>nodes(base).find(node=>title(base,node)===name);
    original=byName(prep);leafA=byName(tire);leafB=byName(meet);
    assert.equal(original.mailuoParentDisplayId,byName(root).id);
    for(const leaf of [leafA,leafB])assert.equal(leaf.mailuoParentDisplayId,original.id);
  });
  await step('在两个同级主题之间另建一条普通关系',async()=>{
    await button('连线').click();
    const ready=page.getByText('请选择起点。',{exact:true});
    await ready.or(page.locator('.canvas-link-status__origin')).waitFor();
    if(await button('取消起点（继续连线）').isVisible())await button('取消起点（继续连线）').click();
    await ready.waitFor();
    await page.mouse.click(...await center(tire));
    await page.getByText('起点：'+tire,{exact:true}).waitFor();
    await page.mouse.click(...await center(meet));
    const naming=page.getByRole('dialog',{name:'命名连线'});
    await naming.waitFor();await button('暂不命名',naming).click();
    await naming.waitFor({state:'hidden'});await ready.waitFor();
    await button('退出连线').click();
    await settle(page);
    base=await save('分支与内部关系');
    assert.equal(base.relations.length,1);
    assert.deepEqual(base.relations[0].roles,{source:[leafA.entityId],target:[leafB.entityId]});
  });
  await step('折叠准备分支，两个叶子从画布隐藏，记录和连线仍在文件里',async()=>{
    await select(base,original);
    await button('折叠分支').click();
    await button('展开分支').waitFor();
    await count(2);await settle(page);
    const visible=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes
      .filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>n.entityId).sort());
    assert.deepEqual(visible,nodes(base).filter(n=>n.mailuoParentDisplayId!==original.id).map(n=>n.entityId).sort());
    const folded=await save('折叠后');
    assert.equal(nodes(folded).find(n=>n.id===original.id).mailuoCollapsed,true);
    assert.deepEqual(folded.records,base.records);
    assert.deepEqual(folded.relations,base.relations);
    assert.deepEqual(config(folded).relationDisplays,config(base).relationDisplays);
  });
  await step('搜索折叠的检查胎压，点结果临时展开，文件仍然折叠',async()=>{
    const search=page.getByLabel('搜索知识对象');
    await search.fill(tire);
    const result=button(tire,page.getByRole('region',{name:'搜索结果'}));
    await result.waitFor();
    assert.ok(await result.isEnabled());
    assert.ok((await result.innerText()).includes(prep));
    await result.click();await heading(tire).waitFor();await count(4);await settle(page);
    const label=page.getByRole('main').locator('.spatial-label[data-selected=true]').filter({hasText:tire});
    await label.waitFor();
    await page.waitForFunction(name=>{
      const hit=[...document.querySelectorAll('.spatial-label[data-selected=true]')].find(e=>e.textContent.includes(name));
      if(!hit)return false;
      const view=hit.parentElement.getBoundingClientRect(),rect=hit.getBoundingClientRect();
      return Math.abs(rect.x+rect.width/2-view.x-view.width/2)<55&&Math.abs(rect.y+rect.height/2-view.y-view.height/2)<95;
    },tire);
    const temporary=await save('搜索临时展开');
    assert.ok(nodes(temporary).find(n=>n.id===original.id).mailuoCollapsed);
    assert.deepEqual(temporary.relations,base.relations);
  });
  await step('点回上级，恢复原来的折叠状态',async()=>{
    await page.getByLabel('搜索知识对象').fill('');
    await select(base,original);await count(2);await settle(page);
    await button('展开分支').waitFor();
    await page.getByRole('main').getByText('已折叠 · 2',{exact:true}).waitFor();
  });
  await step('展开分支，回到四个可见节点',async()=>{
    await button('展开分支').click();await count(4);await settle(page);
    base=await save('展开后');
    assert.ok(!nodes(base).find(n=>n.id===original.id).mailuoCollapsed);
  });
  function addedBranch(before,after,shared){
    const prior=new Set(nodes(before).map(n=>n.id));
    const added=nodes(after).filter(n=>!prior.has(n.id));
    assert.equal(added.length,3);
    const [parent,a,b]=[original,leafA,leafB].map(src=>{
      const next=added.find(n=>title(after,n)===title(base,src));
      assert.ok(next,'分支应保留「'+title(base,src)+'」');
      assert.equal(next.entityId===src.entityId,shared);
      return next;
    });
    assert.equal(parent.mailuoParentDisplayId,original.mailuoParentDisplayId);
    for(const child of [a,b])assert.equal(child.mailuoParentDisplayId,parent.id);
    const line=config(after).relationDisplays.find(r=>r.branches.some(x=>x.nodeDisplayId===a.id));
    assert.ok(line,'副本中的两个叶子应有关系显示');
    assert.deepEqual(line.branches.map(br=>br.nodeDisplayId).sort(),[a.id,b.id].sort());
    assert.equal(line.relationId===base.relations[0].id,shared);
    const relation=after.relations.find(r=>r.id===line.relationId);
    assert.deepEqual(relation.roles,{source:[a.entityId],target:[b.entityId]});
    return parent;
  }
  let duplicate,copy,firstRename,reference,output;
  await step('复制出发前准备为独立分支，核对新记录和内部关系',async()=>{
    await select(base,original);
    await paste('副本',7);
    duplicate=await save('独立分支');
    assert.equal(duplicate.records.length,7);
    assert.equal(duplicate.relations.length,2);
    copy=addedBranch(base,duplicate,false);
  });
  await step('一次撤销整条分支，再重做，核对工作区完整恢复',async()=>{
    await history('撤销');assert.deepEqual(await save('撤销副本'),base);
    await history('重做');assert.deepEqual(await save('重做副本'),duplicate);
  });
  await step('在画布点选副本并改名，原记录不变',async()=>{
    await select(duplicate,copy);await rename('第二组准备');
    firstRename=await save('只改副本');
    assert.equal(title(firstRename,copy),'第二组准备');
    assert.deepEqual(record(firstRename,original.entityId),record(base,original.entityId));
  });
  await step('选择原分支复制引用，只新增显示，原记录和内部关系共用',async()=>{
    await select(firstRename,original);
    await paste('引用',10);
    output=await save('共享分支');
    assert.deepEqual(output.records,firstRename.records);
    assert.deepEqual(output.relations,firstRename.relations);
    reference=addedBranch(firstRename,output,true);
  });
  await step('从引用处改名，原分支同步变化，独立副本保留自己的名字',async()=>{
    await select(output,reference);await rename('第一组准备');
    output=await save('骑行分组');
    assert.equal(title(output,original),'第一组准备');
    assert.equal(title(output,copy),'第二组准备');
    assert.equal(nodes(output).filter(n=>title(output,n)==='第一组准备').length,2);
  });
  await step('从编辑器回到首页',async()=>{
    await button('返回工作区首页').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});
    await warning.or(button('新建项目')).first().waitFor();
    if(await warning.isVisible())await button('返回首页',warning).click();
    await button('新建项目').waitFor();
  });
  await openProject(join(dir,'骑行分组.mlproj'));
  await step('重开后适配视图，确认十处显示和全部工作区内容',async()=>{
    await button('适配视图').click();await count(10);await settle(page);
    assert.deepEqual(await save('再次下载'),output);
  });
}
