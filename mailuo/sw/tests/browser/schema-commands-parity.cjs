const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const person={id:'person',version:1,label:'人物',fields:[
  {id:'name',dataType:'string',label:'名称',required:true},
  {id:'note',dataType:'text',label:'备注',required:false},
]};
const base={format:'mailuo-workspace',formatVersion:'0.5.1',id:'schema-parity',
  schema:{recordTypes:[person],relationTypes:[{id:'link',version:1,roles:{from:{min:1},to:{min:1}},fields:[]}]},
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲',note:null},revision:2},
    {id:'b',typeId:'person',schemaVersion:1,fields:{name:'乙'},revision:1}],
  relations:[{id:'r',typeId:'link',schemaVersion:1,roles:{from:['a'],to:['b']},fields:{}}],
  sources:[],views:[{id:'v',positions:{a:{x:1,y:2},b:{x:10,y:20}}}],contexts:[],
};

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const tempBase=fs.realpathSync(os.tmpdir());
  const directory=fs.mkdtempSync(path.join(tempBase,'mailuo-schema-parity-'));
  const resolved=fs.realpathSync(directory);
  assert.equal(path.dirname(resolved),tempBase);
  assert.ok(path.basename(resolved).startsWith('mailuo-schema-parity-'));
  try{
    const input=path.join(directory,'base.json'),edits=path.join(directory,'operations.json'),output=path.join(directory,'result.json');
    fs.writeFileSync(input,JSON.stringify(base));
    const cli=(mode,...options)=>JSON.parse(execFileSync(process.execPath,[path.resolve(__dirname,'../../tools/workspace-edit.mjs'),
      mode,'--workspace',input,'--operations',edits,...options],{encoding:'utf8'}));
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    await page.goto(new URL('?renderer=2d',process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/').href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(input);
    await page.getByRole('status').filter({hasText:'已导入 2 条对象记录'}).waitFor();
    await page.getByRole('button',{name:'类型',exact:true}).click();
    await page.getByRole('combobox',{name:/^记录类型操作/}).selectOption({label:'修改「人物」'});
    await page.getByLabel('字段 1 名称',{exact:true}).fill('姓名');
    await page.getByRole('button',{name:'添加记录字段',exact:true}).click();
    await page.getByLabel('字段 3 名称',{exact:true}).fill('有效');
    await page.getByRole('combobox',{name:/^字段 3 类型/}).selectOption('boolean');
    await page.getByRole('group',{name:'字段 3',exact:true}).getByRole('checkbox',{name:'必填'}).check();
    await page.getByRole('combobox',{name:/^为旧记录填写「有效」默认值/}).selectOption('false');
    await page.getByRole('button',{name:'执行类型迁移',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    async function exported(){
      const download=page.waitForEvent('download');
      await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
      return decodeZip(fs.readFileSync(await (await download).path()));
    }
    const migrated=JSON.parse((await exported())['schema.json']).recordTypes[0];
    const field=migrated.fields.find(item=>item.label==='有效');
    assert.match(field.id,/^field\.[a-f0-9-]+$/);
    const next={...person,version:2,fields:[{...person.fields[0],label:'姓名'},person.fields[1],
      {id:field.id,dataType:'boolean',label:'有效',required:true}]};
    const operations=[{type:'schema.migrate',value:{next,drop:[],defaults:{[field.id]:false}}}];
    fs.writeFileSync(edits,JSON.stringify(operations));
    const preview=cli('preview');
    assert.deepEqual(preview.changes.map(({kind,id})=>[kind,id]),[['record-type','person'],['record','a'],['record','b']]);
    assert.deepEqual(cli('apply','--output',output).changes,preview.changes);
    const expected=JSON.parse(fs.readFileSync(output,'utf8'));
    async function compare(current){
      const files=await exported();
      for(const key of ['schema','records','relations','sources','views'])assert.deepEqual(JSON.parse(files[key+'.json']),current[key],key);
    }
    await compare(expected);
    await page.getByRole('button',{name:'撤销',exact:true}).click();
    await compare(base);
    await page.getByRole('button',{name:'重做',exact:true}).click();
    await compare(expected);
    await page.getByRole('button',{name:'来源',exact:true}).click();
    await page.getByText('批量导入来源',{exact:true}).click();
    const source={id:'source:new',title:'来源',uri:'archive:1'};
    const sourceInput=page.getByLabel('来源 JSONL',{exact:true});
    await sourceInput.fill(JSON.stringify(source)+'\n'+JSON.stringify(source));
    await page.getByRole('button',{name:'导入来源',exact:true}).click();
    await page.getByRole('status').filter({hasText:'第 2 行来源 ID 已存在'}).waitFor();
    await compare(expected);
    await sourceInput.fill(JSON.stringify(source));
    await page.getByRole('button',{name:'导入来源',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    const withSource=await exported();
    assert.deepEqual(JSON.parse(withSource['sources.json']),[{...source,reviewStatus:'unverified'}]);
    assert.equal(fs.readFileSync(input,'utf8'),JSON.stringify(base));
    console.log('PASS GUI/CLI schema migration, undo/redo and atomic source import');
  }finally{
    await browser.close();
    for(const entry of fs.readdirSync(resolved)){
      const file=path.resolve(resolved,entry);
      assert.ok(file.startsWith(resolved+path.sep));
      fs.unlinkSync(file);
    }
    fs.rmdirSync(resolved);
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
