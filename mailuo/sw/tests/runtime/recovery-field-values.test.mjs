import test from 'node:test';
import assert from 'node:assert/strict';
import {recoveryFieldValues} from '../../apps/web-react/src/recovery-field-values.ts';

test('recovery reads one target definition for several saved record or relation drafts',()=>{
  const types=[{id:'required',dataType:'string',required:true},{id:'optional',dataType:'string'},
    {id:'invalid',dataType:'number'},{id:'absent',dataType:'string'}];
  const drafts=new Map([['required','名字'],['optional',''],['invalid','not a number'],['absent','ignored'],['unknown','x']]);
  for(const kind of ['record','relation']){
    let lookups=0;
    const values=recoveryFieldValues(kind,['required','missing','optional','invalid','absent','unknown'],
      id=>drafts.get(id),()=>{lookups++;return types;},(field,raw)=>{
        if(field.id==='invalid')throw Error('invalid draft');
        if(field.id==='optional')return undefined;
        return raw;
      });
    assert.equal(lookups,1);
    assert.deepEqual(values,[{field:'required',present:true,value:'名字'},
      {field:'optional',present:false,value:undefined},{field:'absent',present:true,value:'ignored'}]);
  }
});

test('missing drafts, required blanks and source fields preserve recovery behavior',()=>{
  let lookups=0;
  const definitions=()=>{lookups++;return [{id:'required',dataType:'string',required:true}];};
  assert.deepEqual(recoveryFieldValues('record',['x'],()=>undefined,definitions,()=>{throw Error();}),[]);
  assert.equal(lookups,0);
  assert.deepEqual(recoveryFieldValues('record',['required'],()=> '  ',definitions,raw=>raw),[]);
  assert.equal(lookups,1);
  assert.deepEqual(recoveryFieldValues('relation',['x'],()=> 'value',()=>undefined,()=>1),[]);
  assert.throws(()=>recoveryFieldValues('record',['x'],()=> 'value',()=>{throw Error('snapshot unavailable');},()=>1),/snapshot unavailable/);
  const source=new Map([['title','  '],['url',''],['uri','archive']]);
  assert.deepEqual(recoveryFieldValues('source',['title','url','uri','missing'],key=>source.get(key),
    ()=>{throw Error('source has no schema lookup');},()=>{throw Error('source is not parsed');}),
  [{field:'url',present:true,value:''},{field:'uri',present:true,value:'archive'}]);
});
