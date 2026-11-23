'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const relationId='test:note-relation';
const recordId='test:editable-note';
const sourceId='test:note-source';
const relationType='history.rel.associated_with';
const relation={id:relationId,typeId:relationType,schemaVersion:1,roles:{source:[recordId],target:['pendulum']},
  fields:{description:'实例导入关系',source_ids:[sourceId],status:'inference'}};
const source={id:sourceId,title:'编辑验收定位',archive_id:'TEST-EDITOR-1'};

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const jsonFile=(name,payload)=>({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(payload))});
  async function archive(page){
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
    const item=await download;
    return fs.readFileSync(await item.path());
  }
  async function exportEntities(page){
    const files=decodeZip(await archive(page));
    return Object.fromEntries(['records','relations','sources','schema'].map(key=>[key,JSON.parse(files[key+'.json'])]));
  }
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    await page.goto(new URL('?pack=history-seed&renderer=2d',base).href);
    await page.getByRole('button',{name:'类型',exact:true}).click();
    const schemaFile=page.getByLabel('选择 JSON Schema 文件',{exact:true});
    await schemaFile.setInputFiles(jsonFile('unsupported.json',{
      type:'object',properties:{name:{type:'string',pattern:'^a'}},
    }));
    await page.getByRole('alert').filter({hasText:/name.*pattern/}).waitFor();
    assert.equal(await page.getByRole('button',{name:'发布导入类型',exact:true}).count(),0);
    await schemaFile.setInputFiles(jsonFile('note.json',{
      type:'object',title:'编辑验收记录',additionalProperties:false,required:['name','tier'],
      properties:{name:{type:'string',title:'验收名称'},tier:{type:'string',enum:['macro','micro'],default:'macro'}},
    }));
    await page.getByRole('button',{name:'发布导入类型',exact:true}).click();
    const typeId=await page.getByRole('combobox',{name:/^记录类型/}).inputValue();
    assert.match(typeId,/^record\.[a-f0-9-]+$/);
    const record={id:recordId,typeId,schemaVersion:1,fields:{name:'独立编辑验证笔记',tier:'macro'}};
    const original=await exportEntities(page),seed=original.records.find(item=>item.id==='pendulum');
    assert.ok(seed);const importedTarget={...seed,fields:{...seed.fields,name:'导入摆节点'}};
    await page.getByText('导入实例 JSON',{exact:true}).click();
    const instances=page.getByLabel('实例 JSON 文件',{exact:true});
    const bad={...relation,roles:{...relation.roles,target:['absent:missing']}};
    await instances.setInputFiles(jsonFile('failed.json',{records:[record,importedTarget],relations:[bad],sources:[source]}));
    await page.getByRole('alert').filter({hasText:/absent:missing/}).waitFor();
    assert.equal(await page.getByRole('button',{name:'确认导入实例',exact:true}).count(),0);
    const rejected=await exportEntities(page);
    assert.ok(!rejected.records.some(item=>item.fields.name===record.fields.name||item.fields.name==='导入摆节点'));
    assert.ok(!rejected.relations.some(item=>item.fields.description===relation.fields.description));
    assert.ok(!rejected.sources.some(item=>item.title===source.title));
    await instances.setInputFiles(jsonFile('valid.json',{records:[record,importedTarget],relations:[relation],sources:[source]}));
    await page.getByRole('button',{name:'确认导入实例',exact:true}).click();
    await page.getByRole('status').filter({hasText:'实例已导入'}).waitFor();
    const imported=await exportEntities(page);
    const newRecord=imported.records.find(item=>item.fields.name===record.fields.name);
    const newTarget=imported.records.find(item=>item.fields.name==='导入摆节点');
    const newSource=imported.sources.find(item=>item.title===source.title);
    const newRelation=imported.relations.find(item=>item.fields.description===relation.fields.description);
    assert.ok(newRecord&&newTarget&&newSource&&newRelation);
    assert.notEqual(newRecord.id,recordId);assert.notEqual(newTarget.id,'pendulum');
    assert.notEqual(newSource.id,sourceId);assert.notEqual(newRelation.id,relationId);
    assert.deepEqual(newRelation.roles,{source:[newRecord.id],target:[newTarget.id]});
    assert.deepEqual(newRelation.fields.source_ids,[newSource.id]);

    await page.getByRole('button',{name:'来源',exact:true}).click();
    await page.getByText(source.title,{exact:true}).click();
    await page.getByRole('button',{name:'编辑此来源',exact:true}).click();
    await page.getByLabel('链接或档案定位',{exact:true}).fill('TEST-EDITOR-2');
    await page.getByRole('button',{name:'保存来源',exact:true}).click();
    await page.getByLabel('来源标题',{exact:true}).fill('新登记的来源');
    await page.getByLabel('链接或档案定位',{exact:true}).fill('TEST-EDITOR-3');
    await page.getByRole('button',{name:'保存来源',exact:true}).click();
    await page.getByRole('button',{name:'记录',exact:true}).click();
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill(record.fields.name);
    await page.getByRole('button',{name:record.fields.name,exact:true}).click();
    await page.getByRole('button',{name:'载入当前节点',exact:true}).click();
    await page.getByLabel('验收名称').fill('已修改的验证笔记');
    await page.getByRole('button',{name:'更新当前记录',exact:true}).click();
    await page.getByRole('button',{name:'关系',exact:true}).click();
    await page.getByRole('combobox',{name:/^现有关系/}).selectOption(newRelation.id);
    await page.locator('#field-description').fill('已修改的关系说明');
    await page.getByRole('button',{name:'保存关系',exact:true}).click();
    const updated=await exportEntities(page);
    assert.equal(updated.records.find(item=>item.id===newRecord.id).fields.name,'已修改的验证笔记');
    assert.equal(updated.sources.find(item=>item.id===newSource.id).archive_id,'TEST-EDITOR-2');
    assert.match(updated.sources.find(item=>item.title==='新登记的来源').id,/^source:[a-f0-9-]+$/);
    const edited=updated.relations.find(item=>item.id===newRelation.id);
    assert.deepEqual(edited.roles,{source:[newRecord.id],target:[newTarget.id]});
    assert.deepEqual(edited.fields.source_ids,[newSource.id]);
    assert.equal(edited.fields.description,'已修改的关系说明');
    await page.getByRole('button',{name:'撤销',exact:true}).click();
    assert.equal((await exportEntities(page)).relations.find(item=>item.id===newRelation.id).fields.description,relation.fields.description);
    await page.getByRole('button',{name:'重做',exact:true}).click();

    await page.getByRole('button',{name:'类型',exact:true}).click();
    await page.getByText('自定义关系类型',{exact:true}).click();
    await page.getByLabel('关系类型名称',{exact:true}).fill('验收协作');
    await page.getByRole('button',{name:'添加角色',exact:true}).click();
    await page.getByLabel('角色 3 名称',{exact:true}).fill('参与者');
    await page.getByRole('button',{name:'添加关系字段',exact:true}).click();
    const relationFields=page.getByRole('group',{name:'关系字段',exact:true});
    await relationFields.getByLabel('字段 1 名称',{exact:true}).fill('出处');
    await relationFields.getByRole('combobox',{name:/^字段 1 类型/}).selectOption('source-reference');
    await page.getByRole('button',{name:'添加关系字段',exact:true}).click();
    await relationFields.getByLabel('字段 2 名称',{exact:true}).fill('卷页');
    await relationFields.getByRole('combobox',{name:/^字段 2 类型/}).selectOption('text');
    await page.getByRole('button',{name:'发布关系类型',exact:true}).click();
    await page.getByRole('combobox',{name:/^选择起点记录/}).selectOption(newRecord.id);
    await page.getByRole('region',{name:'起点参与者',exact:true}).getByText('已修改的验证笔记',{exact:true}).waitFor();
    await page.getByRole('combobox',{name:/^选择终点记录/}).selectOption('pendulum');
    await page.getByRole('combobox',{name:/^选择参与者记录/}).selectOption('craft');
    await page.getByRole('combobox',{name:/^出处/}).selectOption(newSource.id);
    await page.getByLabel('卷页',{exact:true}).fill('第 42 页，第三段');
    await page.getByRole('button',{name:'建立关系',exact:true}).click();
    const complete=await exportEntities(page);
    const custom=complete.schema.relationTypes.find(item=>item.label==='验收协作');
    assert.match(custom.id,/^relation\.[a-f0-9-]+$/);
    const participant=Object.entries(custom.roles).find(([,rule])=>rule.label==='参与者')[0];
    assert.match(participant,/^role\.[a-f0-9-]+$/);
    const fields=Object.fromEntries(custom.fields.map(field=>[field.label,field.id]));
    assert.ok(Object.values(fields).every(id=>id.startsWith('field.')));
    const created=complete.relations.find(item=>item.typeId===custom.id);
    assert.deepEqual(created.roles,{source:[newRecord.id],target:['pendulum'],[participant]:['craft']});
    assert.deepEqual(created.fields,{[fields.出处]:newSource.id,[fields.卷页]:'第 42 页，第三段'});

    const bytes=await archive(page);
    const restored=await browser.newPage();
    await restored.goto(new URL('?renderer=2d',base).href);
    await restored.locator('input[type=file][accept=".json,.zip"]').setInputFiles({
      name:'edited.zip',mimeType:'application/zip',buffer:bytes,
    });
    await restored.getByRole('status').filter({hasText:'已导入'}).waitFor();
    assert.deepEqual(await exportEntities(restored),complete);
    console.log('PASS Schema preview, atomic instance import, record/source/relation edits, history and ZIP recovery');
  }finally{
    await browser.close();
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
