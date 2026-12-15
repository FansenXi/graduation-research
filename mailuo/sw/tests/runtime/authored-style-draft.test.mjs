import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {applyAuthoredNodeRuleEdit,applyAuthoredStyleEdit} from '../../dist/view-engine/src/index.js';

const clone=structuredClone;
const {views:[view]}=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const extension={nested:new Map([['tags',['source']]])};
extension.self=extension;
view.authoredStyles={format:'mailuo-authored-styles',version:1,extension,
  node:{rules:[{id:'mark',priority:1,match:{typeId:'book'},style:{shape:'circle'}}]}};
const target={scope:'branch',displayId:'display:letter:letters',branchId:'sender'};

for(const edit of ['branch','rule'])test(edit+' editing isolates the caller with one style draft and no display copies',()=>{
  const before=clone(view),clones=[];
  const value={fromRole:'sender',toRole:'recipient',extra:{note:'one'}};
  const match={field:{fieldId:'year',equals:2000}};
  let result;
  globalThis.structuredClone=(obj,options)=>{
    if(obj?.format==='mailuo-authored-styles'||obj===view.authoredDisplay)clones.push(obj.format);
    return clone(obj,options);
  };
  try{
    result=edit==='branch'?applyAuthoredStyleEdit(view,{target,property:'direction',value}):
      applyAuthoredNodeRuleEdit(view,{action:'set',ruleId:'mark',priority:2,match});
  }finally{globalThis.structuredClone=clone;}
  value.extra.note='two';match.field.equals=2010;
  if(edit==='branch')assert.equal(result.edge.displays[0].branches[0].style.direction.extra.note,'one');
  else assert.equal(result.node.rules[0].match.field.equals,2000);
  assert.equal(result.extension.self,result.extension);
  result.extension.nested.get('tags').push('changed');
  result.node.rules[0].style.shape='square';
  assert.deepEqual(view,before);
  assert.deepEqual(clones,['mailuo-authored-styles']);
});

test('clearing an absent override adds no empty scope, and invalid edits do not touch the source',()=>{
  const before=clone(view),next=applyAuthoredStyleEdit(view,{target,property:'line',clear:true});
  assert.deepEqual(next,before.authoredStyles);
  assert.notEqual(next.extension,view.authoredStyles.extension);
  assert.throws(()=>applyAuthoredStyleEdit(view,{target,property:'line',value:'invalid'}));
  assert.throws(()=>applyAuthoredNodeRuleEdit(view,{action:'set',ruleId:'mark',priority:.5,match:{}}));
  assert.deepEqual(view,before);
});
