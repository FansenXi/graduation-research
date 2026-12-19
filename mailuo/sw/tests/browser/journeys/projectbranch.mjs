// An author copies the middle of a tree, leaves the project through Home,
// then pastes into a blank project and an existing tree in the same tab.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button,dir,openProject}=ctx;
  const {center,heading,count,panel}=readingMap(ctx);
  const outside='本次不外带',branch='海岸调查',left='标记潮线',right='拍摄样方',target='实习手册';
  const paste=button('粘贴跨项目副本');
  async function save(name){
    const w=await download(ctx,name);
    await button('关闭项目文件').click();
    return w;
  }
  async function pick(title){
    await button('适配视图').click();await settle(page);
    await page.mouse.click(...await center(title));await heading(title).waitFor();
  }
  async function home(){
    await button('返回工作区首页').click();
    const unsaved=page.getByRole('dialog',{name:'未保存的修改'});
    await unsaved.or(button('新建项目')).first().waitFor();
    if(await unsaved.isVisible())await button('返回首页',unsaved).click();
    await button('新建项目').waitFor();
  }
  async function first(name){
    await button('新建项目').click();
    await button('新建节点').click();
    const input=page.getByLabel('名称',{exact:true});
    await input.fill(name);await input.press('Enter');
    await count(1);
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await pick(name);
  }
  async function add(key,name){
    await page.keyboard.press(key);
    const input=page.getByLabel('主题名称',{exact:true});
    await input.fill(name);await input.press('Enter');
    await heading(name).waitFor();await settle(page);
  }
  async function connect(a,b){
    await page.mouse.click(...await center(a));
    await page.getByText('起点：'+a,{exact:true}).waitFor();
    await page.mouse.click(...await center(b));
    const naming=page.getByRole('dialog',{name:'命名连线'});
    await naming.waitFor();await button('暂不命名',naming).click();
    await naming.waitFor({state:'hidden'});
    await page.getByText('请选择起点。',{exact:true}).waitFor();await settle(page);
  }
  let source,blank,previous,imported;
  function check(w,parent){
    const c=config(w);
    const item=name=>c.nodeDisplays.find(n=>w.records.find(r=>r.id===n.entityId)?.fields.name===name);
    const root=item(branch);
    assert.equal(w.records.length,parent?4:3);
    assert.equal(c.nodeDisplays.length,w.records.length);
    assert.equal(item(outside),undefined);
    assert.equal(root.mailuoParentDisplayId,parent?item(parent).id:undefined);
    for(const leaf of [left,right])assert.equal(item(leaf).mailuoParentDisplayId,root.id);
    assert.equal(w.relations.length,1);
    assert.equal(c.relationDisplays.length,1);
    assert.deepEqual(w.relations[0].roles,{source:[item(left).entityId],target:[item(right).entityId]});
    for(const key of ['records','relations'])assert(!w[key].some(r=>source[key].some(old=>old.id===r.id)));
    for(const node of c.nodeDisplays)assert(!config(source).nodeDisplays.some(n=>n.id===node.id));
  }
  await step('首页建项目，输入三代主题，含两个同级叶节点',async()=>{
    await first(outside);
    await add('Tab',branch);await add('Tab',left);await add('Enter',right);
    await button('适配视图').click();await settle(page);
  });
  await step('在两叶节点之间建立内部关系，再连一条选区外关系',async()=>{
    await button('连线').click();
    const ready=page.getByText('请选择起点。',{exact:true});
    await ready.or(page.locator('.canvas-link-status__origin')).waitFor();
    if(await button('取消起点（继续连线）').isVisible())await button('取消起点（继续连线）').click();
    await ready.waitFor();
    await connect(left,right);await connect(outside,branch);
    await button('退出连线').click();await settle(page);
    source=await save('原项目');assert.equal(source.relations.length,2);
  });
  await step('复制中间分支后返回首页，进入空项目',async()=>{
    await pick(branch);await page.keyboard.press('Control+c');await button('粘贴副本').waitFor();
    await home();await button('新建项目').click();await paste.waitFor();
    assert.ok((await paste.innerText()).includes(branch));
    blank=await save('粘贴前空项目');
  });
  await step('点击粘贴，在空项目核对三个新节点、父子结构和独立的内部关系',async()=>{
    await paste.click();
    await heading(branch).waitFor();await settle(page);
    await button('适配视图').click();await settle(page);await count(3);
    imported=await save('粘贴到空项目');check(imported);
  });
  await step('一次撤销恢复空项目，重做后所有新标识稳定',async()=>{
    await button('撤销').click();await button('新建节点').waitFor();
    assert.deepEqual(await save('撤销还原空项目'),blank);
    await button('重做').click();await count(3);await settle(page);
    assert.deepEqual(await save('重做后'),imported);
  });
  await step('从首页新建第三份项目，用快捷键粘贴在现有主题下',async()=>{
    await home();await first(target);
    previous=await save('目标项目原件');
    await pick(target);await page.keyboard.press('Control+v');
    await heading(branch).waitFor();await settle(page);
    const w=await save('粘贴到主题');check(w,target);
    assert.deepEqual(w.records.find(r=>r.id===previous.records[0].id),previous.records[0]);
    assert.ok(!w.records.some(r=>imported.records.some(old=>old.id===r.id)));
  });
  await step('修改副本名称，清除跨项目副本',async()=>{
    await button('编辑记录',panel).click();
    const input=page.locator('#field-name');
    await input.fill('新项目中的海岸调查');await input.press('Tab');
    await button('关闭编辑面板').click();await heading('新项目中的海岸调查').waitFor();
    await button('清除跨项目副本').click();
    assert.equal(await paste.count(),0);
    const w=await save('改名后的目标');
    assert.ok(w.records.some(r=>r.fields.name==='新项目中的海岸调查'));
    await home();
  });
  await openProject(join(dir,'原项目.mlproj'));
  await step('重开原件，原记录、内部关系和外部关系均未改变',async()=>{
    assert.deepEqual(await save('原件复核'),source);
    assert.equal(await paste.count(),0);
    await pick(branch);await button('复制引用').click();await button('粘贴引用').waitFor();
    await home();await button('新建项目').click();await button('新建节点').waitFor();
    assert.equal(await paste.count(),0);
  });
}
