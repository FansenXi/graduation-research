// Exercise the actual workspace component with a controllable adapter. The
// production journeys separately cover the real adapter and WebGL picture.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

const mocks={
  '../authored-edge-semantics.js':`export const semanticGeometry=()=>undefined;`,
  './spatial-adapter.js':`export function buildSpatialAdapter(input){
    window.__builds++;
    if(window.__adapterFails)throw Error('adapter failed');
    return {authoredLayers:!!input.authoredProjection,projection:{nodes:[],edges:[]},warnings:[],version:input.view.version};
  }`,
  './interaction/SpatialCanvas.js':`import React from 'react';
    export function SpatialCanvas({adapter,projectionPending,semanticZoom}){
      return React.createElement('div',{'data-canvas':adapter.version,'data-pending':String(projectionPending),'data-zoom':semanticZoom});
    }`,
  './motion-config.js':`export const useMotionConfig=()=>({});export const useReducedMotion=()=>false;`,
  '../authored-edge-styles.js':`export const buildAuthoredCanvasEdgeStyles=()=>({});export const resolveAuthoredCanvasEdgeStyles=()=>({});`,
  '../authored-node-styles.js':`export const authoredNodeLabel=()=>'';export const authoredNodeLabelStage=()=>'';`,
};
const harness=`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {SpatialWorkspace} from './apps/web-react/src/spatial/SpatialWorkspace.tsx';
  window.__renders=0;window.__builds=0;window.__adapterFails=false;
  const root=createRoot(document.getElementById('root'));
  const records=new Map(),relations=[],graph={nodes:[]};
  const scene={nodes:[],edges:[]},fixedView={id:'fixed',version:6};
  window.update=({scope='a',version=1,pending=false,authored=false,zoom=1}={})=>flushSync(()=>root.render(React.createElement(SpatialWorkspace,{
    view:scope==='fixed'?fixedView:{id:scope,version},viewScopeId:scope,projectionPending:pending,records,relations,graph,
    selectedId:null,level:'overview',semanticZoom:zoom,authoredProjection:authored?scene:undefined,inspectorOpen:false,
    onFallback:()=>{},onReady:()=>{},onSelect:()=>{},onSemanticZoom:()=>{},onLevelChange:()=>{},
  })));
`;
const plugin={name:'workspace-harness',setup(api){
  api.onResolve({filter:/.*/},args=>Object.hasOwn(mocks,args.path)?{path:args.path,namespace:'mock'}:null);
  api.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:mocks[args.path],loader:'js',resolveDir:process.cwd()}));
  api.onLoad({filter:/SpatialWorkspace\.tsx$/},async args=>{
    const source=await readFile(process.env.MAILUO_SPATIAL_SOURCE||args.path,'utf8');
    const marker='export function SpatialWorkspace(props:SpatialWorkspaceProps){';
    assert.ok(source.includes(marker));
    return {contents:source.replace(marker,marker+'window.__renders++;'),loader:'tsx',resolveDir:dirname(args.path)};
  });
}};
const bundle=await build({stdin:{contents:harness,resolveDir:process.cwd(),loader:'tsx'},plugins:[plugin],
  bundle:true,platform:'browser',format:'iife',write:false,define:{'process.env.NODE_ENV':'"production"'}});
const browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
try{
  const page=await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(()=>window.update());
  assert.equal(await page.locator('[data-canvas="1"]').count(),1);
  assert.deepEqual(await page.evaluate(()=>[window.__renders,window.__builds]),[1,1]);

  await page.evaluate(()=>window.update({version:2}));
  assert.equal(await page.locator('[data-canvas="2"]').count(),1);
  assert.deepEqual(await page.evaluate(()=>[window.__renders,window.__builds]),[2,2],
    'a successful rebuild must not schedule another workspace render');

  await page.evaluate(()=>window.update({version:3,pending:true}));
  assert.equal(await page.locator('[data-canvas="2"][data-pending="true"]').count(),1);
  await page.evaluate(()=>window.update({scope:'b',version:4,pending:true}));
  assert.equal(await page.getByText('正在构建三维知识空间…').count(),1);
  await page.evaluate(()=>window.update({scope:'b',version:4}));
  assert.equal(await page.locator('[data-canvas="4"]').count(),1);

  await page.evaluate(()=>{window.__adapterFails=true;window.update({scope:'b',version:5});});
  assert.equal(await page.getByRole('alert').count(),1);
  await page.evaluate(()=>window.update({scope:'b',version:5,pending:true}));
  assert.equal(await page.getByRole('alert').count(),1);
  await page.evaluate(()=>{window.__adapterFails=false;});
  await page.getByRole('button',{name:'重试'}).click();
  await page.locator('[data-canvas="4"][data-pending="true"]').waitFor({state:'attached'});
  await page.evaluate(()=>window.update({scope:'b',version:5}));
  assert.equal(await page.locator('[data-canvas="5"]').count(),1);
  const count=await page.evaluate(()=>window.__builds);
  for(const [authored,zoom,builds] of [[true,.62,1],[true,.12,1],[true,.79,1],[true,.8,2],
    [true,1.4,2],[true,.5,3],[false,.5,4],[false,.55,5]]){
    await page.evaluate(({authored,zoom})=>window.update({scope:'fixed',authored,zoom}),{authored,zoom});
    assert.equal(await page.evaluate(()=>window.__builds),count+builds,'scale should only rebuild an authored adapter across label stages');
    assert.equal(await page.locator('[data-canvas="6"]').getAttribute('data-zoom'),String(zoom),'camera receives the continuous scale');
  }
  console.log('workspace rebuild, pending scope, failure, retry and zoom stages passed');
}finally{await browser.close();}
