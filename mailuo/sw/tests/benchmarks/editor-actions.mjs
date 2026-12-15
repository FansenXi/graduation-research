// Run from a built sw checkout. The same script can target two builds:
// node /path/to/editor-actions.mjs [rounds] [priorEdits] > actions.json
// Each round extends one session. Measure the public service calls only.
// Payload setup, result checks, export and reconnect are outside the timers.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const load=path=>import(pathToFileURL(resolve(path)));
const {LocalProjectAuthority}=await load('tools/local-project-authority.mjs');
const {decodeProject}=await load('dist/project-files/src/index.js');
const {inspectLiveStyle}=await load('dist/workspace-commands/src/live-style-intent.js');
const rounds=Number(process.argv[2]??5),priorEdits=Number(process.argv[3]??0);
assert.ok(Number.isSafeInteger(priorEdits)&&priorEdits>=0);
assert.ok(Number.isSafeInteger(rounds)&&rounds>0);
const source='../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj';
const bytes=await readFile(source);
const {manifest,workspace:original}=await decodeProject(bytes);
const viewId=manifest.defaultViewId;
const display=w=>w.views.find(view=>view.id===viewId).authoredDisplay;
const byId=(items,id)=>items.find(row=>row.id===id);
const cpu=()=>{const t=process.cpuUsage();return (t.user+t.system)/1000;};
const root=await mkdtemp(join(tmpdir(),'mailuo-actions-'));
try{
  const service=new LocalProjectAuthority(root);
  const {sessionId,clientId,workspace}=await service.open(bytes);
  assert.deepEqual(workspace,original);
  let current=workspace,revision=0;
  // Build real undoable history without increasing the size of the graph.
  // Do not include setup, validation or reconnect time in the mixed sample.
  for(let step=0;step<priorEdits;step++){
    const row=byId(current.records,'guide:light'),value='校订 '+String(step).padStart(6,'0');
    const request={requestId:'prior-'+step,expectedRevision:revision};
    const intent={groupId:'prior-group-'+step,edits:[{kind:'record',id:row.id,typeId:row.typeId,field:'name',op:'set',value}]};
    const plan=await service.previewFieldIntent(sessionId,clientId,{...request,intent});
    const result=await service.commitFieldIntent(sessionId,clientId,{...request,previewId:plan.previewId,intent:plan.intent});
    assert.equal(result.revision,++revision);
    assert.equal(result.canUndo,true);
    assert.deepEqual(result.workspace,{...current,records:current.records.map(r=>r.id!==row.id?r:
      {...r,revision:(r.revision??0)+1,fields:{...r.fields,name:value}})});
    current=result.workspace;
  }
  const samples=[];
  for(let round=1;round<=rounds;round++){
    async function step(kind,route,input){
      const requestId=kind+'-'+round,base={requestId,expectedRevision:revision};
      const request={...base,...input};
      const start=performance.now(),c0=cpu();
      let plan,result,previewMs=0,cpuPreviewMs=0;
      if(route){
        plan=await service['preview'+route](sessionId,clientId,request);
        previewMs=performance.now()-start;
        cpuPreviewMs=cpu()-c0;
        result=await service['commit'+route](sessionId,clientId,{...base,previewId:plan.previewId,intent:plan.intent});
      }else result=await service.commit(sessionId,clientId,request);
      const elapsedMs=performance.now()-start,cpuMs=cpu()-c0;
      assert.equal(result.status,'committed',kind);
      assert.equal(result.revision,++revision,kind);
      assert.deepEqual(result.receipt,{requestId,committedRevision:revision,replayed:false});
      assert.equal(result.canUndo,true);
      assert.equal(result.canRedo,kind==='undo');
      if(route){
        assert.equal(plan.revision,base.expectedRevision);
        assert.ok(plan.previewId);
      }
      current=result.workspace;
      samples.push({round,kind,revision,previewMs,commitMs:elapsedMs-previewMs,elapsedMs,
        cpuPreviewMs,cpuCommitMs:cpuMs-cpuPreviewMs,cpuMs});
      return plan;
    }

    // Edit two existing entities. The three roles of the Principia relation,
    // all other fields and all references must survive a description change.
    for(const [kind,collection,id,field,value] of [
      ['record','records','guide:light','name','棱镜分光校样 '+round],
      ['relation','relations','rel:principia','description','《原理》校样 '+round],
    ]){
      const before=current,row=byId(before[collection],id);
      const edits=[{kind,id,typeId:row.typeId,field,op:'set',value}];
      await step(kind+'-field','FieldIntent',{intent:{groupId:kind+'-group-'+round,edits}});
      const edited={...row,revision:(row.revision??0)+1,fields:{...row.fields,[field]:value}};
      assert.deepEqual(current,{...before,[collection]:before[collection].map(r=>r.id===id?edited:r)});
    }

    const layerId='proofs-'+round,layerName='手稿校勘 '+round;
    const layers=display(current).layers;
    await step('layer-create','LayerAction',{intent:{viewId,action:{
      type:'add-layer',id:layerId,name:'手稿 '+round,autoLayout:false}}});
    const layer=byId(display(current).layers,layerId);
    assert.equal(layer.name,'手稿 '+round);
    assert.equal(layer.mailuoLayoutMode,'manual');
    assert.equal(layer.visible,true);
    assert.deepEqual(display(current).layers.filter(l=>l.id!==layerId),layers);
    await step('layer-rename','LayerAction',{intent:{viewId,groupId:'layer-'+round,
      action:{type:'rename-layer',id:layerId,name:layerName}}});
    assert.deepEqual(byId(display(current).layers,layerId),{...layer,name:layerName});

    const nodes=[];
    for(const [label,x] of [['原稿',-100],['校稿',100]]){
      const name=label+' '+round,position={x,y:0},before=current;
      const input={name,position,target:{kind:'existing',layerId,visible:true}};
      const {displayId,recordId}=await step('node-create-'+(nodes.length+1),'CanvasNode',{intent:{viewId,input}});
      assert.equal(current.records.length,before.records.length+1);
      assert.equal(byId(current.records,recordId).fields.name,name);
      const node=byId(display(current).nodeDisplays,displayId);
      assert.equal(node.entityId,recordId);
      assert.equal(node.layerId,layerId);
      assert.deepEqual(node.position,position);
      assert.equal(node.fixed,true);
      nodes.push(node);
    }
    const [from,to]=nodes;
    const delta={x:24,y:36};
    await step('position','PositionOffset',{intent:{viewId,items:[{nodeDisplayId:from.id,position:from.position}],delta}});
    const moved=byId(display(current).nodeDisplays,from.id);
    assert.deepEqual(moved,{...from,position:{x:from.position.x+delta.x,y:from.position.y+delta.y}});
    assert.deepEqual(byId(display(current).nodeDisplays,to.id),to);

    const anchor={kind:'node',nodeDisplayId:from.id};
    const operation={type:'view.style.set',viewId,kind:'node',target:{scope:'node-display',nodeDisplayId:from.id},
      property:'shape',value:'diamond'};
    const before=inspectLiveStyle(current,operation,anchor);
    await step('node-style','LiveStyle',{groupId:'style-'+round,intent:{operation,anchor,before}});
    assert.equal(inspectLiveStyle(current,operation,anchor).value,'diamond');

    const prior=current;
    await step('link-create','CanvasLink',{intent:{viewId,sourceDisplayId:from.id,targetDisplayId:to.id,selection:{kind:'new'}}});
    const added=current.relations.filter(r=>!byId(prior.relations,r.id));
    assert.equal(added.length,1);
    const [link]=added;
    assert.deepEqual(link.roles,{source:[from.entityId],target:[to.entityId]});
    assert.deepEqual(current.relations.filter(r=>r.id!==link.id),prior.relations);
    const appearances=display(current).relationDisplays.filter(d=>d.relationId===link.id);
    assert.equal(appearances.length,1);
    assert.equal(appearances[0].layerId,layerId);
    assert.deepEqual(appearances[0].branches.map(b=>[b.role,b.nodeDisplayId,b.participantId]),
      [['source',from.id,from.entityId],['target',to.id,to.entityId]]);
    const linked=current;
    await step('link-delete','Deletion',{kind:'relation',intent:{
      type:'relation.delete-with-displays',id:link.id,expectedRelationRevision:link.revision??0}});
    assert.deepEqual(current.relations,prior.relations);
    assert.deepEqual(display(current).relationDisplays,display(prior).relationDisplays);
    assert.deepEqual(current.records,prior.records);
    const deleted=current;
    await step('undo',null,{action:{kind:'undo'}});
    assert.deepEqual(current,linked);
    await step('redo',null,{action:{kind:'redo'}});
    assert.deepEqual(current,deleted);
    assert.deepEqual(current.sources,original.sources);
    console.error('round',round,'revision',revision);
  }
  const output=await service.export(sessionId,clientId,revision);
  assert.deepEqual((await decodeProject(output.bytes)).workspace,current);
  const reopened=await new LocalProjectAuthority(root).connect(sessionId);
  assert.equal(reopened.revision,revision);
  assert.deepEqual(reopened.workspace,current);
  assert.deepEqual(await readFile(source),bytes);
  console.log(JSON.stringify({version:process.version,input:createHash('sha256').update(bytes).digest('hex'),
    rounds,priorEdits,revision,records:current.records.length,relations:current.relations.length,layers:display(current).layers.length,samples}));
}finally{await rm(root,{recursive:true,force:true});}
