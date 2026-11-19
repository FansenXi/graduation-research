import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {importWorkspaceJson} from '../../dist/package-io/src/index.js';
import {executeGraphBatch,prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const record=(id,name)=>({id,typeId:'person',schemaVersion:1,fields:{name},revision:1});
const base={
  format:'mailuo-workspace',formatVersion:'0.5.1',id:'workspace:shared-test',
  schema:{
    recordTypes:[{id:'person',version:1,label:'人物',fields:[
      {id:'name',label:'名称',dataType:'string',required:true},{id:'note',dataType:'text'},
    ]}],
    relationTypes:[{id:'letter',version:1,label:'通信',
      roles:{sender:{min:1,max:1},recipient:{min:1,max:2}},
      fields:[{id:'description',dataType:'text'},{id:'source_id',dataType:'source-reference'},{id:'evidence',dataType:'array'}]}],
  },
  records:[record('a','甲'),record('b','乙'),{...record('c','丙'),fields:{name:'丙',note:null}}],
  relations:[{id:'r',typeId:'letter',schemaVersion:1,roles:{sender:['a'],recipient:['b']},
    fields:{description:'原说明',source_id:'src:1',evidence:[]},revision:1}],
  sources:[{id:'src:1',title:'来源一',uri:'catalogue:old',reviewStatus:'unverified'}],
  views:[{id:'view:1',positions:{a:{x:1,y:2}},optional:null,hidden:[]}],
  contexts:[],contextVersions:[],extension:{value:null,values:[],nested:{kept:true}},
};
const operations=[
  {type:'record.upsert',expectedRevision:1,value:{...record('a','甲改')}},
  {type:'source.upsert',value:{id:'src:1',title:'来源一',uri:'catalogue:new',reviewStatus:'unverified'}},
  {type:'relation.upsert',expectedRevision:1,value:{...base.relations[0],
    roles:{sender:['a'],recipient:['b','c']},
    fields:{description:'新说明',source_id:'src:1',evidence:[{sourceId:'src:1',locator:'p.7'}]}}},
];

const original=structuredClone(base);
const prepared=prepareWorkspaceBatch(base,operations);
assert.deepEqual(base,original,'preparing is read-only');
assert.deepEqual(prepared.changes.map(({kind,id})=>[kind,id]),[['record','a'],['source','src:1'],['relation','r']]);
assert.equal(prepared.changes[0].before.value.fields.name,'甲');
assert.equal(prepared.changes[0].after.value.fields.name,'甲改');
assert.deepEqual(prepared.workspace.views,base.views);
assert.deepEqual(prepared.workspace.contexts,[]);
assert.deepEqual(prepared.workspace.contextVersions,[]);
assert.deepEqual(prepared.workspace.extension,base.extension);
assert.deepEqual(prepared.workspace.schema,base.schema);
assert.deepEqual(prepared.workspace.records[2],base.records[2],'other records retain null values');

const gui=importWorkspaceJson(JSON.stringify(base),'test').editor;
for(const op of operations)executeGraphBatch(gui,[op]);
const guiSnapshot=gui.snapshot;
assert.deepEqual([...guiSnapshot.records.values()],prepared.workspace.records);
assert.deepEqual([...guiSnapshot.relations.values()],prepared.workspace.relations);
assert.deepEqual([...guiSnapshot.sources.values()],prepared.workspace.sources);
assert.equal(gui.canUndo,true,'calling the shared function preserves the GUI editor history');
assert.equal(gui.undo(),true);
assert.deepEqual(gui.snapshot.relations.get('r'),base.relations[0]);

const withoutView=structuredClone(base);
delete withoutView.views;
delete withoutView.contexts;
const noViewResult=prepareWorkspaceBatch(withoutView,[operations[0]]).workspace;
assert.equal(Object.hasOwn(noViewResult,'views'),false);
assert.equal(Object.hasOwn(noViewResult,'contexts'),false);
assert.deepEqual(noViewResult.contextVersions,[]);
const added=prepareWorkspaceBatch(base,[{type:'record.upsert',expectedRevision:0,value:record('d','丁')}]);
assert.deepEqual(added.changes[0].before,{present:false});
assert.equal(added.changes[0].after.value.id,'d');
assert.deepEqual(prepareWorkspaceBatch(base,[{type:'source.upsert',value:base.sources[0]}]).changes,[]);
const withEmptyValues=prepareWorkspaceBatch(base,[{type:'source.upsert',value:{...base.sources[0],note:null,locators:[]}}]);
assert.equal(Object.hasOwn(withEmptyValues.changes[0].before.value,'note'),false);
assert.equal(withEmptyValues.changes[0].after.value.note,null);
assert.deepEqual(withEmptyValues.changes[0].after.value.locators,[]);
const createdTogether=prepareWorkspaceBatch(base,[
  {type:'record.upsert',expectedRevision:0,value:record('d','丁')},
  {type:'source.upsert',value:{id:'src:2',title:'新来源'}},
  {type:'relation.upsert',expectedRevision:1,value:{...base.relations[0],
    roles:{sender:['a'],recipient:['b','d']},fields:{source_id:'src:2'}}},
]);
assert.deepEqual(createdTogether.workspace.relations[0].roles.recipient,['b','d']);
assert.equal(createdTogether.workspace.sources.some(source=>source.id==='src:2'),true);

const editor=importWorkspaceJson(JSON.stringify(base),'test').editor;
const before=editor.exportSession();
const badRelation={...operations[2],value:{...operations[2].value,roles:{sender:['a'],recipient:['missing']}}};
assert.throws(()=>executeGraphBatch(editor,[operations[0],badRelation]),/dangling ref missing/);
assert.deepEqual(editor.exportSession(),before,'a later invalid graph operation rolls back the batch and its history');
const missingSource={...operations[2],value:{...operations[2].value,
  fields:{...operations[2].value.fields,source_id:'src:missing'}}};
assert.throws(()=>executeGraphBatch(editor,[operations[0],missingSource]),/relation r: dangling source source_id: src:missing/);
assert.deepEqual(editor.exportSession(),before,'failed relation evidence leaves earlier operations and history intact');
assert.throws(()=>executeGraphBatch(editor,[operations[0],{type:'unrecognized',value:{id:'x'}}]),/not supported/);
assert.deepEqual(editor.exportSession(),before,'unknown operations fail before changing state');
assert.throws(()=>executeGraphBatch(editor,[{...operations[0],expectedRevison:1}]),/expectedRevison is not supported/);
assert.throws(()=>executeGraphBatch(editor,[{...operations[0],expectedRevision:null}]),/expectedRevision/);
assert.throws(()=>executeGraphBatch(editor,[{...operations[2],value:{...operations[2].value,roles:{sender:'a'}}}]),/must be an array/);
assert.throws(()=>executeGraphBatch(editor,[{...operations[2],value:{...operations[2].value,roles:{sender:['a'],recipient:['b','b']}}}]),/recipient 含重复记录/);
assert.throws(()=>executeGraphBatch(editor,[{...operations[0],expectedRevision:99}]),/stale record revision/);
assert.deepEqual(editor.exportSession(),before);

const fieldless=structuredClone(base);
delete fieldless.schema.relationTypes[0].fields;
fieldless.relations[0].fields={};
const fieldlessResult=prepareWorkspaceBatch(fieldless,[{
  ...operations[2],value:{...fieldless.relations[0],roles:operations[2].value.roles},
}]);
assert.deepEqual(fieldlessResult.workspace.relations[0].roles,operations[2].value.roles);
assert.equal(Object.hasOwn(fieldlessResult.workspace.schema.relationTypes[0],'fields'),false);

const workdir=fileURLToPath(new URL('../..',import.meta.url));
const command=join(workdir,'tools','workspace-edit.mjs');
const tempBase=await realpath(tmpdir());
const temp=await mkdtemp(join(tempBase,'mailuo-workspace-edit-'));
const resolvedTemp=await realpath(temp);
assert.equal(dirname(resolvedTemp),tempBase);
assert.ok(basename(resolvedTemp).startsWith('mailuo-workspace-edit-'));
const baseFile=join(temp,'base.json'),opsFile=join(temp,'ops.json'),outFile=join(temp,'out.json'),badFile=join(temp,'bad.json');
const cli=(...args)=>spawnSync(process.execPath,[command,...args],{cwd:workdir,encoding:'utf8'});
try{
  await writeFile(baseFile,JSON.stringify(base,null,2),'utf8');
  await writeFile(opsFile,JSON.stringify(operations),'utf8');
  await writeFile(badFile,JSON.stringify([operations[0],badRelation]),'utf8');
  const baseBytes=await readFile(baseFile,'utf8'),opsBytes=await readFile(opsFile,'utf8');
  const filesBefore=await readdir(temp);
  const preview=cli('preview','--workspace',baseFile,'--operations',opsFile);
  assert.equal(preview.status,0,preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout),{ok:true,changes:prepared.changes});
  assert.deepEqual(await readdir(temp),filesBefore,'preview creates no files');
  assert.equal(await readFile(baseFile,'utf8'),baseBytes);
  assert.equal(await readFile(opsFile,'utf8'),opsBytes);

  const apply=cli('apply','--workspace',baseFile,'--operations',opsFile,'--output',outFile);
  assert.equal(apply.status,0,apply.stderr);
  assert.deepEqual(JSON.parse(apply.stdout),{ok:true,output:resolve(outFile),changes:prepared.changes});
  assert.deepEqual(JSON.parse(await readFile(outFile,'utf8')),prepared.workspace);
  assert.equal(await readFile(baseFile,'utf8'),baseBytes);
  assert.equal((await readdir(temp)).some(name=>name.endsWith('.tmp')),false);

  const outputBytes=await readFile(outFile,'utf8');
  const collision=cli('apply','--workspace',baseFile,'--operations',opsFile,'--output',outFile);
  assert.notEqual(collision.status,0);
  assert.equal(await readFile(outFile,'utf8'),outputBytes,'existing output is not replaced');
  const inputCollision=cli('apply','--workspace',baseFile,'--operations',opsFile,'--output',baseFile);
  assert.notEqual(inputCollision.status,0);
  assert.equal(await readFile(baseFile,'utf8'),baseBytes,'input is not replaced');
  const invalidOutput=join(temp,'invalid-output.json');
  const invalid=cli('apply','--workspace',baseFile,'--operations',badFile,'--output',invalidOutput);
  assert.notEqual(invalid.status,0);
  assert.match(invalid.stderr,/dangling ref missing/);
  assert.equal((await readdir(temp)).includes('invalid-output.json'),false);
  assert.equal((await readdir(temp)).some(name=>name.endsWith('.tmp')),false);
  const badArgument=cli('preview','--workspace',baseFile,'--operations',opsFile,'--expect-revision','1');
  assert.equal(badArgument.status,2,'unsupported revision option is not silently accepted');
  assert.equal(await readFile(baseFile,'utf8'),baseBytes);
}finally{
  for(const entry of await readdir(resolvedTemp)){
    const file=resolve(resolvedTemp,entry);
    assert.ok(file.startsWith(resolvedTemp+sep));
    await unlink(file);
  }
  await rmdir(resolvedTemp);
}
console.log('PASS shared graph batch, preview, new-file apply, equivalence and rollback');
