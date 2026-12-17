import assert from 'node:assert/strict';
import {automaticNameReuse,carryNameFields} from '../../apps/web-react/src/semantic-name-reuse.ts';
const type={id:'t',version:1,label:'共同负责',roles:{source:{min:1,max:1,label:'起点'},target:{min:1,max:1,label:'终点'}},fields:[{id:'description',label:'说明',dataType:'text'},{id:'source_id',label:'来源',dataType:'source-reference'}]};
const match=(types=[type],compatible=new Set(['t']),start='起点',end='终点',inputs={})=>automaticNameReuse('共同负责',types,compatible,start,end,inputs);
assert.equal(match(),type);
assert.equal(match([type,{...type,id:'other'}]),undefined,'同名不唯一须明确选择');
assert.equal(match([type],new Set()),undefined,'不兼容端点不可复用');
assert.equal(match([type],new Set(['t']),'提议人'),undefined,'自定义角色不能被覆盖');
assert.equal(match([type],new Set(['t']),'起点','终点',{description:'保留说明'}),undefined,'已有输入须明确复用');
for(const altered of [{...type,roles:{...type.roles,source:{...type.roles.source,allowedTypes:['person']}}},
  {...type,fields:[...type.fields,{id:'required',dataType:'string',required:true}]},
  {...type,fields:[{...type.fields[0],defaultValue:'默认'}]}, {...type,custom:'保留'}])assert.equal(match([altered]),undefined);
assert.deepEqual(carryNameFields(type,type,{description:'共同安排',source_id:'src'},{}),{description:'共同安排',source_id:'src'});
assert.equal(carryNameFields(type,{...type,fields:[]},{description:'共同安排'},{}),undefined);
assert.equal(carryNameFields(type,type,{description:'新值'},{description:'旧值'}),undefined);
console.log('PASS safe relation name reuse and preservation of draft fields');
