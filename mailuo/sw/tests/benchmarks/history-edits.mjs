// Run from a built sw checkout. One process and a fresh file store per sample.
// The same script can be passed by absolute path from two different revisions.
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const here=file=>pathToFileURL(resolve(file)).href;
const {createWorkspaceHistoryApi}=await import(here('dist/workspace-commands/src/index.js'));
const {createNodeWorkspaceHistoryStore}=await import(here('tools/workspace-history-node-store.mjs'));
const {decodeProject}=await import(here('dist/project-files/src/index.js'));
const bytes=await readFile('../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj');
const {workspace}=await decodeProject(bytes);
const hash=data=>createHash('sha256').update(data).digest('hex');
const folder=await mkdtemp(join(tmpdir(),'mailuo-bench-'));
const dir=join(folder,'history'),count=Number(process.argv[2]??6);
assert(Number.isSafeInteger(count)&&count>0);
try{
  const api=createWorkspaceHistoryApi(createNodeWorkspaceHistoryStore(dir));
  await api.startWorkspaceSession('history-bench',workspace);
  const samples=[];
  for(let n=1;n<=count;n++){
    const cpu=process.cpuUsage(),start=performance.now();
    const session=await api.loadWorkspaceSession('history-bench');
    const view=session.workspace.views[0],config=structuredClone(view.authoredDisplay);
    const entityId='bench:'+n;
    config.nodeDisplays.push({id:'display:'+n,entityId,layerId:config.layers[0].id,position:{x:100*n,y:100},fixed:true});
    const operations=[
      {type:'record.upsert',value:{id:entityId,typeId:'history.activity',schemaVersion:1,fields:{name:'校勘练习 '+n}}},
      {type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:config}]}
    ];
    const plan=await api.prepareHistoryAction(session,{requestId:'request:'+n,workspaceId:session.workspaceId,
      expectedRevision:session.revision,action:{kind:'edit',operations}});
    const {session:edited}=await api.commitHistoryAction(session,plan);
    const saved=await createNodeWorkspaceHistoryStore(dir).inspect();
    const {user,system}=process.cpuUsage(cpu),elapsed=performance.now()-start;
    assert.equal(saved.inspection.workspace.records.length,workspace.records.length+n);
    assert.equal(saved.record.serialized,api.serializeWorkspaceSession(edited));
    const generation=await readFile(join(dir,String(n).padStart(16,'0')+'.json'));
    samples.push({n,cpuMs:(user+system)/1000,elapsedMs:elapsed,bytes:generation.length,sha256:hash(generation)});
  }
  console.log(JSON.stringify({version:process.version,input:hash(bytes),samples}));
}finally{await rm(folder,{recursive:true,force:true});}
