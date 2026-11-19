import assert from 'node:assert/strict';
import {WorkspaceEditor,blankSnapshot} from '../../dist/command-engine/src/index.js';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';
import {readSchemaImport,schemaImportType} from '../../apps/web-react/src/schema-import.ts';

const input={
  $schema:'https://json-schema.org/draft/2020-12/schema',
  $id:'urn:example:catalog-item',
  title:'目录项',
  description:'来源说明',
  type:'object',
  required:['name','condition'],
  additionalProperties:false,
  properties:{
    name:{type:'string',title:'名称',description:'抄录标题'},
    condition:{type:'string',enum:['draft','reviewed'],default:'draft'},
    weight:{type:'number',minimum:0,maximum:3,default:1.5},
    complete:{type:'boolean',default:false},
    names:{type:'array',default:[]},
    notes:{type:'object'},
  },
};
const preview=readSchemaImport(input);
assert.equal(preview.sourceId,input.$id);
assert.equal(preview.fieldDescriptions.get('name'),'抄录标题');
assert.equal(preview.closesUnspecifiedProperties,false);
const type=schemaImportType(preview,' catalog.item ');
assert.equal(type.id,'catalog.item');
assert.equal(type.version,1);
assert.equal(type.label,'目录项');
assert.deepEqual(type.fields[0],{id:'name',label:'名称',dataType:'string',required:true});
assert.deepEqual(type.fields[1].validation,{choices:['draft','reviewed']});
assert.deepEqual(type.fields[2].validation,{min:0,max:3});
assert.equal(type.fields[3].defaultValue,false);

const editor=new WorkspaceEditor(blankSnapshot(),new SchemaRegistry());
editor.transact([{type:'schema.publish',value:type}]);
const record={id:'sample',typeId:type.id,schemaVersion:type.version,fields:{name:'目录',condition:'draft',weight:1.5}};
assert.throws(()=>editor.transact([{type:'record.upsert',value:{...record,fields:{...record.fields,weight:4}}}]),/weight/);
assert.throws(()=>editor.transact([{type:'record.upsert',value:{...record,fields:{...record.fields,condition:'other'}}}]),/condition/);
assert.equal(editor.snapshot.records.size,0);
editor.transact([{type:'record.upsert',value:record}]);
assert.equal(editor.snapshot.records.get(record.id).fields.weight,1.5);
assert.equal(editor.undo(),true);
assert.equal(editor.undo(),true);
assert.equal(editor.schema.getRecordType(type.id),undefined);

const withProperty=(key,definition)=>({...input,properties:{...input.properties,[key]:definition}});
assert.throws(()=>readSchemaImport({...input,$ref:'#/$defs/other'}),/\$\["\$ref"\]/);
assert.throws(()=>readSchemaImport(withProperty('names',{type:'array',items:{type:'string'}})),/properties\["names"\]\["items"\]/);
assert.throws(()=>readSchemaImport(withProperty('name',{type:'string',maxLength:10})),/properties\["name"\]\["maxLength"\]/);
assert.throws(()=>readSchemaImport(withProperty('weight',{type:'integer'})),/properties\["weight"\]\.type/);
assert.throws(()=>readSchemaImport(withProperty('weight',{type:'number',minimum:3,maximum:2})),/minimum/);
assert.throws(()=>readSchemaImport(withProperty('condition',{type:'string',enum:['draft'],default:'other'})),/default/);
assert.throws(()=>readSchemaImport({...input,required:['undefinedField']}),/required\[0\]/);
assert.throws(()=>readSchemaImport({...input,additionalProperties:true}),/additionalProperties/);
assert.throws(()=>schemaImportType(preview,'空格 ID'),/类型 ID/);
assert.equal(readSchemaImport({type:'object',properties:{}}).closesUnspecifiedProperties,true);
console.log('PASS Schema 导入映射、拒绝不支持约束、事务校验与撤销');
