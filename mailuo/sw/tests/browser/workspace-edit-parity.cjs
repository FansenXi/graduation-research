'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const targets=['sample:first','sample:second','sample:third'];
const source={id:'source:report',title:'检测记录',archive_id:'档案-01'};
const recordFields=[
  {id:'name',label:'样本名称',dataType:'string',required:true},
  {id:'notes',label:'备注',dataType:'array'},
  {id:'comment',label:'说明文字',dataType:'text'},
  {id:'count',label:'计数',dataType:'number'},
  {id:'verified',label:'已核验',dataType:'boolean'},
  {id:'summary',label:'摘要',dataType:'text'},
  {id:'missing',label:'备用字段',dataType:'text'},
];
const relationFields=[
  {id:'description',label:'说明',dataType:'text'},
  {id:'citation',label:'来源编号',dataType:'source-reference'},
  {id:'quote',label:'摘录',dataType:'text'},
];
const relation={
  id:'relation:test',typeId:'parity.testing',schemaVersion:1,
  roles:{sample:[targets[0]],reference:[targets[1]],witnesses:[]},
  fields:{description:'初次检测',quote:null},
};
const base={
  format:'mailuo-workspace',formatVersion:'0.5.1',id:'parity.workspace',
  schema:{
    recordTypes:[{id:'parity.sample',version:1,label:'样本',fields:recordFields}],
    relationTypes:[{id:'parity.testing',version:1,label:'检测关联',roles:{sample:{min:1,max:1},reference:{min:1,max:2},auditor:{min:0},witnesses:{min:0}},fields:relationFields}],
  },
  records:targets.map((id,index)=>({id,typeId:'parity.sample',schemaVersion:1,
    fields:{name:'样本 '+(index+1),...(index===0?{notes:[],comment:null,count:null,verified:null,summary:''}:index===1?{notes:null}:{})},
  })),
  relations:[relation],sources:[source],contexts:[],
  views:[{id:'parity-view',positions:{'sample:first':{x:0,y:0},'sample:second':{x:100,y:0},'sample:third':{x:100,y:100}}}],
};
const updatedSource={...source,title:'复核后的检测记录'};
const updatedRecord={...base.records[0],fields:{...base.records[0].fields,name:'已复核样本'}};
const updatedRelation={...relation,
  roles:{...relation.roles,reference:[targets[2],targets[1]]},
  fields:{...relation.fields,description:'复核检测',citation:source.id},
};
const operations=[
  {type:'record.upsert',expectedRevision:0,value:updatedRecord},
  {type:'relation.upsert',expectedRevision:0,value:updatedRelation},
  {type:'source.upsert',value:updatedSource},
];

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'mailuo-editor-parity-'));
  try{
    const write=(name,value)=>{
      const filename=path.join(directory,name);
      fs.writeFileSync(filename,JSON.stringify(value));
      return filename;
    };
    const input=write('base.json',base),edits=write('edits.json',operations),output=path.join(directory,'edited.json');
    const cli=(mode,...options)=>JSON.parse(execFileSync(process.execPath,[
      path.resolve(__dirname,'../../tools/workspace-edit.mjs'),mode,'--workspace',input,'--operations',edits,...options,
    ],{encoding:'utf8'}));
    const preview=cli('preview');
    assert.ok(preview.ok&&!fs.existsSync(output));
    assert.deepEqual(cli('apply','--output',output).changes,preview.changes);
    const headless=JSON.parse(fs.readFileSync(output,'utf8'));
    assert.deepEqual(JSON.parse(fs.readFileSync(input,'utf8')),base);

    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    await page.goto(new URL('?renderer=2d',process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/').href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(input);
    await page.getByRole('status').filter({hasText:'已导入 3 条对象记录'}).waitFor();
    const selectMode=async name=>page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name,exact:true}).click();
    const updated=()=>page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    await selectMode('记录');
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill('样本 1');
    await page.getByRole('button',{name:'样本 1',exact:true}).click();
    await page.getByRole('button',{name:'载入当前节点',exact:true}).click();
    await page.getByLabel(/样本名称/).fill(updatedRecord.fields.name);
    await page.getByRole('button',{name:'更新当前记录',exact:true}).click();
    await updated();
    await selectMode('关系');
    await page.getByRole('combobox',{name:/^现有关系/}).selectOption(relation.id);
    const chosen=await page.getByRole('region',{name:'reference参与者'}).getByRole('button',{name:/^移除reference/}).all();
    for(const option of chosen.reverse())await option.click();
    for(const id of updatedRelation.roles.reference)await page.getByRole('combobox',{name:/^选择reference记录/}).selectOption(id);
    await page.locator('#field-description').fill(updatedRelation.fields.description);
    await page.locator('#field-citation').selectOption(source.id);
    await page.getByRole('button',{name:'保存关系',exact:true}).click();
    await updated();
    await selectMode('来源');
    await page.getByText(source.title,{exact:true}).click();
    await page.getByRole('button',{name:'编辑此来源',exact:true}).click();
    await page.getByLabel('来源标题',{exact:true}).fill(updatedSource.title);
    await page.getByRole('button',{name:'保存来源',exact:true}).click();
    await updated();
    const exportArchive=async()=>{
      const download=page.waitForEvent('download');
      await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
      return decodeZip(fs.readFileSync(await (await download).path()));
    };
    const files=await exportArchive();
    assert.equal(JSON.parse(files['manifest.json']).packId,headless.id);
    for(const key of ['schema','records','relations','sources','views']){
      assert.deepEqual(JSON.parse(files[key+'.json']),headless[key],key);
    }
    assert.deepEqual(headless.views,base.views);
    assert.deepEqual(headless.records[0].fields,updatedRecord.fields);
    assert.equal(Object.hasOwn(headless.records[0].fields,'missing'),false);
    assert.deepEqual(headless.relations[0].roles.witnesses,[]);
    assert.equal(Object.hasOwn(headless.relations[0].roles,'auditor'),false);
    assert.equal(headless.relations[0].fields.quote,null);
    const record=headless.records[0],edge=headless.relations[0];
    const textOperations=[
      {type:'record.upsert',expectedRevision:record.revision,value:{...record,fields:{...record.fields,comment:'null'}}},
      {type:'relation.upsert',expectedRevision:edge.revision,value:{...edge,fields:{...edge.fields,quote:'null'}}},
    ];
    const textOutput=path.join(directory,'edited-literal-text.json');
    execFileSync(process.execPath,[path.resolve(__dirname,'../../tools/workspace-edit.mjs'),'apply',
      '--workspace',output,'--operations',write('text-edits.json',textOperations),'--output',textOutput]);
    const textExpected=JSON.parse(fs.readFileSync(textOutput,'utf8'));
    await selectMode('记录');
    await page.getByRole('button',{name:'载入当前节点',exact:true}).click();
    assert.equal(await page.locator('#field-comment').inputValue(),'');
    await page.locator('#field-comment').fill('null');
    await page.getByRole('button',{name:'更新当前记录',exact:true}).click();
    await updated();
    await selectMode('关系');
    await page.getByRole('combobox',{name:/^现有关系/}).selectOption(relation.id);
    assert.equal(await page.locator('#field-quote').inputValue(),'');
    await page.locator('#field-quote').fill('null');
    await page.getByRole('button',{name:'保存关系',exact:true}).click();
    await updated();
    const textArchive=await exportArchive();
    for(const key of ['schema','records','relations','sources','views']){
      assert.deepEqual(JSON.parse(textArchive[key+'.json']),textExpected[key],key);
    }
    console.log('PASS GUI/CLI graph edits agree; untouched blank fields, literal null text, and authored view verified');
  }finally{
    await browser.close();
    for(const name of fs.readdirSync(directory))fs.unlinkSync(path.join(directory,name));
    fs.rmdirSync(directory);
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
