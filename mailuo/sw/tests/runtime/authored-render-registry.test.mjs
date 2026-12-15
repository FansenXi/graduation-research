import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {planAuthoredSpatial,composePreparedAuthoredSpatial,prepareAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';
import {decodeProject} from '../../dist/project-files/src/project-codec.js';

// Use the same public Web resolvers as the canvas and the independent draft path.
const result=await build({stdin:{resolveDir:process.cwd(),contents:
  "export * from './apps/web-react/src/authored-node-styles.ts'; export * from './apps/web-react/src/authored-edge-styles.ts';"},
  bundle:true,format:'esm',platform:'node',write:false});
const {authoredNodeLabel,buildAuthoredCanvasNodeStyles,buildAuthoredCanvasEdgeStyles,resolveAuthoredCanvasEdgeStyles,
  resolveAuthoredNodePaint,resolveAuthoredEdgePaint}=await import(
  'data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const byId=items=>new Map(items.map(item=>[item.id,item]));
function input(data){
  const {records,relations,sources,schema,views}=data;
  return {view:views[0],snapshot:{records:byId(records),relations:byId(relations),sources:byId(sources)},schema};
}
function styled(){
  const {view,schema,snapshot}=input(structuredClone(fixture));
  const record=snapshot.records.get('person:a');
  record.fields.measure={value:8,unit:'kg'};record.fields.origin='source:letter';
  schema.recordTypes[0].fields.push({id:'measure',dataType:'quantity'},{id:'origin',dataType:'source-reference'});
  const label=fieldId=>({fields:[{fieldId,fallback:'缺失'}]});
  view.authoredStyles={format:'mailuo-authored-styles',version:1,node:{defaults:{fill:'#314159',labels:{
    overview:label('measure'),detail:label('origin'),selected:label('name'),
  }}},edge:{defaults:{roleLabels:true,color:'#556677'}}};
  return {view,schema,snapshot};
}
function compareResolvers({view,snapshot,schema},registry){
  const reference={recordName:id=>snapshot.records.get(id)?.fields.name,sourceName:id=>snapshot.sources.get(id)?.title};
  const roleName=(relation,role,semantic)=>[relation,role,semantic].join('/');
  const nodes=buildAuthoredCanvasNodeStyles(view,snapshot,schema,reference,registry);
  const edges=resolveAuthoredCanvasEdgeStyles(registry,roleName);
  assert.deepEqual(nodes,buildAuthoredCanvasNodeStyles(view,snapshot,schema,reference));
  assert.deepEqual(edges,buildAuthoredCanvasEdgeStyles(view,snapshot.records,[...snapshot.relations.values()],roleName));
  const paint=resolveAuthoredNodePaint(view,snapshot,schema,reference,registry);
  assert.equal(paint?.issues,nodes?.issues);
  assert.deepEqual([...(paint?.styles.keys()??[])],[...(nodes?.styles.keys()??[])]);
  for(const [id,full] of nodes?.styles??[]){
    const drawn=paint.styles.get(id);
    for(const key of ['shape','fill','stroke','fieldRoles'])assert.deepEqual(drawn[key],full[key]);
    for(const stage of ['overview','detail','selected']){
      assert.deepEqual(drawn.stages[stage].label?.fields,full.stages[stage].label?.fields);
      assert.equal(authoredNodeLabel(drawn,stage,'记录标题','分组'),authoredNodeLabel(full,stage,'记录标题','分组'));
    }
  }
  const {resolutions,...expected}=edges;
  assert.deepEqual(resolveAuthoredEdgePaint(registry,roleName),expected);
  return {nodes,edges};
}
const sample=styles=>[...styles.styles.values()].find(item=>item.stages.overview.nodeDisplayId==='node:a:letters');

test('drawing uses detached captions and arrow roles without reading complete inspector snapshots',()=>{
  const current=styled(),{view,snapshot,schema}=current;
  const defaults=view.authoredStyles.node.defaults;
  defaults.labels.overview={fields:[{fieldId:'origin'},{fieldId:'measure'}],separator:' / ',extension:{notes:['保留']}};
  delete defaults.labels.detail;
  Object.assign(view.authoredStyles.edge.defaults,{name:'来信',direction:{fromRole:'sender',toRole:'recipient'},line:'dotted',widthPx:4,opacity:.32});
  const {registry}=planAuthoredSpatial(current);
  const fail=()=>assert.fail('drawing read an inspector snapshot');
  const light={...registry,styles:{...registry.styles,resolveNode:fail,resolveEdge:fail}};
  const refs={recordName:()=>'',sourceName:()=> '信件'};
  const draw=()=>sample(resolveAuthoredNodePaint(view,snapshot,schema,refs,light));
  const result=draw();
  assert.equal(result.stages.detail.label.text,'信件 / 8 kg');
  assert.equal(authoredNodeLabel(result,'detail','甲'),'甲 · 信件 / 8 kg');
  result.stages.detail.label.fields[0].value='误改';
  result.stages.detail.style.fill='#000000';
  assert.equal(draw().stages.detail.label.fields[0].value,'信件');
  const original=registry.styles.resolveNode({nodeDisplayId:'node:a:letters',stage:'detail'});
  assert.equal(original.style.fill,'#314159');
  assert.equal(original.label.fields[0].value,'source:letter');
  assert.deepEqual(original.style.labels.overview.extension.notes,['保留']);
  const edges=resolveAuthoredEdgePaint(light,(_,role)=>role).styles;
  assert.deepEqual(new Set([...edges.values()].map(s=>s.arrow)),new Set(['to-source','to-target','none']));
  for(const item of edges.values()){
    assert.equal(item.widthPx,4);assert.equal(item.pattern,'dotted');assert.equal(item.opacity,.32);
    assert.equal(item.roleLabel,'来信 · '+item.selectionRoleLabel);
  }
  const legacy={...registry,styles:{...registry.styles,edgePaint:undefined,nodePaint:undefined}};
  assert.deepEqual(resolveAuthoredEdgePaint(legacy),resolveAuthoredEdgePaint(light));
  assert.equal(sample(resolveAuthoredNodePaint(view,snapshot,schema,refs,legacy)).stages.detail.label.text,'信件 / 8 kg');
  compareResolvers(current,registry);
});

test('one full registry drives all label stages and branches while session masks and folds remain independent',async()=>{
  const current=styled(),{view,snapshot}=current;
  const config=view.authoredDisplay;
  config.layers[1].visible=false;
  config.nodeDisplays[0].mailuoCollapsed=true;
  config.nodeDisplays[1].mailuoParentDisplayId=config.nodeDisplays[0].id;
  const expected=projectAuthoredView(view,snapshot,{sessionRevealedLayerIds:new Set(config.layers.map(l=>l.id)),includeCollapsedTopics:true});
  const plan=planAuthoredSpatial(current);
  assert.deepEqual(plan.registry.projection,expected.projection);
  const {nodes,edges}=compareResolvers(current,plan.registry);
  assert.equal(nodes.styles.size,4);assert.equal(edges.styles.size,6);
  const a=sample(nodes);
  assert.equal(a.stages.overview.label.text,'8 kg');assert.equal(a.stages.detail.label.text,'通信来源');
  assert.equal(a.stages.selected.label.text,'甲');
  const prepared={...plan.base,layout:await plan.layout()};
  const records=opts=>composePreparedAuthoredSpatial(prepared,opts).graph.nodes.filter(node=>node.kind==='record').length;
  assert.equal(records({}),1);
  assert.equal(records({revealedNodeDisplayIds:new Set(['node:b:letters'])}),2);
  assert.equal(records({sessionRevealedLayerIds:new Set(['layer:people'])}),3);
  assert.equal(records({}),1);
  assert.deepEqual(plan.registry.projection,expected.projection);
  assert.deepEqual(await prepareAuthoredSpatial(current),prepared);
});

test('identical geometry reuses only layout, refreshing record fields, references and edge overrides',async()=>{
  const current=styled(),first=planAuthoredSpatial(current),layout=await first.layout();
  const old=compareResolvers(current,first.registry);
  current.snapshot.records.get('person:a').fields.measure.value=9;
  current.snapshot.sources.get('source:letter').title='更名后的来源';
  current.view.authoredStyles.edge.defaults.color='#ffffff';
  const changed=planAuthoredSpatial(current);
  assert.equal(first.base.layoutKey,changed.base.layoutKey);
  assert.equal(await changed.layout({...first.base,layout}),layout);
  const fresh=compareResolvers(current,changed.registry);
  assert.equal(sample(fresh.nodes).stages.detail.label.text,'更名后的来源');
  assert.equal(sample(fresh.nodes).stages.overview.label.text,'9 kg');
  assert.equal(sample(old.nodes).stages.overview.label.text,'8 kg');
  assert.ok([...fresh.edges.styles.values()].every(s=>s.color==='#ffffff'));
  assert.ok([...old.edges.styles.values()].every(s=>s.color==='#556677'));
  // Neither source mutation nor editing a returned result can modify the resolver cache.
  sample(fresh.nodes).stages.overview.label.text='屏幕草稿';
  assert.equal(sample(compareResolvers(current,changed.registry).nodes).stages.overview.label.text,'9 kg');
  assert.equal(first.registry.styles.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'}).label.text,'8 kg');
});

test('foreign style extensions and unresolved bindings keep the same diagnostics as standalone resolution',()=>{
  const current=styled(),view=current.view;
  view.authoredStyles.edge.displays=[{displayId:'gone',style:{color:'#434343'}}];
  const problem=compareResolvers(current,planAuthoredSpatial(current).registry);
  assert.equal(problem.edges.warningCount,1);
  view.authoredStyles={format:'foreign',version:2};
  assert.equal(compareResolvers(current,planAuthoredSpatial(current).registry).edges.status,'occupied');
  delete view.authoredStyles;
  assert.equal(compareResolvers(current,planAuthoredSpatial(current).registry).edges.status,'absent');
});

test('Newton full styles, cross-layer warnings and role names match separate canvas preparation',async()=>{
  const src=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const {workspace}=await decodeProject(await readFile(src));
  for(const view of workspace.views){
    const current={...input(workspace),view};
    const plan=planAuthoredSpatial(current);
    const {edges}=compareResolvers(current,plan.registry);
    assert.ok(edges.styles.size>0);
    assert.equal(edges.styles.size,plan.registry.projection.edges.length);
  }
});
