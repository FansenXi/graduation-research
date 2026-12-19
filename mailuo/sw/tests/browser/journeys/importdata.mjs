import {chooseCommand} from '../authoring/menus.mjs';
// node tests/browser/journeys/run.mjs importdata /tmp/importdata 1440
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';

const typeName='模拟观测簿',book='彗星观测练习册',person='模拟观测员',source='练习材料 · 观测日志',layer='观测练习';
const schema={title:typeName,type:'object',additionalProperties:false,required:['name'],properties:{
  name:{title:'簿名',type:'string'},
  pages:{title:'页数',type:'number',minimum:1,maximum:100},
  state:{title:'校对',type:'string',enum:['待校','已校'],default:'待校'},
}};

// Reuse identifiers from the original project to check that imports never overwrite
// existing evidence. Only the new type ID comes from the author's first download.
function batch(typeId){
  return {
    sources:[{id:'src:ms69',title:source,uri:'练习材料第 3 页'}],
    records:[
      {id:'r:isaac',typeId,schemaVersion:1,fields:{name:book,pages:12,state:'已校'},
        mailuoFieldSources:{format:'mailuo-field-sources',version:1,fields:[{fieldId:'pages',sourceIds:['src:ms69']}]}},
      {id:'r:halley',typeId:'history.person',schemaVersion:1,fields:{name:person,description:'模拟编目练习',source_ids:['src:ms69']}},
    ],
    relations:[{id:'rel:principia',typeId:'relation.local-evidence',schemaVersion:1,
      roles:{subject:['r:isaac'],item:['r:halley']},fields:{name:'模拟观测记录',source_ids:['src:ms69']}}],
  };
}

export async function run({page,step,button,openProject,dir}){
  page.setDefaultTimeout(30000);
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(file),{workspace:base,manifest}=await decodeProject(bytes);
  const practice=join(dir,'导入练习.mlproj');
  await writeFile(practice,bytes,{flag:'wx'});
  const close=()=>button('关闭编辑面板').click();
  const status=text=>page.getByRole('status').filter({hasText:text}).waitFor();
  const schemaFile=page.getByLabel('选择 JSON Schema 文件',{exact:true});
  const dataFile=page.getByLabel('实例 JSON 文件',{exact:true});
  const warning=page.getByRole('dialog',{name:'未应用的编辑'});
  const summary='观测样本.json · 2 条记录 · 1 条关系 · 1 条来源';
  const display=w=>w.views.find(view=>view.id===manifest.defaultViewId).authoredDisplay;
  async function chooseFile(input,name,data){
    const path=join(dir,name+'.json');
    if(data)await writeFile(path,JSON.stringify(data,null,2),{flag:'wx'});
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),input.click()]);
    await chooser.setFiles(path);
  }
  async function download(name){
    const path=join(dir,name+'.mlproj');
    const [save]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
    await save.saveAs(path);await button('关闭项目文件').click();
    return (await decodeProject(await readFile(path))).workspace;
  }
  async function history(action,expected){
    await button(action).click();await status('已'+action);
    assert.deepEqual(await download(action+expected.title),expected.workspace);
  }
  async function instances(){
    await chooseCommand(button,'记录','新建记录');
    if(!await dataFile.isVisible())await page.getByText('导入实例 JSON',{exact:true}).click();
  }

  await openProject(practice);
  await step('打开类型，导入包含未声明必填项的定义，检查错误和发布限制',async()=>{
    await chooseCommand(button,'记录','记录与关系类型');
    await chooseFile(schemaFile,'缺少字段',{...schema,required:['missing']});
    await page.getByRole('alert').filter({hasText:'必须引用 properties 中已声明的字段'}).waitFor();
    assert.equal(await button('发布导入类型').count(),0);
  });
  await step('选择修订后的 JSON Schema，核对字段、必填、数值范围、枚举和默认值',async()=>{
    await chooseFile(schemaFile,'观测簿类型',schema);
    const preview=page.getByRole('group',{name:'导入 JSON Schema'});
    await button('发布导入类型').scrollIntoViewIfNeeded();
    for(const text of [typeName+' · 3 个字段','簿名（name）','string · 必填','最小值 1 · 最大值 100','选项 待校、已校 · 默认值 "待校"'])
      assert.ok((await preview.innerText()).includes(text),text);
  });
  let published,imported,input;
  await step('发布记录类型，核对新建记录表单和下载副本中的类型定义',async()=>{
    await button('发布导入类型').click();await status('已导入记录类型');
    const type=page.getByRole('combobox',{name:'记录类型',exact:true});
    assert.equal(await type.locator('option:checked').innerText(),typeName);
    await close();published=await download('发布后');
    const added=published.schema.recordTypes.find(t=>t.label===typeName);
    assert.ok(added);
    assert.deepEqual(added.fields,[
      {id:'name',label:'簿名',dataType:'string',required:true},
      {id:'pages',label:'页数',dataType:'number',validation:{min:1,max:100}},
      {id:'state',label:'校对',dataType:'enum',validation:{choices:['待校','已校']},defaultValue:'待校'},
    ]);
    const before=structuredClone(published);
    before.schema.recordTypes=before.schema.recordTypes.filter(t=>t.id!==added.id);
    assert.deepEqual(before,base);
    input=batch(added.id);
    for(const section of ['records','relations','sources'])for(const item of input[section])
      assert.ok(base[section].some(row=>row.id===item.id));
  });
  await step('故意遗漏一名关系参与者，检查导入不会误用项目中的同标识记录',async()=>{
    await instances();
    await chooseFile(dataFile,'缺少参与者',{...input,records:input.records.slice(0,1)});
    await page.getByRole('alert').filter({hasText:'r:halley 不在导入批次中'}).waitFor();
    assert.equal(await button('确认导入实例').count(),0);
  });
  await step('选择完整批次，核对预览中的两条记录、一条关系和一条来源',async()=>{
    await chooseFile(dataFile,'观测样本',input);
    await page.getByText(summary,{exact:true}).scrollIntoViewIfNeeded();
  });
  await step('取消导入，下载确认整个项目与发布后相同',async()=>{
    await button('取消导入实例').click();await button('确认导入实例').waitFor({state:'hidden'});
    await close();
    assert.equal(await warning.count(),0);
    assert.deepEqual(await download('取消后'),published);
  });
  await step('先填写簿名再取消导入，检查关闭提示和保留的输入',async()=>{
    await instances();
    const field=page.getByRole('textbox',{name:/簿名/}),draft='尚未提交的练习册';
    await field.fill(draft);
    await chooseFile(dataFile,'观测样本');await button('取消导入实例').click();
    await close();await button('继续编辑',warning).click();
    assert.equal(await field.inputValue(),draft);
  });
  await step('主动清空临时输入，确认可直接关闭',async()=>{
    await page.getByRole('textbox',{name:/簿名/}).fill('');
    await close();await button('关闭编辑面板').waitFor({state:'hidden'});
    assert.equal(await warning.count(),0);
  });
  await step('重选同一文件并确认，核对新标识、角色、记录来源、关系来源和字段文献',async()=>{
    await instances();await chooseFile(dataFile,'观测样本');await page.getByText(summary,{exact:true}).waitFor();
    await button('确认导入实例').click();await status('实例已导入');await close();
    imported=await download('导入后');
    const a=imported.records.find(r=>r.fields.name===book),b=imported.records.find(r=>r.fields.name===person);
    const s=imported.sources.find(r=>r.title===source),link=imported.relations.find(r=>r.fields.name==='模拟观测记录');
    assert.ok(a&&b&&s&&link);
    const fresh=[a.id,b.id,s.id,link.id];
    assert.equal(new Set(fresh).size,4);
    const untouched=structuredClone(imported);
    for(const section of ['records','relations','sources']){
      assert.ok(!base[section].some(r=>fresh.includes(r.id)));
      untouched[section]=untouched[section].filter(r=>!fresh.includes(r.id));
    }
    assert.deepEqual(untouched,published);
    assert.deepEqual(a.fields,input.records[0].fields);
    assert.deepEqual(a.mailuoFieldSources.fields,[{fieldId:'pages',sourceIds:[s.id]}]);
    assert.deepEqual(b.fields,{...input.records[1].fields,source_ids:[s.id]});
    assert.deepEqual(link.fields,{...input.relations[0].fields,source_ids:[s.id]});
    assert.deepEqual(link.roles,{subject:[a.id],item:[b.id]});
    assert.equal(s.uri,input.sources[0].uri);
  });
  await step('一次撤销整个导入，保留已发布类型和所有原有资料',()=>history('撤销',{title:'导入',workspace:published}));
  await step('重做后确认每个标识和引用都与初次导入一致',()=>history('重做',{title:'导入',workspace:imported}));

  async function select(control,label){
    const list=await control.locator('option:enabled').allTextContents();
    const index=list.findIndex(text=>text.trim()===label);
    assert.ok(index>=0,'缺少选项 '+label);
    await control.click();await page.keyboard.press('Home');
    for(let i=0;i<index;i++)await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal((await control.locator('option:checked').innerText()).trim(),label);
  }
  await step('从来源目录查看随批次导入的观测日志和档案定位',async()=>{
    await chooseCommand(button,'资料','管理来源');
    const entry=page.locator('details').filter({has:page.locator('summary').filter({hasText:source})});
    await entry.locator('summary').first().click();
    await entry.getByText(input.sources[0].uri,{exact:true}).waitFor();
  });
  const confirm=page.getByRole('checkbox',{name:'确认移除字段「页数」及其值'});
  await step('给校对字段改名，移除页数字段，核对受影响的记录和文献数量',async()=>{
    await close();await chooseCommand(button,'记录','记录与关系类型');
    await select(page.getByLabel('记录类型操作'),'修改「'+typeName+'」');
    await page.getByLabel('字段 3 名称',{exact:true}).fill('校对进度');
    await button('移除此字段',page.getByRole('group',{name:'字段 2',exact:true})).click();
    await page.getByText(/迁移影响 1 条现有记录/).waitFor();
    await page.getByText(/受影响关联：1 条/).waitFor();
    await confirm.scrollIntoViewIfNeeded();
    assert.equal(await confirm.isChecked(),false);
  });
  await step('直接点击执行，核对系统要求先确认移除字段',async()=>{
    await button('执行类型迁移').click();await status('请确认移除字段及其值');
    assert.equal(await confirm.isChecked(),false);
  });
  await step('确认移除，核对页数和对应文献关联消失，校对值和来源保留',async()=>{
    await confirm.click();await button('执行类型迁移').click();await status('已更新工作区');await close();
    const expected=structuredClone(imported);
    const target=expected.schema.recordTypes.find(t=>t.label===typeName);
    target.version=2;target.fields.splice(1,1);target.fields[1].label='校对进度';
    const changed=expected.records.find(r=>r.typeId===target.id);
    changed.schemaVersion=2;changed.revision=(changed.revision??0)+1;
    delete changed.fields.pages;changed.mailuoFieldSources.fields=[];
    assert.deepEqual(await download('移除页数'),expected);
  });
  await step('撤销类型迁移，恢复字段和关联的文献',()=>history('撤销',{title:'类型迁移',workspace:imported}));

  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const items=page.getByRole('region',{name:'「'+layer+'」的节点和关系'});
  const expand=async()=>{
    if(!await items.isVisible())await button('展开「'+layer+'」的内容').click();
    await items.waitFor();
  };
  async function search(label,value){
    const field=editor.getByRole('searchbox',{name:'搜索'+label,exact:true});
    await field.click();await field.fill(value);await field.press('Enter');
  }
  await step('新建观测练习图层，准备引用导入的对象',async()=>{
    await button('新建图层').click();
    await editor.getByLabel('新图层名称',{exact:true}).fill(layer);
    await button('添加图层',editor).click();await button('选择「'+layer+'」').waitFor();
    await expand();await items.getByText('没有节点').waitFor();
  });
  for(const [i,name] of [book,person].entries())await step('添加节点显示 · '+name,async()=>{
    await search('引用已有对象',name);
    await button('添加节点显示',editor).click();
    await items.getByText('节点 · '+(i+1)).waitFor();
    await button(name,items).waitFor();
  });
  await step('引用导入的史料关联，为事项和关联对象分别选择显示',async()=>{
    await search('引用已有关系',book);
    for(const [role,name] of [['事项',book],['关联对象',person]]){
      const control=editor.getByRole('combobox',{name:role+' · '+name,exact:true});
      await select(control,layer+' · '+name);
    }
    await button('添加关系显示',editor).click();
    await items.getByText('关系 · 1').waitFor();
    await close();
  });
  const inspectRelation=async()=>{
    await expand();
    await items.getByRole('button',{name:/史料关联/}).click();
    const details=page.getByRole('region',{name:'选中关系',exact:true});
    for(const text of [book,person,source,'模拟观测记录'])await details.getByText(text,{exact:true}).waitFor();
  };
  await step('从图层查阅关系详情，核对参与者、关系说明和来源',inspectRelation);
  await step('下载图层副本，核对显示分支指向同一批导入的记录与关系',async()=>{
    const saved=await download('添加显示后'),config=display(saved);
    for(const section of ['records','relations','sources','schema'])assert.deepEqual(saved[section],imported[section]);
    const id=config.layers.find(l=>l.name===layer).id;
    const nodes=config.nodeDisplays.filter(d=>d.layerId===id);
    const lines=config.relationDisplays.filter(d=>d.layerId===id);
    const link=imported.relations.find(r=>r.fields.name==='模拟观测记录');
    assert.equal(nodes.length,2);assert.equal(lines.length,1);
    assert.equal(lines[0].relationId,link.id);assert.equal(lines[0].branches.length,2);
    for(const [role,[recordId]] of Object.entries(link.roles)){
      const branch=lines[0].branches.find(b=>b.role===role);
      assert.equal(branch.participantId,recordId);
      assert.equal(branch.nodeDisplayId,nodes.find(d=>d.entityId===recordId).id);
    }
    assert.deepEqual(await readFile(file),bytes);
    assert.deepEqual(await readFile(practice),bytes);
  });
  await step('返回首页，保留刚才的工作区',async()=>{
    await button('返回工作区首页').click();
    await button('返回首页',page.getByRole('dialog',{name:'未保存的修改'})).click();
    await button('新建项目').waitFor();
  });
  await openProject(join(dir,'添加显示后.mlproj'));
  await step('重开后检查观测簿页数、校对状态和依据文献',async()=>{
    await expand();await button(book,items).click();
    const reader=page.getByRole('region',{name:'记录内容'});
    for(const text of ['12','已校',source+' · 无网址','依据字段：页数'])await reader.getByText(text,{exact:true}).waitFor();
  });
  await step('重开后复查导入的关系、参与者和观测日志',inspectRelation);
}
