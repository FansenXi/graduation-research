import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {copyIdentity} from '../../dist/workspace-commands/src/branch-copy.js';
import {indexWorkspaceIdentityOccurrences} from '../../dist/workspace-commands/src/deletion-opaque-references.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const clone=value=>structuredClone(value);
function workspace(version='0.5.3'){
  const w={format:'mailuo-workspace',formatVersion:version,id:'author-note',
    schema:{recordTypes:[{id:'person',version:1,fields:[{id:'name',dataType:'string',required:true}]},
      {id:'place',version:1,fields:[{id:'name',dataType:'string',required:true}]}],relationTypes:[]},
    records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲'}},
      {id:'b',typeId:'place',schemaVersion:1,fields:{name:'乙'}}],relations:[],sources:[{id:'source',title:'来源'}],
    views:[{id:'view',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
      layers:[{id:'layer',name:'图层',visible:true}],nodeDisplays:[
        {id:'node:a',entityId:'a',layerId:'layer'},{id:'node:b',entityId:'b',layerId:'layer'}],relationDisplays:[]}}]};
  if(version!=='0.5.1')w.exchange={format:'mailuo-exchange',version:1};
  return w;
}
const upsert=(record,extra={})=>({type:'record.upsert',expectedRevision:record.revision??0,value:{...clone(record),...extra}});
const edit=async(w,ops)=>(await commands.prepareVersionedWorkspaceBatch(w,ops)).workspace;
async function act(api,session,id,action){
  const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};
  return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
}
const fuse={type:'record.fuse',viewId:'view',displayIds:['node:a','node:b'],keepRecordId:'a',
  keepDisplayId:'node:a',positionFromDisplayId:'node:a',styleFromDisplayId:'node:a',fields:{name:'合并'},
  targetTypeId:'person',fieldMappings:[{recordId:'a',fieldId:'name',targetFieldId:'name'},
    {recordId:'b',fieldId:'name',targetFieldId:'name'}],branchChoices:[]};

test('records of any type accept notes without changing schema or fields; omission, empty text and revision have distinct meanings',async()=>{
  for(const version of ['0.5.1','0.5.2','0.5.3']){
    const initial=workspace(version),schema=clone(initial.schema),fields=initial.records.map(r=>clone(r.fields));
    let w=await edit(initial,initial.records.map((r,i)=>upsert(r,{mailuoNote:`笔记 ${i}`})));
    assert.deepEqual(w.schema,schema);assert.deepEqual(w.records.map(r=>r.fields),fields);
    assert.deepEqual(w.records.map(r=>r.mailuoNote),['笔记 0','笔记 1']);
    const {mailuoNote:_,...withoutNote}=w.records[0];
    w=await edit(w,[upsert(withoutNote)]);assert.equal(w.records[0].mailuoNote,'笔记 0');
    w=await edit(w,[upsert(w.records[0],{mailuoNote:''})]);assert.equal(w.records[0].mailuoNote,'');
    const nextRevision=w.records[0].revision;
    const {mailuoNote:omitted,...withoutCurrentNote}=w.records[0];
    w=await edit(w,[upsert(w.records[0],{mailuoNote:'批次内的新笔记'}),
      {...upsert(withoutCurrentNote),expectedRevision:nextRevision+1}]);
    assert.equal(w.records[0].mailuoNote,'批次内的新笔记');
    await assert.rejects(edit(w,[{...upsert(w.records[0],{mailuoNote:'过期'}),expectedRevision:0}]),/stale record revision/);
    assert.equal(w.records[0].mailuoNote,'批次内的新笔记');assert.deepEqual(initial,workspace(version));
  }
});

test('old opaque note values survive unrelated edits and cannot be replaced; new non-string values are rejected',async()=>{
  for(const unknown of [null,7,false,['b'],{owner:'b',nested:{keep:true}}]){
    const initial=workspace();initial.records[0].mailuoNote=clone(unknown);const before=clone(initial);
    const {mailuoNote:_,...record}=initial.records[0];
    const after=await edit(initial,[upsert(record,{fields:{name:'修改'}})]);
    assert.deepEqual(after.records[0].mailuoNote,unknown);
    const same=await edit(after,[upsert(after.records[0],{fields:{name:'再次修改'}})]);
    assert.deepEqual(same.records[0].mailuoNote,unknown);
    for(const replacement of ['', '替换', {unexpected:'new'}])
      await assert.rejects(edit(after,[upsert(after.records[0],{mailuoNote:replacement})]),/笔记/);
    await assert.rejects(edit(initial,[upsert(initial.records[1],{mailuoNote:unknown})]),/笔记/);
    const created={id:'new',typeId:'person',schemaVersion:1,fields:{name:'新'},mailuoNote:unknown};
    await assert.rejects(edit(initial,[{type:'record.upsert',expectedRevision:0,value:created}]),/笔记/);
    assert.deepEqual(initial,before);
  }
});

test('writing a note preserves other unknown record extensions, including a roles key',async()=>{
  const initial=workspace();initial.records[0].roles={oldRole:{original:'保留',other:'值'}};
  initial.records[0].vendor={nested:{first:1,second:2}};
  const record={id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲'},mailuoNote:'作者笔记',vendor:{nested:{first:3}}};
  const saved=await edit(initial,[{type:'record.upsert',expectedRevision:0,value:record}]);
  assert.deepEqual(saved.records[0].roles,initial.records[0].roles);
  assert.deepEqual(saved.records[0].vendor,{nested:{first:3,second:2}});
  assert.equal(saved.records[0].mailuoNote,'作者笔记');
});

test('schema migration and type changes retain author notes and old opaque values',async()=>{
  const initial=workspace();initial.records[0].mailuoNote='保留原文';initial.records[1].mailuoNote={future:'keep'};
  const next={...clone(initial.schema.recordTypes[0]),version:2,fields:[{id:'fullName',dataType:'string',required:true}]};
  const migrated=await edit(initial,[{type:'schema.migrate',value:{next,rename:{name:'fullName'}}}]);
  assert.equal(migrated.records[0].mailuoNote,'保留原文');assert.deepEqual(migrated.records[0].fields,{fullName:'甲'});
  assert.deepEqual(migrated.records[1].mailuoNote,{future:'keep'});
  const {mailuoNote:_,...record}=migrated.records[0];
  const changed=await edit(migrated,[upsert(record,{typeId:'place',schemaVersion:1,fields:{name:'甲'}})]);
  assert.equal(changed.records[0].mailuoNote,'保留原文');assert.equal(changed.records[0].typeId,'place');
});

test('note and multiple citations commit atomically with one undo and redo',async()=>{
  const initial=workspace();initial.sourceVersions=[{sourceId:'source',versionId:'v1',pages:[{pageId:'p',text:'甲乙'}]}];
  const locator=(text,start,end)=>({sourceId:'source',versionId:'v1',pageId:'p',excerpt:text,range:{start,end}});
  const citation=(id,loc)=>({type:'citation.set',value:{id,target:{kind:'record',id:'a'},locator:loc}});
  const operations=[upsert(initial.records[0],{mailuoNote:'研究笔记'}),citation('cite:1',locator('甲',0,1)),citation('cite:2',locator('乙',1,2))];
  const api=commands.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('note-history',initial);
  session=await act(api,session,'save',{kind:'edit',operations});const saved=clone(session.workspace);
  assert.equal(saved.records[0].mailuoNote,'研究笔记');assert.deepEqual(saved.citations.map(c=>c.id),['cite:1','cite:2']);
  assert.equal(JSON.parse(api.serializeWorkspaceSession(session)).state.past.length,1);
  session=await act(api,session,'undo',{kind:'undo'});assert.deepEqual(session.workspace,initial);
  session=await act(api,session,'redo',{kind:'redo'});assert.deepEqual(session.workspace,saved);
  const bad=[operations[0],operations[1],{...operations[2],value:{...operations[2].value,id:'cite:1'}}];
  await assert.rejects(edit(initial,bad),/already exists/);assert.equal(initial.records[0].mailuoNote,undefined);
  assert.equal(initial.citations,undefined);
});

test('branch duplicate, shared reference and cross-project transfer retain note text without treating it as an identity',async()=>{
  const initial=workspace(),seed='note-copy',collision=copyIdentity('record',seed,'a');
  initial.records[0].mailuoNote=collision;initial.records[1].mailuoNote='a';
  const copyOp={type:'branch.copy',viewId:'view',displayIds:['node:a','node:b'],mode:'duplicate',seed,decisions:{}};
  const duplicated=await edit(initial,[copyOp]);
  assert.equal(duplicated.records.find(r=>r.id===collision).mailuoNote,collision);
  assert.equal(duplicated.records.find(r=>r.id===copyIdentity('record',seed,'b')).mailuoNote,'a');
  const referenced=await edit(initial,[{...copyOp,mode:'reference',seed:'ref'}]);
  assert.equal(referenced.records.length,2);assert.equal(referenced.records[0].mailuoNote,collision);
  const bundle=commands.prepareBranchTransfer(initial,'view',['node:a','node:b'],{});
  const target={format:'mailuo-workspace',formatVersion:'0.5.3',id:'target',exchange:{format:'mailuo-exchange',version:1},
    schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],sources:[],views:[]};
  const transferred=await edit(target,[{type:'branch.transfer',data:bundle,seed:'cross',viewId:'default'}]);
  assert.deepEqual(transferred.records.map(r=>r.mailuoNote),[collision,'a']);
  const unknown=workspace();unknown.records[0].mailuoNote={link:collision};
  assert.equal(indexWorkspaceIdentityOccurrences(unknown).has(collision,{domain:'record'}),true);
  await assert.rejects(edit(unknown,[copyOp]),/标识|笔记/);
  assert.throws(()=>commands.prepareBranchTransfer(unknown,'view',['node:a'],{}),/笔记/);
  const reference=await edit(unknown,[{...copyOp,mode:'reference',seed:'ref-unknown'}]);
  assert.deepEqual(reference.records[0].mailuoNote,{link:collision});
});

test('fusion preserves distinct, identical and empty notes and its history restores both originals',async()=>{
  const cases=[[undefined,undefined,undefined],['甲',undefined,'甲'],[undefined,'乙','乙'],['','乙','乙'],
    ['甲','','甲'],['','', ''],['相同','相同','相同'],['甲\n一','乙','甲\n一\n\n乙'],['b','乙','b\n\n乙']];
  for(const [left,right,expected] of cases){
    const initial=workspace();if(left!==undefined)initial.records[0].mailuoNote=left;if(right!==undefined)initial.records[1].mailuoNote=right;
    const plan=await commands.previewRecordFusion(initial,fuse);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
    const merged=plan.candidate.records.find(r=>r.id==='a');assert.equal(merged.mailuoNote,expected);
    assert.equal(Object.hasOwn(merged,'mailuoNote'),expected!==undefined);
  }
  const initial=workspace();initial.records[0].mailuoNote='甲';initial.records[1].mailuoNote='乙';
  const preview=await commands.previewRecordFusion(initial,fuse),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession('fusion-note',initial);
  session=await act(api,session,'fuse',{kind:'edit',operations:[{...fuse,expectedPreviewSha256:preview.previewSha256}]});
  const saved=clone(session.workspace);assert.equal(saved.records[0].mailuoNote,'甲\n\n乙');
  session=await act(api,session,'undo',{kind:'undo'});assert.deepEqual(session.workspace,initial);
  session=await act(api,session,'redo',{kind:'redo'});assert.deepEqual(session.workspace,saved);
  for(const index of [0,1]){const unknown=clone(initial);unknown.records[index].mailuoNote={extension:'保留'};
    const blocked=await commands.previewRecordFusion(unknown,fuse);assert.equal(blocked.canCommit,false);
    assert.ok(blocked.blockers.some(b=>b.kind==='record-extension'));assert.deepEqual(unknown.records[index].mailuoNote,{extension:'保留'});}
});

test('direct graph edits preserve old opaque data and reject new invalid note values',async()=>{
  const initial=workspace();initial.records[0].mailuoNote={legacy:'原文'};
  const {editor}=await decodeWorkspaceV3(JSON.stringify(initial));
  const {mailuoNote:_,...record}=initial.records[0];editor.transact([upsert(record)]);
  assert.deepEqual(editor.snapshot.records.get('a').mailuoNote,{legacy:'原文'});
  assert.throws(()=>editor.transact([upsert(editor.snapshot.records.get('a'),{mailuoNote:'替换'})]),/笔记/);
  assert.throws(()=>editor.transact([upsert(initial.records[1],{mailuoNote:42})]),/笔记/);
});
