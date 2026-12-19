import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/index.js';
import {semanticCaption,semanticGeometry,semanticHits} from '../../apps/web-react/src/authored-edge-semantics.ts';

const base=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const view=base.views[0],relation=base.relations[0];
delete relation.roles.author;
relation.mailuoSemantics={format:'mailuo-relation-semantics',version:1,sourceRelationIds:[relation.id],fusionSeed:1,items:[
  {id:'letter',relationTypeId:relation.typeId,schemaVersion:1,roles:relation.roles,fields:relation.fields},
  {id:'school',relationTypeId:'teaching',schemaVersion:1,roles:{teacher:['person:a'],student:['person:b']},fields:{weight:6}},
]};
for(const display of view.authoredDisplay.relationDisplays){
  display.branches=display.branches.filter(b=>b.role!=='author');
  for(const branch of display.branches)branch.semanticId='letter';
  display.branches.push(...display.branches.slice(0,2).map((branch,i)=>({...branch,id:'school-'+i,
    semanticId:'school',role:i?'student':'teacher'})));
}
view.authoredStyles={format:'mailuo-authored-styles',version:1,edge:{rules:[
  {id:'teaching-style',priority:1,match:{typeId:'teaching'},style:{
    direction:{fromRole:'teacher',toRole:'student'},widthPx:{fieldId:'weight',domain:[0,10],rangePx:[2,12],fallback:1}}},
]}};
const snapshot={relations:new Map([[relation.id,relation]]),records:new Map(base.records.map(record=>[record.id,record]))};
const prepared=await prepareAuthoredSpatial({view,snapshot});
const {graph,projection}=composePreparedAuthoredSpatial(prepared);

test('branch-specific styles capture undisplayed participants and semantic values before a deferred read',()=>{
  const copy=structuredClone(snapshot),input=structuredClone(view);
  const school=copy.relations.get(relation.id).mailuoSemantics.items[1];
  const third='person:extra';
  copy.records.set(third,{...copy.records.get('person:b'),id:third});
  school.roles.student.push(third);
  school.fields.grade='A';
  input.authoredStyles.edge.rules[0].match.field={fieldId:'grade',equals:'A'};
  const prepared=prepareAuthoredStyles(input,copy);
  school.roles.student.length=0;
  school.fields.grade='B';
  school.fields.weight=0;
  copy.records.delete(third);
  const result=prepared.resolveEdge({displayId:'display:letter:people',branchId:'school-0'});
  assert.equal(result.status,'resolved');
  assert.deepEqual(result.direction.to,['person:b',third]);
  assert.equal(result.style.widthPx,8);
  result.direction.to.pop();
  const other=prepared.resolveEdge({displayId:'display:letter:letters',branchId:'school-1'});
  assert.deepEqual(other.direction.to,['person:b',third]);
  assert.equal(other.direction.branchRole,'to');
});

test('spatial branches retain semantic identity and resolve their own type, style, roles and fields',()=>{
  assert.deepEqual(graph.issues,[]);
  assert.equal(graph.edges.length,8);
  const styles=prepareAuthoredStyles(view,snapshot);
  for(const edge of projection.edges){
    assert.equal(edge.semanticId,graph.edges.find(item=>item.renderId===edge.renderId).semanticId);
    assert.equal(edge.visualType,edge.semanticId==='school'?'teaching':relation.typeId);
    if(edge.semanticId==='school'){
      const style=styles.resolveEdge({displayId:edge.displayId,branchId:edge.branchId});
      assert.equal(style.style.widthPx,8);
      assert.equal(style.direction.branchRole,edge.role==='teacher'?'from':'to');
    }
  }
});

test('combine at each displayed endpoint, keeping separate layers and lossless, unambiguous pick choices',()=>{
  const styles=new Map(projection.edges.map(edge=>[edge.renderId,{widthPx:2,color:'#cccccc',opacity:.8,
    roleLabel:edge.role,pattern:'solid',arrow:edge.semanticId==='school'?'to-target':'none'}]));
  const geometry=semanticGeometry(projection.edges,styles,[relation],type=>type==='teaching'?'师生':'通信');
  assert.equal(geometry.edges.length,4);
  assert.equal(geometry.displays.size,2);
  const hits=[];
  for(const display of geometry.displays.values()){
    assert.deepEqual(display.titles,['通信','师生']);
    assert.equal(display.segments.size,2);
    assert.equal([...display.segments.values()].flat().length,4);
    for(const [id,branches] of display.segments){
      assert.deepEqual(new Set(branches.map(edge=>edge.semanticId)),new Set(['letter','school']));
      assert.equal(geometry.styles.get(id).arrow,'none');
      assert.equal(geometry.styles.get(id).roleLabel,undefined);
      assert.ok(styles.get(id).roleLabel);
      hits.push({renderId:id,relationId:relation.id,distanceSquared:1});
    }
  }
  assert.deepEqual(semanticHits(hits,geometry),[hits[0],hits[2]]);
  const reverse=semanticGeometry([...projection.edges].reverse(),styles,[relation]);
  assert.deepEqual([...reverse.bySegment.keys()].sort(),[...geometry.bySegment.keys()].sort());
  assert.equal(semanticGeometry(projection.edges,styles,[{...relation,mailuoSemantics:undefined}]),undefined);
  assert.equal(semanticGeometry(projection.edges,styles,[{...relation,mailuoSemantics:{items:[relation.mailuoSemantics.items[0]]}}]),undefined);
});

test('one caption names each assertion and keeps multiplicity without a second count button',()=>{
  assert.equal(semanticCaption(['师生','秘密合伙人']),'师生 · 秘密合伙人');
  assert.equal(semanticCaption(['通信','师生','共同研究','师生','校订']),'通信 · 师生 × 2 · 共同研究 +1');
  assert.equal(semanticCaption(['师生','师生']),'师生 × 2');
  assert.equal(semanticCaption(['长'.repeat(100),'相遇']),'长'.repeat(20)+'… +1');
  assert.equal(semanticCaption(['🐈'.repeat(40),'同行']),'🐈'.repeat(20)+'… +1');
});
test('short titles are resolved per assertion. A missing third person may never turn a group into a binary pair',()=>{
  const styles=new Map(projection.edges.map(edge=>[edge.renderId,{widthPx:2,color:'#ccc',opacity:.8}]));
  const data=structuredClone(relation);
  const [letter,teaching]=data.mailuoSemantics.items;
  letter.fields.title='来信讨论排印';
  const geometry=()=>semanticGeometry(projection.edges,styles,[data],type=>type==='teaching'?'师生':'通信','title');
  const result=geometry();
  assert.equal(result.displays.size,2);
  for(const [key,display] of result.bySegment){
    assert.equal(result.styles.get(key).semanticTitle,'来信讨论排印 · 师生');
    assert.equal(display.completePair,true);
  }
  teaching.roles.student.push('person:c');
  for(const display of geometry().displays.values())assert.equal(display.completePair,false);
});
