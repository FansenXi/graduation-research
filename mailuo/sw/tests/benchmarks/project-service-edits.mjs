// Run with node --expose-gc from a built sw checkout. Exercises real local
// project authority, including exact-byte checks and atomic file publication.
import {mkdtemp,readFile,stat,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const {LocalProjectAuthority}=await import(pathToFileURL(resolve('tools/local-project-authority.mjs')));
const bytes=await readFile('../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj');
const root=await mkdtemp(join(tmpdir(),'mailuo-edit-service-'));
const count=Number(process.argv[2]??6);
assert(Number.isSafeInteger(count)&&count>0);
const cpu=()=>{const t=process.cpuUsage();return (t.user+t.system)/1000;};
const hash=b=>createHash('sha256').update(b).digest('hex');
try{
  const project=new LocalProjectAuthority(root);
  const {sessionId,clientId,workspace}=await project.open(bytes);
  const viewId=workspace.views[0].id,layerId='manual';
  const req={expectedRevision:0,requestId:'layer',intent:{viewId,action:{type:'add-layer',name:'编辑练习',id:layerId,autoLayout:false}}};
  const layer=await project.previewLayerAction(sessionId,clientId,req);
  const created=await project.commitLayerAction(sessionId,clientId,{...req,intent:layer.intent,previewId:layer.previewId});
  const samples=[];
  for(let n=1;n<=count;n++){
    const name='附图'+n, position={x:30+n*75,y:50};
    const intent={viewId,input:{target:{kind:'existing',layerId,visible:true},position,name}};
    const request={requestId:'add-'+n,intent,expectedRevision:n};
    const start=performance.now(), c0=cpu();
    const plan=await project.previewCanvasNode(sessionId,clientId,request);
    const c1=cpu();
    const result=await project.commitCanvasNode(sessionId,clientId,{...request,previewId:plan.previewId,intent:plan.intent});
    const c2=cpu(),elapsed=performance.now()-start;
    const live=result.workspace.views[0].authoredDisplay;
    assert.equal(result.revision,n+1);
    assert.equal(result.workspace.records.length,created.workspace.records.length+n);
    assert.equal(result.workspace.records.find(row=>row.id===plan.recordId)?.fields.name,name);
    const node=live.nodeDisplays.find(display=>display.id===plan.displayId);
    assert.equal(node.entityId,plan.recordId);assert.equal(node.layerId,layerId);
    assert.deepEqual(node.position,position);
    // A WeakRef target survives to the end of its current JS turn. Sample
    // idle retention after yielding, outside the latency measurement.
    await new Promise(resolve=>setImmediate(resolve));
    global.gc?.();
    const {heapUsed,external}=process.memoryUsage();
    const generation=await stat(join(root,sessionId,'history',String(n+1).padStart(16,'0')+'.json'));
    samples.push({n,cpuPreview:c1-c0,cpuCommit:c2-c1,elapsed,heapUsed,external,generation:generation.size});
  }
  console.log(JSON.stringify({version:process.version,input:hash(bytes),gc:!!global.gc,samples}));
}finally{await rm(root,{recursive:true,force:true});}
