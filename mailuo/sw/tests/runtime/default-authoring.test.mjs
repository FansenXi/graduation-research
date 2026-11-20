import test from 'node:test';
import assert from 'node:assert/strict';
import {WorkspaceEditor,blankSnapshot} from '../../dist/command-engine/src/index.js';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

test('an untyped node creates a default schema and one record in one reversible transaction',()=>{
  assert.equal(typeof commands.defaultNodeOperations,'function','default node creation needs a shared command planner');
  const editor=new WorkspaceEditor(blankSnapshot(),new SchemaRegistry());
  const operations=commands.defaultNodeOperations(editor,{recordId:'record:a',typeId:'record.default.1',name:'甲'});
  commands.executeGraphBatch(editor,operations);
  assert.deepEqual(editor.snapshot.records.get('record:a')?.fields,{name:'甲'});
  assert.equal(editor.snapshot.records.get('record:a')?.typeId,'record.default.1');
  assert.equal(editor.schema.getRecordType('record.default.1')?.label,'默认空类型');
  assert.equal(editor.undo(),true);
  assert.equal(editor.snapshot.records.size,0);
  assert.equal(editor.schema.getRecordType('record.default.1'),undefined);
  assert.equal(editor.redo(),true);
  assert.equal(editor.snapshot.records.get('record:a')?.fields.name,'甲');
});

test('an unnamed node remains usable and IDs cannot silently collide',()=>{
  assert.equal(typeof commands.defaultNodeOperations,'function');
  const editor=new WorkspaceEditor(blankSnapshot(),new SchemaRegistry());
  commands.executeGraphBatch(editor,commands.defaultNodeOperations(editor,{recordId:'record:a',typeId:'record.default.1',name:''}));
  assert.equal(editor.snapshot.records.get('record:a')?.fields.name,'未命名节点');
  const before=editor.exportSession();
  assert.throws(()=>commands.defaultNodeOperations(editor,{recordId:'record:b',typeId:'record.default.1',name:'乙'}));
  assert.throws(()=>commands.defaultNodeOperations(editor,{recordId:'record:a',typeId:'record.default.2',name:'乙'}));
  assert.deepEqual(editor.exportSession(),before);
});

test('an untyped edge creates its default relation type and connects existing nodes atomically',()=>{
  assert.equal(typeof commands.defaultNodeOperations,'function');
  assert.equal(typeof commands.defaultRelationOperations,'function','default relation creation needs a shared command planner');
  const editor=new WorkspaceEditor(blankSnapshot(),new SchemaRegistry());
  commands.executeGraphBatch(editor,commands.defaultNodeOperations(editor,{recordId:'record:a',typeId:'record.default.1',name:'甲'}));
  commands.executeGraphBatch(editor,[{type:'record.upsert',value:{id:'record:b',typeId:'record.default.1',schemaVersion:1,fields:{name:'乙'}}}]);
  commands.executeGraphBatch(editor,commands.defaultRelationOperations(editor,{relationId:'relation:a-b',typeId:'relation.default.1',sourceId:'record:a',targetId:'record:b'}));
  assert.deepEqual(editor.snapshot.relations.get('relation:a-b')?.roles,{source:['record:a'],target:['record:b']});
  assert.equal(editor.schema.getRelationType('relation.default.1')?.label,'待分类关系');
  assert.equal(editor.undo(),true);
  assert.equal(editor.snapshot.relations.size,0);
  assert.equal(editor.schema.getRelationType('relation.default.1'),undefined);
  assert.equal(editor.snapshot.records.size,2);
});

test('a default edge with a missing endpoint changes neither schema nor graph',()=>{
  assert.equal(typeof commands.defaultRelationOperations,'function');
  const editor=new WorkspaceEditor(blankSnapshot(),new SchemaRegistry());
  const before=editor.exportSession();
  assert.throws(()=>commands.executeGraphBatch(editor,commands.defaultRelationOperations(editor,{relationId:'relation:bad',typeId:'relation.default.1',sourceId:'missing:a',targetId:'missing:b'})));
  assert.deepEqual(editor.exportSession(),before);
});

test('the same default-node batch can be prepared against a portable workspace',()=>{
  const editor=new WorkspaceEditor(blankSnapshot(),new SchemaRegistry());
  const workspace={format:'mailuo-workspace',formatVersion:'0.5.1',id:'workspace:empty',
    schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],sources:[]};
  const before=structuredClone(workspace);
  const operations=commands.defaultNodeOperations(editor,{recordId:'record:a',typeId:'record.default.1',name:'甲'});
  const result=commands.prepareWorkspaceBatch(workspace,operations);
  assert.deepEqual(result.workspace.records.map(record=>[record.id,record.typeId,record.fields.name]),[['record:a','record.default.1','甲']]);
  assert.equal(result.workspace.schema.recordTypes[0].label,'默认空类型');
  assert.deepEqual(workspace,before);
});
