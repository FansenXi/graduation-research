import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {download} from '../authoring/files.mjs';

// AUTHOR_INPUT must be the project exported by the studycontext journey.
export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx;
  const source=process.env.AUTHOR_INPUT;
  assert.ok(source,'请用 AUTHOR_INPUT 指定 studycontext 导出的研究专题副本');
  const bytes=await readFile(source),input=join(dir,'专题版本与布局练习.mlproj');
  await writeFile(input,bytes,{flag:'wx'});
  const {workspace:base,manifest}=await decodeProject(bytes);
  const showPeople=process.env.AUTHOR_CONTEXT_VISIBLE==='1';
  const current='练习 · 彗星与引力',earlier='练习 · 彗星预言';
  const original=base.contexts.find(d=>d.context.label===current);
  assert.equal(original?.context.version,2);
  const id=original.context.id;
  const one=base.contextVersions.find(d=>d.context.id===id&&d.context.version===1);
  assert.equal(one.context.label,earlier);
  const subject=page.getByRole('combobox',{name:'专题',exact:true});
  const option=label=>subject.locator('option:checked').filter({hasText:label}).waitFor({state:'attached',timeout:30000});
  const history=page.locator('summary').filter({hasText:'专题版本'});
  const layout=page.locator('summary').filter({hasText:'专题布局'});
  const select=page.getByRole('combobox',{name:'固定位置记录',exact:true});
  const enabled=name=>page.getByRole('button',{name,exact:true,disabled:false}).waitFor({timeout:30000});
  const coordinate=axis=>page.getByRole('spinbutton',{name:'固定 '+axis+' 坐标',exact:true});
  const isaac=base.records.find(r=>r.fields.name==='艾萨克·牛顿').id;
  const fixed={x:-126.5,y:232},reports={};
  function active(w){return w.contexts.find(d=>d.context.id===id);}
  function positions(w){return w.views.find(v=>v.id===manifest.defaultViewId).contextLayouts?.[id];}
  const expectedViews=structuredClone(base.views);
  const frames={};
  async function measure(title){
    await page.waitForTimeout(900);
    const members=one.memberships.map(m=>m.subject.id);
    const nodes=await page.evaluate(ids=>window.__spatialDebug.diagnose().nodes
      .filter(n=>n.kind==='record'&&n.frame?.visible&&ids.includes(n.entityId))
      .map(n=>({id:n.entityId,renderId:n.renderId,world:n.frame.position})),members);
    assert.deepEqual([...new Set(nodes.map(n=>n.id))].sort(),showPeople?members.sort():[]);
    frames[title]=nodes;
    await writeFile(join(dir,'members.json'),JSON.stringify(frames,null,2));
  }
  async function save(title){
    await enabled('下载副本');
    const w=await download(ctx,title);
    await button('关闭项目文件').click();
    for(const key of ['records','relations','sources','sourceVersions','citations','schema'])assert.deepEqual(w[key],base[key],key);
    assert.deepEqual(w.contexts.filter(d=>d.context.id!==id),base.contexts.filter(d=>d.context.id!==id));
    const expected=structuredClone(expectedViews);
    if(positions(w))expected.find(v=>v.id===manifest.defaultViewId).contextLayouts={[id]:positions(w)};
    assert.deepEqual(w.views,expected);
    reports[title]={version:active(w).context.version,label:active(w).context.label,layout:positions(w)};
    await writeFile(join(dir,'contexts.json'),JSON.stringify(reports,null,2));
    return w;
  }
  page.setDefaultTimeout(30000);
  await openProject(input);
  if(showPeople)await step('先在图层目录打开人物层，核对专题中的牛顿和哈雷均在画布',async()=>{
    await button('显示「人物」').click();
    await button('隐藏「人物」').waitFor();
    const layer=expectedViews.find(v=>v.id===manifest.defaultViewId).authoredDisplay.layers.find(l=>l.name==='人物');
    assert.equal(layer.visible,false);layer.visible=true;
    await measure('显示人物层');
  });
  await step('进入研究语境，选择已改名的练习专题，退出编辑表单',async()=>{
    await chooseCommand(button,'资料','研究语境');
    await subject.selectOption({label:current});await option(current);
    await page.getByLabel('专题名称',{exact:true}).waitFor();
    await button('取消').click();await history.waitFor();
  });
  await step('打开专题版本，核对改名前的第 1 版',async()=>{
    await history.click();
    await page.getByText('版本 1 · '+earlier,{exact:true}).waitFor();
    await button('恢复版本 1 为新版本').waitFor();
  });
  const drawing=page.getByRole('region',{name:'专题布局预览'});
  const mark=button('艾萨克·牛顿',drawing);
  const center=async el=>{
    const box=await el.boundingBox();
    assert.ok(box);return {x:box.x+box.width/2,y:box.y+box.height/2};
  };
  let restored,initialMarker;
  await step('将第 1 版恢复为第 3 版，核对名称、成员与此前的版本记录',async()=>{
    await button('恢复版本 1 为新版本').click();
    await option(earlier);await page.getByText('版本 3 · 本地研究者',{exact:true}).waitFor();
    restored=await save('恢复为第3版');
    await measure('布局前');
    const doc=active(restored);
    assert.equal(doc.context.version,3);assert.equal(doc.context.label,earlier);
    for(const key of ['sections','memberships','paths'])assert.deepEqual(doc[key],one[key],key);
    assert.deepEqual(restored.contextVersions.slice(0,base.contextVersions.length),base.contextVersions);
    assert.deepEqual(restored.contextVersions.at(-1),doc);
  });
  await step('对恢复后的专题应用 ELK 局部分层布局，核对两位成员的坐标',async()=>{
    await layout.click();await button('应用 ELK 局部分层布局').click();
    await enabled('使用原布局');
    const saved=await save('局部分层布局');
    const view=positions(saved);
    assert.equal(view.algorithm,'elk-layered');
    assert.deepEqual(Object.keys(view.positions).sort(),one.memberships.map(m=>m.subject.id).sort());
    assert.deepEqual(saved.contexts,restored.contexts);
  });
  await step('固定牛顿在专题内的位置，输入负数和小数',async()=>{
    await mark.waitFor();
    initialMarker=await center(mark);
    await mark.click();
    assert.equal(await select.inputValue(),isaac);
    assert.deepEqual(await center(mark),initialMarker);
    for(const axis of ['X','Y']){
      const field=coordinate(axis);
      await field.click();await field.fill(String(fixed[axis.toLowerCase()]));await field.press('Tab');
    }
    await enabled('解除固定位置');
    await select.locator('option:checked').filter({hasText:'已固定'}).waitFor({state:'attached'});
    const w=await save('固定牛顿');
    assert.equal(await mark.getAttribute('aria-pressed'),'true');
    const moved=await center(mark);
    assert.ok(moved.x<initialMarker.x-12&&moved.y>initialMarker.y+12);
    assert.equal(await mark.getAttribute('title'),'艾萨克·牛顿 (-126.5, 232)');
    await writeFile(join(dir,'preview.json'),JSON.stringify({initialMarker,moved},null,2));
    assert.deepEqual(positions(w).fixed,{[isaac]:fixed});
    assert.deepEqual(positions(w).positions[isaac],fixed);
  });
  await step('双击牛顿居中，返回图层检查原有节点，再打开专题布局',async()=>{
    await mark.dblclick();
    const a=await center(mark),b=await center(drawing.locator('.topic-plane-stage'));
    assert.ok(Math.hypot(a.x-b.x,a.y-b.y)<1);
    await button('← 返回图层',drawing).click();
    await drawing.waitFor({state:'hidden'});
    await measure('回到图层');
    assert.deepEqual(frames['回到图层'],frames['布局前']);
    await layout.click();await mark.waitFor();
    assert.deepEqual(await center(mark),JSON.parse(await readFile(join(dir,'preview.json'),'utf8')).moved);
  });
  await step('使用原布局，已固定的位置保留，其余局部布局撤除',async()=>{
    await button('使用原布局').click();await enabled('解除固定位置');
    const w=await save('仅保留固定位置');
    assert.equal(positions(w).algorithm,'existing');
    assert.deepEqual(positions(w).positions,{[isaac]:fixed});
    assert.deepEqual(positions(w).fixed,{[isaac]:fixed});
  });
  await step('解除固定，核对专题仍为第 3 版，原件与输入副本均未改写',async()=>{
    await button('解除固定位置').click();await enabled('使用原布局');
    const w=await save('解除固定');
    await drawing.waitFor({state:'hidden'});await measure('解除固定');
    assert.deepEqual(positions(w).positions,{});assert.deepEqual(positions(w).fixed,{});
    assert.deepEqual(w.contexts,restored.contexts);assert.deepEqual(w.contextVersions,restored.contextVersions);
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(input),bytes);
  });
}
