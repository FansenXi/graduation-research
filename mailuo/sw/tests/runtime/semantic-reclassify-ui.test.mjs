import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

const bundle=await build({bundle:true,platform:'browser',write:false,format:'iife',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'},stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {SemanticEditor} from './apps/web-react/src/SemanticEditor.tsx';
const fields=[{id:'description',label:'说明',dataType:'text'},{id:'source_id',label:'来源',dataType:'source-reference'},{id:'sources',label:'更多来源',dataType:'source-reference-list'}];
const base={id:'old',version:1,label:'原类型',roles:{source:{min:1,max:1,label:'起点'},target:{min:1,max:1,label:'终点'}},fields};
const types=[base,{...base,id:'new',version:2,label:'兼容类型'},{...base,id:'bad',label:'不兼容',roles:{...base.roles,target:{min:0,max:1}}}];
const item={id:'semantic:1',relationTypeId:'old',schemaVersion:1,roles:{source:['b'],target:['a']},fields:{description:'原说明',source_id:'source:field',sources:['source:list']},sourceIds:['source:field','source:list','source:independent']};
const relation={id:'r',typeId:'old',schemaVersion:1,roles:item.roles,fields:{}};
const root=createRoot(document.getElementById('app'));
window.mount=()=>root.render(<SemanticEditor draft={{relation,item,pair:['a','b']}} layers={[]} types={types}
 snapshot={{records:new Map([['a',{id:'a',typeId:'person'}],['b',{id:'b',typeId:'person'}]])}} name={id=>id}
 fieldInput={(field,value,change)=><label>{field.label}<input value={value} onChange={e=>change(e.target.value)}/></label>}
 parseFields={(_fields,values,original)=>({...original,...values,...(values.sources!==undefined?{sources:JSON.parse(values.sources)}:{})})} onSave={async(value,publish)=>{window.saved={value,publish}}} onCancel={()=>{window.cancelled=true}} />);
`}});

async function mount(t){
  const browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setContent('<div id="app"></div>');
  await page.evaluate(()=>{if(!crypto.randomUUID)crypto.randomUUID=()=> 'test-uuid';});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(()=>window.mount());
  return page;
}

test('changing a semantic type preserves the draft, direction and sources',async t=>{
  const page=await mount(t);
  await page.getByLabel('说明',{exact:true}).fill('编辑后的说明');
  await page.getByLabel('更改类型').check();
  const select=page.getByLabel('更改为');
  assert.deepEqual(await select.locator('option').allTextContents(),['选择类型','兼容类型','＋ 新建同结构类型']);
  await select.selectOption('new');
  await page.getByLabel('更改类型').uncheck();await page.getByLabel('更改类型').check();
  assert.equal(await page.getByLabel('说明',{exact:true}).inputValue(),'编辑后的说明');
  await page.getByRole('button',{name:'保存更改'}).click();
  await page.waitForFunction(()=>window.saved);
  const {value,publish}=await page.evaluate(()=>window.saved);
  assert.equal(publish,undefined);assert.equal(value.id,'semantic:1');assert.equal(value.relationTypeId,'new');assert.equal(value.schemaVersion,2);
  assert.deepEqual(value.roles,{source:['b'],target:['a']});assert.equal(value.fields.description,'编辑后的说明');
  assert.deepEqual(value.sourceIds,['source:field','source:list','source:independent']);
});

test('new name creates a compatible type and cancel protects the draft',async t=>{
  const page=await mount(t);
  await page.getByLabel('更改类型').check();await page.getByLabel('更改为').selectOption({label:'＋ 新建同结构类型'});await page.getByLabel('新类型名称（仅用于此语义）').fill('新关系');
  await page.getByRole('button',{name:'取消'}).click();assert.equal(await page.getByText('放弃未保存的更改？').count(),1);
  await page.getByRole('button',{name:'继续编辑'}).click();
  await page.getByLabel('来源',{exact:true}).fill('');
  await page.getByRole('button',{name:'保存更改'}).click();await page.waitForFunction(()=>window.saved);
  const {value,publish}=await page.evaluate(()=>window.saved);
  assert.equal(publish.label,'新关系');assert.equal(value.relationTypeId,publish.id);assert.equal(value.fields.source_id,'');
  assert.deepEqual(value.sourceIds,['source:independent']);assert.deepEqual(value.roles,{source:['b'],target:['a']});
});

test('editing a source list removes old field sources while retaining independent sources',async t=>{
  const page=await mount(t);
  await page.getByLabel('更多来源').fill('[]');await page.getByLabel('更改类型').check();await page.getByLabel('更改为').selectOption('new');
  await page.getByRole('button',{name:'保存更改'}).click();await page.waitForFunction(()=>window.saved);
  const {value}=await page.evaluate(()=>window.saved);assert.deepEqual(value.fields.sources,[]);assert.deepEqual(value.sourceIds,['source:independent']);
});

test('ordinary editing keeps the original type',async t=>{
  const page=await mount(t);
  await page.getByLabel('说明',{exact:true}).fill('只编辑说明');await page.getByRole('button',{name:'保存更改'}).click();await page.waitForFunction(()=>window.saved);
  const {value,publish}=await page.evaluate(()=>window.saved);assert.equal(value.relationTypeId,'old');assert.equal(value.fields.description,'只编辑说明');
  assert.deepEqual(value.sourceIds,['source:independent']);assert.equal(publish,undefined);
});

test('renaming a semantic publishes a compatible type and preserves identity and sources',async t=>{
  const page=await mount(t);
  await page.getByLabel('语义名称').fill('新的名称');
  await page.getByRole('button',{name:'取消'}).click();
  assert.equal(await page.getByText('放弃未保存的更改？').count(),1);
  await page.getByRole('button',{name:'继续编辑'}).click();
  await page.getByRole('button',{name:'保存更改'}).click();await page.waitForFunction(()=>window.saved);
  const {value,publish}=await page.evaluate(()=>window.saved);
  assert.equal(publish.label,'新的名称');assert.equal(value.relationTypeId,publish.id);assert.equal(value.id,'semantic:1');
  assert.deepEqual(value.roles,{source:['b'],target:['a']});assert.deepEqual(value.sourceIds,['source:field','source:list','source:independent']);
});

test('renaming reuses a compatible same-name type and reports incompatible conflicts',async t=>{
  const page=await mount(t);
  await page.getByLabel('语义名称').fill('不兼容');
  await page.getByRole('button',{name:'保存更改'}).click();
  await page.getByRole('alert').filter({hasText:'已有同名关系类型'}).waitFor();
  assert.equal(await page.evaluate(()=>window.saved),undefined);
  await page.getByLabel('语义名称').fill('兼容类型');
  await page.getByRole('button',{name:'保存更改'}).click();await page.waitForFunction(()=>window.saved);
  const {value,publish}=await page.evaluate(()=>window.saved);
  assert.equal(value.relationTypeId,'new');assert.equal(value.schemaVersion,2);assert.equal(publish,undefined);
});


test('switching to type selection does not silently discard a changed name',async t=>{
  const page=await mount(t);
  await page.getByLabel('语义名称').fill('新名称');
  await page.getByLabel('更改类型').check();await page.getByLabel('更改为').selectOption('new');
  await page.getByRole('button',{name:'保存更改'}).click();
  await page.getByRole('alert').filter({hasText:'请取消更改类型以保存名称'}).waitFor();
  assert.equal(await page.evaluate(()=>window.saved),undefined);
  await page.getByLabel('更改类型').uncheck();
  assert.equal(await page.getByLabel('语义名称').inputValue(),'新名称');
});
