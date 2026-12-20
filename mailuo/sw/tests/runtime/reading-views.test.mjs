import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {decodeProject} from '../../dist/project-files/src/index.js';

const result=await build({entryPoints:['apps/web-react/src/reading-views.ts'],platform:'node',format:'esm',bundle:true,write:false});
const {recordPlaces,readingViews,otherLocations,groupReadingLocations,readingLayerLabel}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
const input=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
const {workspace,manifest}=await decodeProject(await readFile(input));
const keyed=items=>new Map(items.map(item=>[item.id,item]));
const graph={records:keyed(workspace.records),relations:keyed(workspace.relations)};
const letter='r:newton-halley-1686-10-18';
const network=workspace.views.find(view=>view.id==='view:network');

test('letter lookup chooses the five-participant occurrence, preserving the other locations and authored visibility',()=>{
  const before=structuredClone(workspace.views);
  const options=otherLocations(readingViews(workspace.views,graph,letter),manifest.defaultViewId);
  assert.equal(options.length,3);
  assert.equal(options[0].viewLabel,'从观测到出版');
  assert.equal(options[0].layerLabel,'《原理》：写作与付印');
  assert.equal(options[0].participants,5);
  assert.equal(options.find(x=>x.node.layerId==='layer:overview').participants,4);
  assert.ok(options.every(x=>x.node.entityId===letter&&x.viewId!==manifest.defaultViewId));
  assert.deepEqual(workspace.views,before);
});

test('no matching display means an overview, even if there is a similarly named record',()=>{
  const [view]=readingViews([network],graph,'another-letter');
  assert.equal(view.firstLayerId,'layer:overview');
  assert.equal(view.stack,true);
  assert.deepEqual(view.locations,[]);
  assert.deepEqual(readingViews([{id:'plain'}],graph,letter),[]);
  const missing={...graph,records:new Map(graph.records)};
  missing.records.delete(letter);
  assert.deepEqual(readingViews([network],missing,letter)[0].locations,[]);
});

test('repeated roles cannot outweigh additional participants, and duplicate occurrences remain distinguishable',()=>{
  const view=structuredClone(network),config=view.authoredDisplay;
  const intro=config.nodeDisplays.find(n=>n.layerId==='layer:overview'&&n.entityId===letter);
  const rel=config.relationDisplays.find(r=>r.branches.some(b=>b.nodeDisplayId===intro.id));
  for(let i=0;i<4;i++)rel.branches.push({...rel.branches[0],id:'extra-'+i,role:'other-'+i});
  config.nodeDisplays.push({...intro,id:'second-copy'});
  const [v]=readingViews([view],graph,letter);
  assert.equal(v.locations[0].node.layerId,'layer:principia');
  assert.equal(v.locations[1].participants,4);
  assert.deepEqual(v.locations.slice(1).map(x=>x.layerLabel),['开卷导览 · 第 1 处','开卷导览 · 第 2 处']);
});

test('the same-record lookup never needs a declared cross-layer navigation route',()=>{
  const view=structuredClone(network);
  view.authoredDisplay.transitions=[];
  const [v]=readingViews([view],graph,letter);
  assert.equal(v.locations.length,2);
  assert.deepEqual(view.authoredDisplay.transitions,[]);
});

test('the history distinguishes Halley in the opening and printing layers of the same view',()=>{
  assert.equal(readingLayerLabel(network,'layer:overview','display:overview:halley'),'开卷导览');
  assert.equal(readingLayerLabel(network,'layer:principia','display:principia:halley'),'《原理》：写作与付印');
  assert.equal(readingLayerLabel(network,'layer:overview'),'开卷导览');
  assert.equal(readingLayerLabel(network,'missing-layer'),'');
  assert.equal(readingLayerLabel({id:'plain'},'layer:overview'),'');
});

test('history and cross-view links share authored occurrence order even after ranking by coverage',()=>{
  const view=structuredClone(network),config=view.authoredDisplay;
  for(const layer of config.layers)if(['layer:overview','layer:principia'].includes(layer.id))layer.name='书信';
  const original=config.nodeDisplays.find(n=>n.layerId==='layer:principia'&&n.entityId===letter);
  config.nodeDisplays.unshift({...original,id:'unconnected-copy'});
  const [v]=readingViews([view],graph,letter);
  assert.equal(v.locations[0].node.id,original.id);
  assert.deepEqual(v.locations.map(x=>x.layerLabel),[
    '书信 · 同名第 2 个 · 第 2 处','书信 · 同名第 1 个','书信 · 同名第 2 个 · 第 1 处',
  ]);
  for(const {node,layerLabel} of v.locations)assert.equal(readingLayerLabel(view,node.layerId,node.id),layerLabel);
  assert.equal(readingLayerLabel(view,'layer:overview',original.id),'书信 · 同名第 1 个');
  assert.equal(readingLayerLabel(view,'layer:principia','unknown'),'书信 · 同名第 2 个');
});

test('every view supplies one direct destination; disclosure is only for repeated occurrences',()=>{
  const input=['n','n','p','n','h','p'].map((viewId,i)=>({viewId,viewLabel:'同名读法',node:{id:String(i)}}));
  const {primary,others}=groupReadingLocations(input);
  assert.deepEqual(primary,[input[0],input[2],input[4]]);
  assert.deepEqual(others,[input[1],input[3],input[5]]);
  const locations=otherLocations(readingViews(workspace.views,graph,'r:principia'),manifest.defaultViewId);
  const edition=groupReadingLocations(locations);
  assert.equal(edition.primary.length,2);
  assert.equal(edition.primary[0].viewId,'view:network');
  assert.equal(edition.primary[1].viewId,'view:principia-reading');
  assert.equal(edition.others.length,1);
  assert.equal(edition.others[0].viewId,'view:network');
});

test('shared occurrences include hidden and folded locations, with numbering local to each layer and view',()=>{
  const view=structuredClone(network),config=view.authoredDisplay;
  const node=config.nodeDisplays.find(n=>n.entityId===letter),layer=config.layers.find(l=>l.id===node.layerId);
  layer.visible=false;
  const parent={...node,id:'parent',entityId:'another-record',mailuoCollapsed:true};
  const child={...node,id:'another-place',mailuoParentDisplayId:parent.id};
  config.nodeDisplays.push(parent,child);
  const copy={...structuredClone(view),id:'copy',label:'副本'};
  const items=recordPlaces([view,copy],letter);
  assert.equal(items.length,2*config.nodeDisplays.filter(n=>n.entityId===letter).length);
  const matches=items.filter(item=>item.displayId===child.id);
  assert.deepEqual(matches.map(item=>item.viewId),[view.id,copy.id]);
  assert.ok(matches.every(p=>p.hidden&&p.folded&&p.layerLabel.endsWith('第 2 处')));
  assert.ok(items.filter(item=>item.displayId===node.id).every(p=>p.hidden&&!p.folded&&p.layerLabel.endsWith('第 1 处')));
  assert.deepEqual(recordPlaces([view],'absent'),[]);
});
