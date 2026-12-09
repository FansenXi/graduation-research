import test from 'node:test';
import assert from 'node:assert/strict';
import {diagnoseAuthoredDisplay,introducedAuthoredDisplayIssues,parseAuthoredDisplay} from '../../dist/view-engine/src/index.js';

const record=id=>({id,typeId:'example.person',schemaVersion:1,fields:{name:id}});
const graph=(ids=['entity:1','entity:2'])=>({
  records:new Map(ids.map(id=>[id,record(id)])),
  relations:new Map([['relation:1',{id:'relation:1',typeId:'example.relation',schemaVersion:1,
    roles:{member:['entity:1','entity:2']},fields:{}}]]),
});
const config=()=>({
  format:'mailuo-authored-display',version:1,
  layers:[{id:'layer:a',name:'甲',visible:true},{id:'layer:b',name:'乙',visible:true}],
  nodeDisplays:[{id:'node:u',entityId:'entity:1',layerId:'layer:a'},{id:'node:l',entityId:'entity:2',layerId:'layer:b'}],
  relationDisplays:[{id:'display:1',relationId:'relation:1',layerId:'layer:a',branches:[
    {id:'member:u',role:'member',participantId:'entity:1',nodeDisplayId:'node:u'},
    {id:'member:l',role:'member',participantId:'entity:2',nodeDisplayId:'node:l'}]}],
  transitions:[],
});

test('a branch outside the relation display layer reports the actual layer without hiding node-layer-missing',()=>{
  const value=config();
  const issues=diagnoseAuthoredDisplay(value,graph());
  assert.deepEqual(issues,[{kind:'branch',displayId:'display:1',branchId:'member:l',relationId:'relation:1',
    role:'member',participantId:'entity:2',nodeDisplayId:'node:l',reason:'relation-display-layer-mismatch',layerId:'layer:b'}]);
  value.nodeDisplays.find(node=>node.id==='node:l').layerId='layer:gone';
  const missing=diagnoseAuthoredDisplay(value,graph());
  assert.ok(missing.some(issue=>issue.reason==='node-layer-missing'&&issue.nodeDisplayId==='node:l'&&issue.layerId==='layer:gone'));
  assert.ok(missing.some(issue=>issue.reason==='relation-display-layer-mismatch'&&issue.layerId==='layer:gone'),
    'the mismatch reports the actual unresolved layer as well');
});

test('different records may be connected by an explicit transition, while missing endpoint layers stay separate',()=>{
  const value=config();
  value.relationDisplays=[];
  value.transitions=[{id:'transition:1',upperNodeDisplayId:'node:u',lowerNodeDisplayId:'node:l'}];
  assert.deepEqual(diagnoseAuthoredDisplay(value,graph()),[],'different entity IDs are not an issue');
  value.nodeDisplays.find(node=>node.id==='node:l').layerId='layer:gone';
  const issues=diagnoseAuthoredDisplay(value,graph());
  assert.deepEqual(issues.map(issue=>[issue.kind,issue.reason,issue.transitionSide??null]).sort(),[
    ['node-display','layer-missing',null],['transition','node-layer-missing','lower'],
  ]);
  assert.equal(issues.find(issue=>issue.kind==='transition').layerId,'layer:gone');
});

test('introduced issues ignore an old mismatch but still report every new mismatch endpoint',()=>{
  const previous=config();
  const next=structuredClone(previous);
  next.transitions=[{id:'transition:missing',upperNodeDisplayId:'node:u',lowerNodeDisplayId:'node:missing'}];
  assert.deepEqual(introducedAuthoredDisplayIssues(previous,next,graph()).map(issue=>issue.reason),['node-display-missing']);
  const changed=structuredClone(previous);
  changed.nodeDisplays.find(node=>node.id==='node:u').layerId='layer:b';
  assert.deepEqual(introducedAuthoredDisplayIssues(previous,changed,graph()).map(issue=>issue.reason),
    ['relation-display-layer-mismatch'],'a changed offending endpoint is a new issue, not the old one');
});

test('duplicate transition IDs are rejected by the parser with the offending ID',()=>{
  const value=config();
  value.relationDisplays=[];
  value.transitions=[
    {id:'route:dup',upperNodeDisplayId:'node:u',lowerNodeDisplayId:'node:l'},
    {id:'route:dup',upperNodeDisplayId:'node:l',lowerNodeDisplayId:'node:u'},
  ];
  assert.throws(()=>parseAuthoredDisplay(value),/duplicate transition route:dup/);
});
