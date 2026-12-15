import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceProjectionV3,decodeWorkspaceV2,decodeWorkspaceV3,decodeWorkspaceVersioned,parseExactJson,validateWorkspaceV3Json,validateFrozenWorkspaceV3} from '../../dist/package-io/src/index.js';
import {inspectAuthoredDisplay,ViewEditor} from '../../dist/view-engine/src/index.js';
import {prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';
import {requireJsonValue} from '../../dist/workspace-commands/src/versioned-batch.js';

const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const fresh=()=>({...structuredClone(input),formatVersion:'0.5.3',exchange:{format:'mailuo-exchange',version:1}});
function freezeData(value){
  if(value&&typeof value==='object'&&!Object.isFrozen(value)){
    Object.freeze(value);
    for(const child of Object.values(value))freezeData(child);
  }
  return value;
}
const rename=raw=>({type:'record.upsert',value:{...raw.records[0],fields:{name:'校订'}}});

test('compact and formatted JSON paths enforce the same exact key and number rules',()=>{
  const value=JSON.parse('{"title":"天文","__proto__":{"size":3},"notes":[1e-20,null]}');
  for(const text of [JSON.stringify(value),JSON.stringify(value)+'\n',JSON.stringify(value,null,2)])
    assert.deepEqual(parseExactJson(text),value);
  for(const text of ['{"x":1,"x":1}','{ "k" : 0,"\\u006b":1 }','[{"x":1,"x":2}]\n'])
    assert.throws(()=>parseExactJson(text),/duplicate JSON key/);
  for(const token of ['-0','9007199254740993','1e999','0.12345678901234567890'])
    assert.throws(()=>parseExactJson('{"x":'+token+'}\n'),/cannot be preserved/);
});

test('V3 validation and editable decoding check the same metadata, graph, display and references',async()=>{
  assert.equal(await validateWorkspaceV3Json(JSON.stringify(fresh())),undefined);
  assert.equal(await validateFrozenWorkspaceV3(freezeData(fresh())),undefined);
  for(const [mutate,pattern] of [
    [w=>w.exchange.version=2,/unsupported workspace.exchange/],
    [w=>w.views[0].authoredDisplay.nodeDisplays.push(w.views[0].authoredDisplay.nodeDisplays[0]),/duplicate node display/],
    [w=>w.views[0].authoredDisplay.layers[0].mailuoLayerDepth={future:true},/invalid authored layer depth/],
    [w=>w.relations[0].roles.author=['absent'],/dangling ref/],
    [w=>w.sources=[],/source:letter/],
    [w=>w.contexts=[{}],/context/i],
  ]){
    const w=fresh();mutate(w);
    for(const check of [validateWorkspaceV3Json,decodeWorkspaceV3,decodeWorkspaceVersioned,decodeWorkspaceProjectionV3])
      await assert.rejects(check(JSON.stringify(w)),pattern);
    await assert.rejects(validateFrozenWorkspaceV3(freezeData(w)),pattern);
  }
});

test('strict data checks reject hidden and lossy inputs without invoking getters',async()=>{
  let calls=0;
  const getter={};Object.defineProperty(getter,'value',{get(){calls++;return 1;},enumerable:true});
  const cycle={};cycle.self=cycle;
  const shared={items:[1,2]};
  assert.equal(requireJsonValue([shared,shared]),JSON.stringify([shared,shared]));
  for(const val of [getter,cycle,{[Symbol()]:1},Object.create(null),Object.assign([1],{note:2}),[1,,3],Infinity,-0,1n,undefined]){
    const w=fresh();w.extra=val;
    await assert.rejects(prepareVersionedWorkspaceBatch(w,[rename(w)]),/JSON|symbol keys|cycle|array properties|missing/);
  }
  assert.equal(calls,0);
  for(const field of ['workspace','operations','options']){
    const w=fresh(),ops=[rename(w)],options={preview:true};
    const pending=prepareVersionedWorkspaceBatch(w,ops,options);
    if(field==='workspace')w.views[1].label='变更';
    if(field==='operations')ops[0].value.fields.name='变更';
    if(field==='options')options.preview=false;
    await assert.rejects(pending,/input changed/);
  }
});

test('public snapshots, undo and exported revisions isolate untouched graph rows and migrated defaults',async()=>{
  const w=fresh(),{raw,editor,views}=await decodeWorkspaceV3(JSON.stringify(w));
  raw.relations[0].roles.author.length=0;
  views[0].authoredDisplay.layers[0].name='外部标题';
  assert.deepEqual(editor.snapshot.relations.get('relation:letter'),w.relations[0]);
  assert.deepEqual(raw.views,w.views);
  const first=rename(w);
  editor.transact([first]);
  first.value.fields.name='外部修改';
  const exported=editor.exportSession();
  exported.current.records[0].fields.name='修改导出内容';
  exported.current.records[1].fields.name='修改共享记录';
  exported.current.relations[0].roles.sender.length=0;
  exported.current.sources[0].title='修改来源';
  assert.deepEqual(exported.past[0].records,w.records);
  assert.deepEqual(exported.past[0].relations,w.relations);
  assert.deepEqual(exported.past[0].sources,w.sources);
  assert.equal(editor.snapshot.records.get('person:a').fields.name,'校订');
  assert.equal(editor.undo(),true);
  assert.deepEqual([...editor.snapshot.records.values()],w.records);
  assert.deepEqual([...editor.snapshot.relations.values()],w.relations);
  assert.equal(editor.redo(),true);
  assert.deepEqual(editor.snapshot.records.get('person:b'),w.records[1]);
  assert.deepEqual(editor.snapshot.sources.get('source:letter'),w.sources[0]);
  const before=editor.snapshot;
  assert.throws(()=>editor.transact([rename(w),{type:'record.delete',id:'person:b'}]),/referenced by relation/);
  assert.deepEqual(editor.snapshot,before);
  const old=w.schema.recordTypes[0],defaults={note:{names:['初稿']}};
  editor.transact([{type:'schema.migrate',value:{next:{...old,version:2,fields:[...old.fields,{id:'note',dataType:'object'}]},defaults}}]);
  defaults.note.names.length=0;
  assert.deepEqual(editor.snapshot.records.get('person:b').fields.note.names,['初稿']);
  assert.equal(editor.undo(),true);assert.deepEqual(editor.snapshot,before);
});

test('batch view changes retain draft isolation and still run final graph diagnosis',async()=>{
  const w=fresh(),view=w.views[0],original=structuredClone(w);
  const inspection=inspectAuthoredDisplay(view);
  inspection.config.layers.length=0;
  assert.deepEqual(w,original);
  const edit=name=>({type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'label',value:name}]});
  const batch=await prepareVersionedWorkspaceBatch(w,[edit('草稿'),rename(w),edit('定稿')]);
  assert.equal(batch.workspace.views[0].label,'定稿');
  assert.deepEqual(batch.workspace.views[1],w.views[1]);
  assert.deepEqual(batch.changes.map(c=>c.kind),['record','view']);
  batch.changes[1].after.value.authoredDisplay.layers.length=0;
  assert.deepEqual(batch.workspace.views[0].authoredDisplay,view.authoredDisplay);
  const broken=structuredClone(view.authoredDisplay);
  broken.nodeDisplays[1].entityId='missing';
  const editBroken={...edit(''),operations:[{type:'view.setting',key:'authoredDisplay',value:broken}]};
  await assert.rejects(prepareVersionedWorkspaceBatch(w,[rename(w),editBroken]),/invalid references/);
  const {editor}=await decodeWorkspaceV3(JSON.stringify(w));
  const target=new ViewEditor(view);
  assert.throws(()=>target.transact(editBroken.operations,editor.snapshot),/invalid references/);
  assert.deepEqual(target.view,view);
  assert.deepEqual(w,original);
});

test('all parsed-workspace routes reject lossy nested extension text and preserve unusual valid JSON',async()=>{
  const extension=JSON.parse('{"__proto__":{"flag":true},"toString":null,"value":[0,1e-20,"\\ud800","\\udfff"]}');
  for(const version of ['0.5.2','0.5.3']){
    const raw={...fresh(),formatVersion:version,extension};
    const checks=version==='0.5.3'?[decodeWorkspaceVersioned,decodeWorkspaceV3,decodeWorkspaceProjectionV3,validateWorkspaceV3Json]:
      [decodeWorkspaceVersioned,decodeWorkspaceV2];
    const compact=JSON.stringify(raw);
    for(const decode of checks){
      for(const text of [compact,JSON.stringify(raw,null,2)+'\n']){
        const result=await decode(text);
        if(decode!==validateWorkspaceV3Json)assert.deepEqual(result.raw,raw);
      }
      for(const token of ['-0','-0e5','1e-400','1e309','9007199254740993','0.12345678901234567890','{"a":0,"\\u0061":1}']){
        const text=compact.replace('"value":[0,','"value":['+token+',');
        assert.notEqual(compact,text);
        await assert.rejects(decode(text),/duplicate JSON key|cannot be preserved/);
      }
      // Prevent a JS object from passing a different value to JSON.parse
      // than the lexical checker sees through indexing.
      await assert.rejects(decode({toString:()=>compact}),/expected text/);
    }
  }
});

test('in-memory V3 validation requires a fully frozen plain JSON tree, including opaque data',async()=>{
  const editable=fresh();
  Object.freeze(editable);
  await assert.rejects(validateFrozenWorkspaceV3(editable),/immutable/);
  let calls=0;
  const getter=Object.freeze(Object.defineProperty({},'item',{enumerable:true,get(){calls++;return true;}}));
  class ArraySubclass extends Array {toJSON(){calls++;return [];}}
  const poisoned=new ArraySubclass(1,2);
  const cycle={};cycle.self=cycle;
  for(const extra of [poisoned,getter,cycle,[1,,2],{x:undefined},-0,NaN,{[Symbol()]:2},Object.create(null)]){
    const w=freezeData({...fresh(),extra});
    await assert.rejects(validateFrozenWorkspaceV3(w),/immutable|JSON|cycle|missing|symbol/);
  }
  assert.equal(calls,0);
  const nested=JSON.parse('{"__proto__":{"flag":true},"toString":null,"value":[1e-20,"\\ud800","\\udfff"]}');
  const w=freezeData({...fresh(),extra:[nested,nested]});
  const before=JSON.stringify(w);
  await validateFrozenWorkspaceV3(w);
  await validateFrozenWorkspaceV3(w);
  assert.equal(JSON.stringify(w),before);
});

test('a previously validated text never bypasses descriptor checks on an owned history value',async()=>{
  const {validateHistoryWorkspaceV3}=await import('../../dist/workspace-commands/src/workspace-validation.js');
  const w=fresh();
  await validateWorkspaceV3Json(JSON.stringify(w));
  await validateHistoryWorkspaceV3(freezeData(structuredClone(w)));
  await assert.rejects(validateHistoryWorkspaceV3(Object.freeze({...w})),/immutable/);
  let reads=0;
  const copy={...structuredClone(w)};
  // Same bytes if the getter were invoked.
  Object.defineProperty(copy,'id',{get(){reads++;return w.id;},enumerable:true});
  await assert.rejects(validateHistoryWorkspaceV3(Object.freeze(copy)),/JSON data property/);
  assert.equal(reads,0);
});

test('one frozen history pass rechecks changed schema, view, graph references, sources and metadata',async()=>{
  const {createFrozenWorkspaceValidatorV3}=await import('../../dist/package-io/src/index.js');
  const validate=createFrozenWorkspaceValidatorV3(),base=freezeData(fresh());
  await validate(base);
  const other=structuredClone(base.records[0]);
  other.fields.name='另一版本';
  const changed=freezeData({...base,records:[other,...base.records.slice(1)]});
  await validate(changed);
  for(const [change,reason] of [
    [{records:base.records.slice(1)},/dangling ref/],
    [{relations:[{...base.relations[0],roles:{sender:['missing']}}]},/relation/],
    [{sources:[]},/source:letter/],
    [{schema:{...base.schema,recordTypes:[]}},/unknown record type|unknown type|record person/],
    [{views:[{...base.views[0],positions:{bad:{x:'no',y:3}}}]},/invalid position/],
    [{contexts:[{}]},/context/i],
    [{exchange:{...base.exchange,version:0}},/workspace.exchange/],
  ]){
    await assert.rejects(validate(freezeData({...base,...change})),reason);
    await validate(changed);
  }
  await assert.rejects(validate(Object.freeze({...base,extra:{mutable:true}})),/immutable/);
  assert.equal(base.records[0].fields.name,input.records[0].fields.name);
});

test('a history pass resolves the latest validated type version and never reuses another schema with the same IDs',async()=>{
  const {createFrozenWorkspaceValidatorV3}=await import('../../dist/package-io/src/index.js');
  const validate=createFrozenWorkspaceValidatorV3(),first=fresh();
  const type=first.schema.relationTypes[0],latest={...structuredClone(type),version:type.version+1};
  first.schema.relationTypes.push(latest);
  first.relations.forEach(r=>r.schemaVersion=latest.version);
  type.fields.find(field=>field.id==='source_id').dataType='string';
  const other=structuredClone(first);
  other.schema.relationTypes.at(-1).fields.find(field=>field.id==='source_id').dataType='string';
  for(const sample of [first,other])sample.sources=[];
  for(const sample of [first,other,first]){
    const control=validateWorkspaceV3Json(JSON.stringify(sample)),check=validate(freezeData(sample));
    if(sample===first)await Promise.all([assert.rejects(check,/source:letter/),assert.rejects(control,/source:letter/)]);
    else await Promise.all([control,check]);
  }
});

test('an unchanged relation is rechecked after a same-size replacement of a participant, its type or a source',async()=>{
  const {createFrozenWorkspaceValidatorV3}=await import('../../dist/package-io/src/index.js');
  const validate=createFrozenWorkspaceValidatorV3(),first=fresh();
  first.schema.recordTypes.push({...structuredClone(first.schema.recordTypes[0]),id:'fixture.venue'});
  first.schema.relationTypes[0].roles.sender.allowedTypes=['fixture.person'];
  const base=freezeData(first),[sender,recipient]=base.records;
  const renamed=freezeData({...base,records:[{...sender,fields:{name:'原作者'}},recipient]});
  await validate(base);await validate(renamed);
  for(const [change,reason] of [
    [{records:[{...sender,typeId:'fixture.venue'},recipient]},/wrong endpoint type/],
    [{records:[{...sender,id:'other'},recipient]},/dangling ref/],
    [{sources:[{...base.sources[0],id:'other-source'}]},/source:letter/],
    [{records:[sender,{...recipient,fields:{unsupported:true}}]},/record/],
    [{relations:[{...base.relations[0],fields:{unsupported:true}}]},/undeclared relation field/],
  ]){
    const invalid=freezeData({...base,...change});
    await assert.rejects(validateWorkspaceV3Json(JSON.stringify(invalid)),reason);
    await assert.rejects(validate(invalid),reason);
    await assert.rejects(validate(invalid),reason);
    await validate(renamed);
  }
});

test('a history pass checks changed reference fields, target replacement and updated research resources',async()=>{
  const {createFrozenWorkspaceValidatorV3}=await import('../../dist/package-io/src/index.js');
  const validate=createFrozenWorkspaceValidatorV3(),first=fresh();
  first.schema.recordTypes[0].fields.push({id:'peer',dataType:'record-reference'});
  first.records.push({...structuredClone(first.records[0]),id:'extra'});
  first.records[0].fields.peer='extra';
  const base=freezeData(first),[author,recipient,extra]=base.records;
  await validate(base);
  const missing=freezeData({...base,records:[author,recipient,{...extra,id:'new-id'}]});
  const badRecord=freezeData({...base,records:[{...author,fields:{...author.fields,peer:'unknown'}},recipient,extra]});
  const badRelation=freezeData({...base,relations:[{...base.relations[0],fields:{source_id:'missing'}}]});
  for(const invalid of [missing,badRecord,badRelation]){
    await assert.rejects(validateWorkspaceV3Json(JSON.stringify(invalid)),/reference|source|来源/);
    await assert.rejects(validate(invalid),/reference|source|来源/);
    await validate(base);
  }
  const project=freezeData(JSON.parse(await readFile(new URL('../fixtures/context-restore-refresh-v3.json',import.meta.url),'utf8')));
  await validate(project);
  const {relations,contexts,contextVersions}=project;
  const badTopic=structuredClone(contexts);badTopic[0].context.focusRecordIds.push('gone');
  for(const change of [
    {relations:[{...relations[0],id:'new-id'}]},
    {contexts:badTopic},
    {contextVersions:[...contextVersions,contextVersions[0]]},
  ]){
    const invalid=freezeData({...project,...change});
    const reference=await validateWorkspaceV3Json(JSON.stringify(invalid)).then(()=>null,error=>error.message);
    assert.ok(reference,'independent decoder must reject the altered references');
    await assert.rejects(validate(invalid),e=>e.message===reference);
    await validate(project);
  }
});

test('shared history indexes never accept a replaced, malformed or duplicated collection',async()=>{
  const {createFrozenWorkspaceValidatorV3}=await import('../../dist/package-io/src/index.js');
  const validate=createFrozenWorkspaceValidatorV3(),base=freezeData(fresh());
  await validate(base);
  for(const key of ['records','relations','sources','views']){
    const first=base[key][0];
    const duplicate=freezeData({...base,[key]:[first,first]});
    const emptyId=freezeData({...base,[key]:[{...first,id:' '},...base[key].slice(1)]});
    for(const pass of [validate,validateFrozenWorkspaceV3]){
      await assert.rejects(pass(duplicate),/duplicate /);
      await assert.rejects(pass(emptyId),/id must be a non-empty string/);
    }
    await validate(freezeData({...base,[key]:[...base[key]].reverse()}));
    await validate(base);
  }
  // The same invalid layer data cannot acquire a proof from a failed pass.
  const bad=structuredClone(base.views);
  bad[0].authoredDisplay.layers[0].mailuoLayerDepth={future:true};
  const wrong=freezeData({...base,views:bad});
  for(let i=0;i<2;i++)await assert.rejects(validate(wrong),/depth/i);
  await validate(base);
});

test('a frozen projection shares only fixed rows and keeps the validation maps private',async()=>{
  const {createFrozenWorkspaceProjectionReaderV3}=await import('../../dist/package-io/src/index.js');
  const read=createFrozenWorkspaceProjectionReaderV3(),base=freezeData(fresh());
  const [record,other]=base.records;
  const first=await read(base);
  assert.strictEqual(first.snapshot.records.get(record.id),record);
  assert.throws(()=>{first.snapshot.records.get(record.id).fields.name='leak';},TypeError);
  first.snapshot.records.clear();
  first.snapshot.relations.clear();
  first.snapshot.sources.clear();
  first.views[0].authoredDisplay.layers[0].visible=false;
  first.schema.recordTypes.length=0;
  const again=await read(base);
  const {raw,...expected}=await decodeWorkspaceProjectionV3(JSON.stringify(base));
  assert.deepEqual(again,expected);
  const changed=freezeData({...base,records:[{...record,fields:{...record.fields,name:'改名'}},...base.records.slice(1)]});
  const update=await read(changed);
  assert.strictEqual(again.snapshot.records.get(other.id),update.snapshot.records.get(other.id));
  assert.equal(update.snapshot.records.get(record.id).fields.name,'改名');
  assert.equal(again.snapshot.records.get(record.id).fields.name,record.fields.name);
  for(const [change,pattern] of [
    [{records:base.records.slice(1)},/dangling ref/],
    [{sources:[]},/source:letter/],
    [{schema:{...base.schema,recordTypes:[]}},/unknown record type|unknown type|record person/],
    [{views:[{...base.views[0],positions:{bad:{x:'no',y:3}}}]},/invalid position/],
    [{contexts:[{}]},/context/i],
  ]){
    await assert.rejects(read(freezeData({...base,...change})),pattern);
    assert.deepEqual(await read(changed),update);
  }
  await assert.rejects(read(Object.freeze({...base,extra:{mutable:true}})),/immutable/);
});

test('only fully frozen, validated exchange trees can skip another attachment read in the same pass',async t=>{
  const {createFrozenWorkspaceProjectionReaderV3,createFrozenWorkspaceValidatorV3}=await import('../../dist/package-io/src/index.js');
  const raw=fresh();
  raw.exchange.origin={kind:'workspace',name:'input.txt',size:1,sha256:'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb',base64:'YQ=='};
  const base=freezeData(raw),changed=freezeData({...base,views:[]});
  const broken=freezeData({...base,exchange:{...base.exchange,origin:{...base.exchange.origin,base64:'Yg=='}}});
  const digest=t.mock.method(crypto.subtle,'digest');
  for(const create of [createFrozenWorkspaceProjectionReaderV3,createFrozenWorkspaceValidatorV3]){
    const read=create();
    digest.mock.resetCalls();
    await read(base);
    await read(changed);
    assert.equal(digest.mock.callCount(),1);
    await assert.rejects(read(broken),/checksum mismatch/);
    await assert.rejects(read(broken),/checksum mismatch/);
    assert.equal(digest.mock.callCount(),3);
    await read(base);
    await read(freezeData(structuredClone(base)));
    assert.equal(digest.mock.callCount(),4);
  }
  digest.mock.resetCalls();
  await decodeWorkspaceProjectionV3(JSON.stringify(base));
  await decodeWorkspaceProjectionV3(JSON.stringify(base));
  assert.equal(digest.mock.callCount(),2);
});
