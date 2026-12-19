import {chooseCommand} from '../authoring/menus.mjs';
// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs typeremoval /tmp/remove-types 1440
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {load,download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,step,dir,openProject}=ctx;
  const fixture=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const bytes=await readFile(fixture),input=join(dir,'双层通信类型练习.mlproj');
  await writeFile(input,bytes,{flag:'wx'});
  const base=await load(input);
  const book='校勘底本',copy='誊录底本';
  const title=(target,name)=>'删除'+target+'类型「'+name+'」';
  const remove=(target,name)=>button(title(target,name));
  const dialog=page.getByRole('dialog',{name:/删除(记录|关系)类型/});
  const control=page.locator('summary').filter({hasText:'管理已发布类型'});
  const close=()=>button('关闭编辑面板').click();
  const checked=field=>page.getByRole('combobox',{name:field,exact:true}).locator('option:checked');
  async function inspect(){
    await chooseCommand(button,'记录','记录类型');
    await control.waitFor();
    if(!await remove('记录','人物').isVisible())await control.click();
    await remove('记录','人物').waitFor();
  }
  async function save(key,expected){
    const saved=await download(ctx,key);
    await button('关闭项目文件').click();
    if(expected)assert.deepEqual(saved,expected);
    return saved;
  }
  async function blocked(target,name,reason){
    await remove(target,name).click();
    await button('关闭',dialog).waitFor();
    await dialog.getByText(reason).waitFor();
    assert.equal(await button('确认删除类型',dialog).count(),0);
  }
  async function confirm(target,name){
    await remove(target,name).click();
    await button('确认删除类型',dialog).click();
    await dialog.waitFor({state:'hidden'});
    await remove(target,name).waitFor({state:'hidden'});
  }
  async function history(action,key,expected){
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
    await save(key,expected);
  }
  await openProject(input);
  await step('从类型面板查看已有类型，检查人物和三种关系的使用数',async()=>{
    await inspect();
    for(const name of ['通信','师生','共同研究'])await remove('关系',name).waitFor();
    assert.equal(await page.getByRole('region',{name:'关系类型',exact:true}).getByText('1 条关系',{exact:true}).count(),3);
  });
  await step('尝试删除人物类型，两条记录仍在使用，不能提交',async()=>{
    await blocked('记录','人物',/2 条记录/);
  });
  await step('尝试删除第二条语义的师生类型，核对仍有一条关系使用',async()=>{
    await button('关闭',dialog).click();
    await blocked('关系','师生',/1 条关系/);
  });
  await step('返回类型目录，核对所有数据原样保留',async()=>{
    await button('关闭',dialog).click();
    await save('受阻后',base);
  });
  let withRecord,withBoth;
  await step('创建尚无实例的校勘底本类型，核对新记录表单',async()=>{
    await page.getByLabel('类型名称',{exact:true}).fill(book);
    await button('创建记录类型').click();
    assert.equal(await checked('记录类型').innerText(),book);
    await close();
    withRecord=await save('新增底本');
    const without=structuredClone(withRecord);
    const added=without.schema.recordTypes.pop();
    assert.equal(added.label,book);assert.deepEqual(without,base);
  });
  await step('新建誊录关系，用校勘底本限制起点角色',async()=>{
    await chooseCommand(button,'关系','关系类型');
    await page.getByLabel('关系类型名称',{exact:true}).fill(copy);
    const role=page.getByRole('group',{name:'角色 1',exact:true});
    const constraint=role.locator('summary');
    assert.match(await constraint.innerText(),/不限/);
    await constraint.click();
    const person=role.getByRole('checkbox',{name:'人物',exact:true});
    await person.check();await role.getByRole('checkbox',{name:book,exact:true}).check();
    assert.match(await constraint.innerText(),/人物、校勘底本/);
    await person.uncheck();await constraint.click();
    assert.ok((await constraint.innerText()).includes(book));
    assert.match(await page.getByRole('group',{name:'角色 2',exact:true}).locator('summary').innerText(),/不限/);
    await button('发布关系类型').click();
    assert.equal(await checked('关系类型').innerText(),copy);
    await close();
    withBoth=await save('新增关系类型');
    const without=structuredClone(withBoth);
    const added=without.schema.relationTypes.pop();
    assert.equal(added.label,copy);
    assert.deepEqual(added.roles.source.allowedTypes,[withRecord.schema.recordTypes.at(-1).id]);
    assert.deepEqual(without,withRecord);
  });
  await step('没有记录也不能留下失效的角色约束，核对关系与角色名称',async()=>{
    await inspect();
    await blocked('记录',book,/誊录底本.*起点/);
  });
  await step('检查未使用的誊录关系类型，可以删除',async()=>{
    await button('关闭',dialog).click();
    await remove('关系',copy).click();
    await button('确认删除类型',dialog).waitFor();
  });
  await step('取消后两种类型都还在，添加字段产生草稿时禁止删除',async()=>{
    await button('取消',dialog).click();
    await save('取消后',withBoth);
    await button('添加记录字段').click();
    await remove('关系',copy).click();
    await dialog.getByRole('alert').filter({hasText:'保存或放弃'}).waitFor();
    assert.equal(await button('确认删除类型',dialog).isDisabled(),true);
  });
  await step('取消删除保留字段，明确放弃草稿后重开类型目录',async()=>{
    await button('取消',dialog).click();
    await page.getByLabel('字段 2 名称',{exact:true}).waitFor();
    await close();
    await button('放弃并关闭').click();
    await inspect();
  });
  await step('删除未使用的关系类型，底本定义与原有关系不变',async()=>{
    await confirm('关系',copy);
    await save('删除关系类型后',withRecord);
  });
  await step('撤销恢复关系定义与角色限制，再重做',async()=>{
    await history('撤销','撤销删除关系类型',withBoth);
    await history('重做','重做删除关系类型',withRecord);
  });
  await step('删除已解除约束的记录类型，核对全部共享记录、角色、来源和视图',async()=>{
    await inspect();
    await page.getByRole('combobox',{name:'记录类型操作',exact:true}).selectOption({label:'修改「'+book+'」'});
    await confirm('记录',book);
    assert.equal(await checked('记录类型操作').innerText(),'新建记录类型');
    await save('删除记录类型后',base);
  });
  await step('撤销恢复底本类型，重做后下载完整副本',async()=>{
    await history('撤销','撤销删除记录类型',withRecord);
    await history('重做','清理完成',base);
  });
  await step('经首页重开清理后的副本',async()=>{
    if(await button('关闭编辑面板').isVisible())await close();
    await button('返回工作区首页').click();
    const guard=page.getByRole('dialog',{name:'未保存的修改'});
    await guard.or(button('打开项目')).first().waitFor();
    if(await guard.isVisible())await button('返回首页',guard).click();
    await button('新建项目').waitFor();
  });
  await openProject(join(dir,'清理完成.mlproj'));
  await step('重开后复查原有类型和三种语义，检查原始文件未改写',async()=>{
    await inspect();
    assert.equal(await remove('记录',book).count(),0);assert.equal(await remove('关系',copy).count(),0);
    for(const name of ['通信','师生','共同研究'])await remove('关系',name).waitFor();
    await save('重开复核',base);
    assert.deepEqual(await readFile(input),bytes);assert.deepEqual(await readFile(fixture),bytes);
  });
}
