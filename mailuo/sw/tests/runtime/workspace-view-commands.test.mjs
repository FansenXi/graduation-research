import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import {executeViewBatch,prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const person={id:'person',version:1,fields:[{id:'name',dataType:'string',required:true}]};
const record=(id,name)=>({id,typeId:'person',schemaVersion:1,fields:{name},revision:1});
const base={format:'mailuo-workspace',formatVersion:'0.5.1',id:'view-case',
  schema:{recordTypes:[person],relationTypes:[{id:'link',version:1,roles:{from:{min:1},to:{min:1}},fields:[]}]},
  records:[record('a','甲'),record('b','乙')],
  relations:[{id:'r',typeId:'link',schemaVersion:1,roles:{from:['a'],to:['b']},fields:{}}],
  sources:[{id:'s',title:'来源'}],
  views:[
    {id:'v1',positions:{a:{x:1,y:2},b:{x:3,y:4}},label:'甲视图',unknown:{empty:[],value:null}},
    {id:'v2',positions:{a:{x:100,y:200}},label:'乙视图',hidden:[]},
  ],
  contexts:[],contextVersions:[],extension:{empty:[],value:null},
};
const edit1={type:'view.edit',viewId:'v1',operations:[
  {type:'position.set',id:'a',x:11,y:12},
  {type:'position.remove',id:'b'},
  {type:'view.setting',key:'contextLayouts',value:{topic:{positions:{a:{x:11,y:12}},fixed:{a:{x:11,y:12}},note:null}}},
]};
const edit2={type:'view.edit',viewId:'v1',operations:[{type:'position.set',id:'a',x:21,y:22}]};
const graph={type:'record.upsert',expectedRevision:1,value:record('a','甲修订')};
const input=structuredClone(base);
const prepared=prepareWorkspaceBatch(base,[edit1,graph,edit2]);
assert.deepEqual(base,input,'preparation does not mutate input');
assert.deepEqual(prepared.changes.map(({kind,id})=>[kind,id]),[['record','a'],['view','v1']]);
assert.equal(prepared.workspace.records[0].fields.name,'甲修订');
assert.deepEqual(prepared.workspace.views[0].positions,{a:{x:21,y:22}});
assert.deepEqual(prepared.workspace.views[0].contextLayouts,{topic:{positions:{a:{x:11,y:12}},fixed:{a:{x:11,y:12}},note:null}});
assert.deepEqual(prepared.workspace.views[0].unknown,base.views[0].unknown);
assert.deepEqual(prepared.workspace.views[1],base.views[1],'other view and coordinates are untouched');
assert.deepEqual(prepared.workspace.relations,base.relations);
assert.deepEqual(prepared.workspace.sources,base.sources);
assert.deepEqual(prepared.workspace.contexts,base.contexts);
assert.deepEqual(prepared.workspace.contextVersions,base.contextVersions);
assert.deepEqual(prepared.workspace.extension,base.extension);
assert.deepEqual(prepared.changes[1].before,{present:true,value:base.views[0]});
assert.deepEqual(prepared.changes[1].after,{present:true,value:prepared.workspace.views[0]});

const twoViews=prepareWorkspaceBatch(base,[
  {type:'view.edit',viewId:'v2',operations:[{type:'position.set',id:'a',x:101,y:202}]},
  edit1,
  {type:'view.edit',viewId:'v2',operations:[{type:'view.setting',key:'hidden',value:['b']}]},
]);
assert.deepEqual(twoViews.changes.map(({kind,id})=>[kind,id]),[['view','v2'],['view','v1']]);
assert.deepEqual(twoViews.workspace.views.map(view=>view.id),['v1','v2']);
assert.deepEqual(twoViews.workspace.views[1].positions.a,{x:101,y:202});
assert.deepEqual(twoViews.workspace.views[1].hidden,['b']);
assert.deepEqual(twoViews.workspace.records,base.records);
const sameView=prepareWorkspaceBatch(base,[{type:'view.edit',viewId:'v1',operations:[{type:'position.set',id:'a',x:1,y:2}]}]);
assert.deepEqual(sameView.changes,[]);
assert.deepEqual(sameView.workspace,base);

const live=new ViewEditor(base.views[0]);
executeViewBatch(live,edit1.operations);
assert.deepEqual(live.view.positions,{a:{x:11,y:12}});
assert.equal(live.undo(),true);
assert.deepEqual(live.view,base.views[0]);
assert.equal(live.redo(),true);
const beforeFailure=live.exportSession();
assert.throws(()=>executeViewBatch(live,[{type:'position.set',id:'a',x:5,y:6},{type:'position.set',id:'b',x:Infinity,y:0}]),/must be finite/);
assert.deepEqual(live.exportSession(),beforeFailure,'invalid operation leaves current view and history untouched');
for(const invalid of [
  {type:'unknown',key:'label',value:'oops'},
  {type:'view.setting',key:'id',value:'new'},
  {type:'view.setting',key:'positions',value:{}},
  {type:'view.setting',key:'__proto__',value:{}},
  {type:'view.setting',key:'label'},
  {type:'position.set',id:'__proto__',x:1,y:2},
  {type:'position.set',id:'a',x:'1',y:2},
  {type:'position.remove',id:'a',unexpected:true},
])assert.throws(()=>executeViewBatch(live,[invalid]));
assert.throws(()=>executeViewBatch(live,[]),/nonempty array/);
assert.deepEqual(live.exportSession(),beforeFailure);

for(const absent of [true,false]){
  const noViews=structuredClone(base);
  if(absent)delete noViews.views;else noViews.views=[];
  const noOp=prepareWorkspaceBatch(noViews,[{type:'view.edit',viewId:'default',operations:[{type:'position.remove',id:'missing'}]}]);
  assert.deepEqual(noOp.changes,[]);
  assert.equal(Object.hasOwn(noOp.workspace,'views'),!absent);
  if(!absent)assert.deepEqual(noOp.workspace.views,[]);
  const author=prepareWorkspaceBatch(noViews,[{type:'view.edit',viewId:'default',operations:[{type:'position.set',id:'a',x:7,y:8}]}]);
  assert.deepEqual(author.workspace.views,[{id:'default',positions:{a:{x:7,y:8}}}]);
  assert.deepEqual(author.changes[0].before,{present:false});
  assert.deepEqual(author.changes[0].after,{present:true,value:author.workspace.views[0]});
  const revert=prepareWorkspaceBatch(noViews,[
    {type:'view.edit',viewId:'default',operations:[{type:'position.set',id:'a',x:7,y:8}]},
    {type:'view.edit',viewId:'default',operations:[{type:'position.remove',id:'a'}]},
  ]);
  assert.deepEqual(revert.changes,[]);
  assert.equal(Object.hasOwn(revert.workspace,'views'),!absent);
  assert.throws(()=>prepareWorkspaceBatch(noViews,[{type:'view.edit',viewId:'v1',operations:edit1.operations}]),/view v1 not found/);
}
assert.throws(()=>prepareWorkspaceBatch(base,[graph,{type:'view.edit',viewId:'missing',operations:edit1.operations}]),/view missing not found/);
assert.throws(()=>prepareWorkspaceBatch(base,[edit1,{type:'record.upsert',value:{...record('bad','坏'),typeId:'unknown'}}]),/unknown record type/);
assert.deepEqual(base,input,'failed mixed transactions leave the input untouched');
assert.throws(()=>prepareWorkspaceBatch(base,[{type:'view.edit',viewId:'v1',operations:edit1.operations,extra:1}]),/extra is not supported/);
assert.throws(()=>prepareWorkspaceBatch({...base,views:[base.views[0],base.views[0]]},[edit1]),/duplicate view/);

// Graph operations remain a single transaction even when view edits appear between them.
const graphAndView=prepareWorkspaceBatch(base,[
  {type:'relation.upsert',value:{id:'r2',typeId:'link',schemaVersion:1,roles:{from:['a'],to:['new']},fields:{}}},
  {type:'view.edit',viewId:'v2',operations:[{type:'position.set',id:'new',x:9,y:10}]},
  {type:'record.upsert',value:record('new','新')},
]);
assert.deepEqual(graphAndView.workspace.relations[1].roles.to,['new']);
assert.deepEqual(graphAndView.workspace.views[1].positions.new,{x:9,y:10});
const next={...person,version:2,fields:[...person.fields,{id:'note',dataType:'text'}]};
const migration={type:'schema.migrate',value:{next,defaults:{note:'待核'}}};
const mixedSchema=prepareWorkspaceBatch(base,[migration,edit1]);
assert.deepEqual(mixedSchema.changes.map(({kind,id})=>[kind,id]),[['record-type','person'],['record','a'],['record','b'],['view','v1']]);
assert.equal(mixedSchema.workspace.records[0].fields.note,'待核');
assert.deepEqual(mixedSchema.workspace.views[1],base.views[1]);

const workdir=fileURLToPath(new URL('../..',import.meta.url));
const command=join(workdir,'tools','workspace-edit.mjs');
const tempBase=await realpath(tmpdir());
const temp=await mkdtemp(join(tempBase,'mailuo-view-commands-'));
const safeTemp=await realpath(temp);
assert.equal(dirname(safeTemp),tempBase);
assert.ok(basename(safeTemp).startsWith('mailuo-view-commands-'));
const baseFile=join(temp,'base.json'),opsFile=join(temp,'ops.json'),badFile=join(temp,'bad.json'),outFile=join(temp,'output.json');
const cli=(...args)=>spawnSync(process.execPath,[command,...args],{cwd:workdir,encoding:'utf8'});
try{
  await writeFile(baseFile,JSON.stringify(base,null,2),'utf8');
  await writeFile(opsFile,JSON.stringify([edit1,graph,edit2]),'utf8');
  await writeFile(badFile,JSON.stringify([graph,{type:'view.edit',viewId:'absent',operations:edit1.operations}]),'utf8');
  const inputBytes=await readFile(baseFile,'utf8'),beforeNames=await readdir(temp);
  const preview=cli('preview','--workspace',baseFile,'--operations',opsFile);
  assert.equal(preview.status,0,preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout),{ok:true,changes:prepared.changes});
  assert.deepEqual(await readdir(temp),beforeNames);
  const apply=cli('apply','--workspace',baseFile,'--operations',opsFile,'--output',outFile);
  assert.equal(apply.status,0,apply.stderr);
  assert.deepEqual(JSON.parse(apply.stdout).changes,prepared.changes);
  assert.deepEqual(JSON.parse(await readFile(outFile,'utf8')),prepared.workspace);
  const outputBytes=await readFile(outFile,'utf8');
  const overwrite=cli('apply','--workspace',baseFile,'--operations',opsFile,'--output',outFile);
  assert.notEqual(overwrite.status,0);
  assert.equal(await readFile(outFile,'utf8'),outputBytes);
  const failureOutput=join(temp,'failed.json');
  const failure=cli('apply','--workspace',baseFile,'--operations',badFile,'--output',failureOutput);
  assert.notEqual(failure.status,0);
  assert.match(failure.stderr,/view absent not found/);
  assert.equal((await readdir(temp)).includes('failed.json'),false);
  assert.equal(await readFile(baseFile,'utf8'),inputBytes);
  assert.equal((await readdir(temp)).some(name=>name.endsWith('.tmp')),false);
}finally{
  for(const entry of await readdir(safeTemp)){
    const file=resolve(safeTemp,entry);
    assert.ok(file.startsWith(safeTemp+sep));
    await unlink(file);
  }
  await rmdir(safeTemp);
}
console.log('PASS shared view commands, multi-view isolation, mixed rollback and CLI output');
