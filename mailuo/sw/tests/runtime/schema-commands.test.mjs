import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {importWorkspaceJson} from '../../dist/package-io/src/index.js';
import {executeGraphBatch,prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const person={id:'person',version:1,label:'人物',fields:[
  {id:'name',dataType:'string',required:true},{id:'note',dataType:'text'},{id:'tags',dataType:'array'},
]};
const next={...person,version:2,fields:[
  {id:'full_name',dataType:'string',required:true},{id:'note',dataType:'text'},
  {id:'tags',dataType:'array'},{id:'active',dataType:'boolean',required:true},
]};
const other={id:'place',version:1,fields:[{id:'name',dataType:'string'}],extension:{empty:[],value:null}};
const link={id:'link',version:1,roles:{from:{min:1,max:1},to:{min:1,max:1}},fields:[]};
const base={format:'mailuo-workspace',formatVersion:'0.5.1',id:'schema-case',
  schema:{recordTypes:[person,other],relationTypes:[link],extension:{empty:[],value:null}},
  records:[
    {id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲',note:null,tags:[]},revision:2},
    {id:'b',typeId:'person',schemaVersion:1,fields:{name:'乙'},revision:1},
    {id:'c',typeId:'place',schemaVersion:1,fields:{name:'地点'}},
  ],
  relations:[{id:'r',typeId:'link',schemaVersion:1,roles:{from:['a'],to:['b']},fields:{}}],
  sources:[{id:'s',title:'来源'}],views:[{id:'v',positions:{a:{x:1,y:2}}}],contexts:[],
};
const migration={type:'schema.migrate',value:{next,rename:{name:'full_name'},defaults:{active:false}}};
const original=structuredClone(base);
const prepared=prepareWorkspaceBatch(base,[migration]);
assert.deepEqual(base,original,'preview does not mutate input');
assert.deepEqual(prepared.changes.map(({kind,id})=>[kind,id]),[['record-type','person'],['record','a'],['record','b']]);
assert.deepEqual(prepared.changes[0].before.value,person);
assert.deepEqual(prepared.changes[0].after.value,next);
assert.deepEqual(prepared.workspace.schema.recordTypes,[next,other]);
assert.deepEqual(prepared.workspace.schema.relationTypes,base.schema.relationTypes);
assert.deepEqual(prepared.workspace.schema.extension,base.schema.extension);
assert.deepEqual(prepared.workspace.records[0],{id:'a',typeId:'person',schemaVersion:2,
  fields:{full_name:'甲',note:null,tags:[],active:false},revision:3});
assert.deepEqual(prepared.workspace.records[1],{id:'b',typeId:'person',schemaVersion:2,
  fields:{full_name:'乙',active:false},revision:2});
assert.equal(Object.hasOwn(prepared.workspace.records[1].fields,'note'),false);
assert.deepEqual(prepared.workspace.records[2],base.records[2]);
assert.deepEqual(prepared.workspace.relations,base.relations);
assert.deepEqual(prepared.workspace.views,base.views);
assert.deepEqual(prepared.workspace.contexts,base.contexts);
assert.equal(importWorkspaceJson(JSON.stringify(prepared.workspace),'test').editor.snapshot.records.size,3);

const editor=importWorkspaceJson(JSON.stringify(base),'test').editor;
executeGraphBatch(editor,[migration]);
assert.equal(editor.snapshot.records.get('a').fields.full_name,'甲');
assert.equal(editor.undo(),true);
assert.deepEqual([...editor.snapshot.records.values()],base.records);
assert.equal(editor.redo(),true);
assert.deepEqual([...editor.snapshot.records.values()],prepared.workspace.records);

const newType={id:'instrument',version:1,fields:[{id:'label',dataType:'string',required:true}]};
const newRelation={id:'uses',version:1,roles:{user:{min:1},instrument:{min:1,allowedTypes:['instrument']}},fields:[]};
const publish=[
  {type:'schema.publish',value:newType},
  {type:'schema.relation.publish',value:newRelation},
  {type:'record.upsert',value:{id:'d',typeId:'instrument',schemaVersion:1,fields:{label:'尺'}}},
  {type:'relation.upsert',value:{id:'r2',typeId:'uses',schemaVersion:1,roles:{user:['a'],instrument:['d']},fields:{}}},
];
const published=prepareWorkspaceBatch(base,publish);
assert.deepEqual(published.changes.map(({kind,id})=>[kind,id]),[
  ['record-type','instrument'],['relation-type','uses'],['record','d'],['relation','r2'],
]);
assert.deepEqual(published.changes[0].before,{present:false});
assert.deepEqual(published.workspace.schema.recordTypes,[person,other,newType]);
assert.deepEqual(published.workspace.schema.relationTypes,[link,newRelation]);
assert.deepEqual(published.workspace.relations[1].roles,{user:['a'],instrument:['d']});
assert.equal(importWorkspaceJson(JSON.stringify(published.workspace),'test').editor.snapshot.relations.size,2);

const unchanged=importWorkspaceJson(JSON.stringify(base),'test').editor;
const session=unchanged.exportSession();
const badMigration={type:'schema.migrate',value:{next}};
const failing=[{type:'source.upsert',value:{id:'new-source',title:'临时'}},badMigration];
assert.throws(()=>executeGraphBatch(unchanged,failing),/requires explicit drop or rename/);
assert.deepEqual(unchanged.exportSession(),session,'failed migration rolls back all preceding operations and history');
assert.throws(()=>executeGraphBatch(unchanged,[{type:'schema.publish',value:next}]),/explicit migration/);
assert.throws(()=>executeGraphBatch(unchanged,[{type:'schema.migrate',value:{next,rename:{name:'full_name'},defaults:{unknown:1}}}]),/unknown migration default/);
assert.throws(()=>executeGraphBatch(unchanged,[{type:'schema.migrate',value:{next,renmae:{name:'full_name'}}}]),/renmae is not supported/);
assert.throws(()=>executeGraphBatch(unchanged,[{type:'schema.migrate',value:{next,rename:null}}]),/rename must be an object/);
assert.throws(()=>executeGraphBatch(unchanged,[{type:'schema.relation.publish',value:{...newRelation,roles:{user:{min:2,max:1}}}}]),/invalid relation role/);
assert.throws(()=>executeGraphBatch(unchanged,[{type:'record.delete',id:'a'}]),/record referenced by relation/);
assert.throws(()=>executeGraphBatch(unchanged,[{type:'relation.delete',id:'r',expectedRevision:999}]),/stale relation revision/);
assert.deepEqual(unchanged.exportSession(),session);

const workdir=fileURLToPath(new URL('../..',import.meta.url));
const command=join(workdir,'tools','workspace-edit.mjs');
const tempBase=await realpath(tmpdir());
const temp=await mkdtemp(join(tempBase,'mailuo-schema-commands-'));
const safeTemp=await realpath(temp);
assert.equal(dirname(safeTemp),tempBase);
assert.ok(basename(safeTemp).startsWith('mailuo-schema-commands-'));
const baseFile=join(temp,'base.json'),opsFile=join(temp,'ops.json'),badFile=join(temp,'bad.json'),outFile=join(temp,'result.json');
const cli=(...args)=>spawnSync(process.execPath,[command,...args],{cwd:workdir,encoding:'utf8'});
try{
  await writeFile(baseFile,JSON.stringify(base,null,2),'utf8');
  await writeFile(opsFile,JSON.stringify([migration]),'utf8');
  await writeFile(badFile,JSON.stringify(failing),'utf8');
  const beforeBytes=await readFile(baseFile,'utf8');
  const beforeNames=await readdir(temp);
  const preview=cli('preview','--workspace',baseFile,'--operations',opsFile);
  assert.equal(preview.status,0,preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout),{ok:true,changes:prepared.changes});
  assert.deepEqual(await readdir(temp),beforeNames);
  const apply=cli('apply','--workspace',baseFile,'--operations',opsFile,'--output',outFile);
  assert.equal(apply.status,0,apply.stderr);
  assert.deepEqual(JSON.parse(apply.stdout).changes,prepared.changes);
  assert.deepEqual(JSON.parse(await readFile(outFile,'utf8')),prepared.workspace);
  assert.equal(await readFile(baseFile,'utf8'),beforeBytes);
  const publishFile=join(temp,'publish.json'),publishOutput=join(temp,'published.json');
  await writeFile(publishFile,JSON.stringify(publish),'utf8');
  const publishPreview=cli('preview','--workspace',baseFile,'--operations',publishFile);
  assert.equal(publishPreview.status,0,publishPreview.stderr);
  assert.deepEqual(JSON.parse(publishPreview.stdout).changes,published.changes);
  const publishApply=cli('apply','--workspace',baseFile,'--operations',publishFile,'--output',publishOutput);
  assert.equal(publishApply.status,0,publishApply.stderr);
  assert.deepEqual(JSON.parse(await readFile(publishOutput,'utf8')),published.workspace);
  const badOutput=join(temp,'failed.json');
  const fail=cli('apply','--workspace',baseFile,'--operations',badFile,'--output',badOutput);
  assert.notEqual(fail.status,0);
  assert.match(fail.stderr,/requires explicit drop or rename/);
  assert.equal((await readdir(temp)).includes('failed.json'),false);
  assert.equal(await readFile(baseFile,'utf8'),beforeBytes);
  assert.equal((await readdir(temp)).some(name=>name.endsWith('.tmp')),false);
}finally{
  for(const entry of await readdir(safeTemp)){
    const file=resolve(safeTemp,entry);
    assert.ok(file.startsWith(safeTemp+sep));
    await unlink(file);
  }
  await rmdir(safeTemp);
}
console.log('PASS shared schema commands, migration diffs, rollback and CLI roundtrip');
