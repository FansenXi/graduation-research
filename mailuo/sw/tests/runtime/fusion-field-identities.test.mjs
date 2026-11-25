import test from 'node:test';
import assert from 'node:assert/strict';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';
import {declaredSourceIds,sourceReferenceIssues} from '../../dist/core-model/src/source-references.js';

test('legal inherited-property field names are absent unless the JSON object owns them',()=>{
 const fields=[{id:'constructor',dataType:'string'},{id:'toString',dataType:'source-reference'},{id:'hasOwnProperty',dataType:'source-reference-list'}];
 const schema=new SchemaRegistry({recordTypes:[{id:'kind',version:1,fields}],relationTypes:[{id:'rel',version:1,roles:JSON.parse('{"constructor":{"min":0},"left":{"min":0}}'),fields}]});
 const record={id:'a',typeId:'kind',schemaVersion:1,fields:{}};
 assert.deepEqual(schema.validateRecord(record),{ok:true,errors:[]});
 assert.deepEqual(declaredSourceIds(record.fields,fields),[]);assert.deepEqual(sourceReferenceIssues(record.fields,fields,new Map()),[]);
 const relation={id:'r',typeId:'rel',schemaVersion:1,fields:{},roles:{left:[]}};
 assert.equal(schema.validateRelation(relation,new Map()).ok,true);
 assert.ok(schema.validateRelation({...relation,roles:{toString:[]}},new Map()).errors.some(x=>x.includes('unexpected role')));
 const supplied={...record,fields:JSON.parse('{"constructor":"value","toString":"source:x","hasOwnProperty":["source:y"]}')};
 assert.equal(schema.validateRecord(supplied).ok,true);assert.deepEqual(declaredSourceIds(supplied.fields,fields),['source:x','source:y']);
 assert.equal(sourceReferenceIssues(supplied.fields,fields,new Map()).length,2);
});
