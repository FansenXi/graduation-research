import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {decodeProject} from '../../dist/project-files/src/project-codec.js';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/index.js';
import {authoredReadingRoutes} from '../../dist/view-engine/src/authored-reading-routes.js';

const root=new URL('../../apps/web-react/src/',import.meta.url);
const require=createRequire(root),{createElement}=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const bundle=await build({stdin:{resolveDir:fileURLToPath(root),contents:
  "export {ReadingDestinations} from './ReadingDestinations'; export {readingRouteNames,readingEvidenceName} from './reading-route-names'"},
  platform:'node',format:'cjs',jsx:'automatic',packages:'external',bundle:true,write:false});
const result={exports:{}};
new Function('module','exports','require',bundle.outputFiles[0].text)(result,result.exports,require);
const {readingRouteNames,readingEvidenceName,ReadingDestinations}=result.exports;
const file=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
const project=await decodeProject(await readFile(file));
const {views,editor}=await decodeWorkspaceV3(JSON.stringify(project.workspace));
const view=views.find(v=>v.id==='view:three-discoveries'),snapshot=editor.snapshot;
const routes=(v,from,graph=snapshot)=>authoredReadingRoutes({config:v.authoredDisplay,viewId:v.id,
  nodeDisplayId:from,graph,schema:editor.schema,allowIncompleteRelations:true});
const prediction='local:display:events:local-event-comet-prediction',halley='four:people:r-halley';
const link=routes(view,prediction).find(route=>route.node.id===halley);

test('all 20 saved Newton branch names describe existing transitions in both directions without editing the view or suppressing diagnostics',()=>{
  const before=structuredClone(view);
  const names=readingRouteNames(view,snapshot,'name');
  const issues=prepareAuthoredStyles(view,snapshot).issues;
  const expected=new Map();
  for(const issue of issues){
    const d=view.authoredDisplay.relationDisplays.find(display=>display.id===issue.displayId);
    const branch=d.branches.find(b=>b.id===issue.branchId),other=d.branches.find(b=>b.id!==issue.branchId);
    const saved=view.authoredStyles.edge.displays.find(entry=>entry.displayId===d.id).branches.find(b=>b.branchId===branch.id);
    expected.set(JSON.stringify([branch.nodeDisplayId,other.nodeDisplayId]),saved.style.name);
    expected.set(JSON.stringify([other.nodeDisplayId,branch.nodeDisplayId]),saved.style.name);
  }
  assert.equal(expected.size,40);
  const actual=new Map();
  for(const source of view.authoredDisplay.nodeDisplays){
    for(const route of routes(view,source.id)){
      const caption=names(source.id,route);
      if(caption)actual.set(JSON.stringify([source.id,route.node.id]),caption);
    }
  }
  assert.deepEqual(actual,expected);
  assert.deepEqual(view,before);
  assert.equal(prepareAuthoredStyles(view,snapshot).issues.length,20);
});

test('the destination still names the actual participant and exposes the relation as secondary text only in reading',()=>{
  const options=routes(view,prediction).map(route=>({...route,id:route.node.id,renderId:route.node.id,prefix:'',
    label:snapshot.records.get(route.node.entityId).fields.name}));
  const render=source=>renderToStaticMarkup(createElement(ReadingDestinations,{options,source,onTravel:()=>{}}));
  const html=render({view,snapshot,displayId:prediction,labelField:'name'});
  assert.match(html,/aria-label="前往 人物 · 埃德蒙·哈雷"[^>]*aria-description="哈雷提出预言"/);
  assert.match(html,/>哈雷提出预言<\/small>/);
  assert.match(html,/>载于《彗星概要》<\/small>/);
  assert.doesNotMatch(render(undefined),/哈雷提出预言/);
});

test('stale, ambiguous and unsupported saved targets cannot label a route or create one',()=>{
  const names=readingRouteNames(view,snapshot,'name');
  assert.equal(names(prediction,{...link,evidence:[]}),undefined);
  assert.equal(names(prediction,{...link,mappingIds:['unrelated']}),undefined);
  assert.equal(names(prediction,{...link,direction:'exit'}),undefined);
  for(const mutate of [
    (cfg,display,style)=>style.branches[0].branchId='missing',
    (cfg,display,style)=>style.branches[0].style.name='stale',
    (cfg,display)=>display.branches[0].role='missing',
    (cfg,display)=>display.branches[1].role='missing',
    (cfg,display)=>display.branches[0].semanticId='missing',
    (cfg,display)=>display.branches[1].participantId='r:isaac',
    (cfg,display)=>display.branches.push({...display.branches[0],id:'another-anchor'}),
    cfg=>cfg.transitions.push({...cfg.transitions.find(t=>t.id===link.mappingIds[0]),id:'duplicate'}),
    cfg=>cfg.transitions=[],
  ]){
    const copy=structuredClone(view),cfg=copy.authoredDisplay;
    const display=cfg.relationDisplays.find(d=>d.id==='local:relation-display:prediction-halley');
    const style=copy.authoredStyles.edge.displays.find(s=>s.displayId===display.id);
    mutate(cfg,display,style);
    assert.equal(readingRouteNames(copy,snapshot,'name')(prediction,link),undefined,String(mutate));
    if(!cfg.transitions.length)assert.deepEqual(routes(copy,prediction),[]);
  }
});

test('a second display of the same person in the destination layer does not borrow the first caption',()=>{
  const copy=structuredClone(view),cfg=copy.authoredDisplay;
  cfg.nodeDisplays.push({...link.node,id:'other-halley'});
  cfg.transitions.push({id:'second',upperNodeDisplayId:prediction,lowerNodeDisplayId:'other-halley'});
  const other=routes(copy,prediction).find(r=>r.node.id==='other-halley');
  assert.deepEqual(other.evidence,link.evidence);
  const names=readingRouteNames(copy,snapshot,'name');
  assert.equal(names(prediction,other),undefined);
  assert.equal(names(prediction,link),'哈雷提出预言');
});


test('a destination can expose a shared judgment without turning it into another route',()=>{
  const displayId='four:discoveries:guide-comet',origin='guide:comet';
  const options=routes(view,displayId);
  const route=options.find(r=>r.node.entityId==='event:comet-return');
  const source={view,snapshot,displayId,labelField:'name'};
  const before=structuredClone(route);
  assert.equal(readingRouteNames(view,snapshot,'name')(displayId,route),undefined);
  assert.equal(readingEvidenceName(source,origin,route),'后来再次观测');
  assert.deepEqual(route,before);
  assert.equal(readingEvidenceName(source,'unrelated',route),undefined);
  assert.equal(readingEvidenceName(source,route.node.entityId,route),undefined);
  assert.equal(readingEvidenceName(source,origin,{...route,evidence:[]}),undefined);
  assert.equal(readingEvidenceName(source,origin,{...route,evidence:[...route.evidence,...route.evidence]}),undefined);
  const id=route.evidence[0].relationId,relation=snapshot.relations.get(id);
  for(const patch of [{mailuoRelationCompletion:{}},{fields:{}},{typeId:'other'},
    {roles:{a:[origin],b:[route.node.entityId,'someone']}},{mailuoSemantics:{items:[{},{}]}}]){
    const relations=new Map(snapshot.relations);relations.set(id,{...relation,...patch});
    assert.equal(readingEvidenceName({...source,snapshot:{...snapshot,relations}},origin,route),undefined);
  }
});

test('a saved cross-layer caption cannot reveal a judgment hidden on this display',()=>{
  const v=structuredClone(view);
  const display=v.authoredDisplay.relationDisplays.find(d=>d.id==='local:relation-display:prediction-halley');
  const relation=structuredClone(snapshot.relations.get(display.relationId));
  const first={id:'earlier',relationTypeId:relation.typeId,schemaVersion:relation.schemaVersion,fields:relation.fields,roles:relation.roles};
  relation.mailuoSemantics={format:'mailuo-relation-semantics',version:1,sourceRelationIds:[relation.id],items:[
    first,{...first,id:'later',fields:{name:'another name'}}]};
  const graph={...snapshot,records:snapshot.records,relations:new Map(snapshot.relations).set(relation.id,relation)};
  for(const b of display.branches)b.semanticId=first.id;
  display.mailuoVisibleSemanticIds=[first.id];
  assert.equal(readingRouteNames(v,graph,'name')(prediction,link),'哈雷提出预言');
  display.mailuoVisibleSemanticIds=['later'];
  assert.equal(readingRouteNames(v,graph,'name')(prediction,link),undefined);
});
