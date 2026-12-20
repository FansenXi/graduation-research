import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {decodeProject} from '../../dist/project-files/src/index.js';
import {authoredLayerDestinations} from '../../dist/view-engine/src/index.js';

const bundle=await build({stdin:{contents:`
  export * from './apps/web-react/src/preview-reading.ts';
  export * from './apps/web-react/src/preview-trail.ts';
  export * from './apps/web-react/src/visit-stack.ts';
`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false});
const {nodeDisplayRenderId,readingContextOf,planPreviewReading,withReadingTrail,visitsFrom}=
  await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const file=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
const {workspace,manifest}=await decodeProject(await readFile(file));
const viewId=manifest.defaultViewId,viewScope='session';
const original=workspace.views.find(view=>view.id===viewId).authoredDisplay;
const light='four:discoveries:guide-light',gravity='four:discoveries:guide-gravity';
const prism='four:events:r-prism',newton='four:people:r-isaac',halley='four:people:r-halley';
const decision='four:events:r-decision1686',letter='four:works:r-opticalletter',edition='four:works:r-principia';
const errata='four:works:r-newton-halley-1686-10-18';
const render=id=>nodeDisplayRenderId(viewId,id);
const route=(sourceDisplayId,landingDisplayId,direction='enter')=>
  ({kind:'route',direction,sourceDisplayId,landingDisplayId,viewScope});
const walk=[route(light,prism),route(prism,newton)];
function read(selectedDisplayId,visits,config=original,scope='pyramid'){
  const routes=['enter','exit'].flatMap(direction=>authoredLayerDestinations(config,selectedDisplayId,direction)
    .map(({node,layer,route})=>({direction,node,layer,mappingIds:[route.id]})));
  const plan=planPreviewReading({config,viewId,selectedDisplayId,scope,routes});
  const initial=readingContextOf(plan);
  const result=withReadingTrail(initial,plan,config,viewId,viewScope,visits);
  assert.equal(result.targetRenderIds,initial.targetRenderIds,'only current authored destinations are clickable');
  assert.equal(result.nextRenderId,initial.nextRenderId,'author keeps control over wheel and step buttons');
  assert.equal(result.previousRenderId,result.trailRenderIds?.at(-1));
  return result;
}

test('two topics meet at Newton with the same default step and different shared works',()=>{
  const optics=read(newton,walk);
  assert.deepEqual(read(newton,visitsFrom(walk)),optics);
  const motion=read(newton,[route(gravity,newton)]);
  assert.deepEqual(optics.trailRenderIds,[light,prism].map(render));
  assert.deepEqual([...optics.relatedRenderIds],[render(letter)]);
  assert.deepEqual([...motion.relatedRenderIds],[render(edition)]);
  assert.equal(optics.nextRenderId,render(errata));
  assert.equal(motion.nextRenderId,render(errata));
  assert.deepEqual(read(letter,[...walk,route(newton,letter)]).trailRenderIds,[light,prism,newton].map(render));
});

test('an earlier topic remains on the trail even when it is not a direct route from Halley',()=>{
  const person=read(halley,[route(gravity,decision),route(decision,halley)]);
  assert.deepEqual(person.trailRenderIds,[gravity,decision].map(render));
  assert.ok(!person.targetRenderIds.has(render(gravity)));
  assert.ok(person.relatedRenderIds.has(render(edition)));
});

test('free jumps, lookups, view changes and same-layer substitutions keep Back but break the line',()=>{
  for(const kind of ['inspect','lookup']){
    assert.equal(read(newton,[{...walk[1],kind}]).trailRenderIds,undefined);
    assert.deepEqual(read(newton,[{...walk[0],kind},walk[1]]).trailRenderIds,[render(prism)]);
  }
  assert.equal(read(newton,[...walk.slice(0,1),{...walk[1],viewScope:'other'}]).trailRenderIds,undefined);
  assert.equal(read(halley,walk).trailRenderIds,undefined);
  assert.equal(read(newton,walk,original,'focus').trailRenderIds,undefined);
});

test('reversing and branching erases the loop without erasing the saved visits',()=>{
  const visits=[...walk,route(newton,prism,'exit'),route(prism,letter)];
  const saved=structuredClone(visits);
  assert.deepEqual(read(letter,visits).trailRenderIds,[light,prism].map(render));
  assert.deepEqual(read(prism,visits.slice(0,3)).trailRenderIds,[render(light)]);
  assert.deepEqual(read(newton,visits.slice(0,2)).trailRenderIds,[light,prism].map(render));
  assert.deepEqual(visits,saved);
});

test('removed, reversed or duplicate mappings never supply a trail, even for the same record',()=>{
  const config=structuredClone(original);
  const last=config.transitions.find(t=>t.upperNodeDisplayId===prism&&t.lowerNodeDisplayId===newton);
  config.transitions.push({...last,id:'duplicate'});
  assert.equal(read(newton,walk,config).trailRenderIds,undefined);
  config.transitions=config.transitions.filter(t=>t.id!==last.id&&t.id!=='duplicate');
  assert.equal(read(newton,walk,config).trailRenderIds,undefined);
  assert.equal(read(newton,[route(prism,newton,'exit')]).trailRenderIds,undefined);
  config.nodeDisplays.push({...config.nodeDisplays.find(n=>n.id===newton),id:'other-newton'});
  assert.equal(read('other-newton',walk,config).trailRenderIds,undefined);
});
