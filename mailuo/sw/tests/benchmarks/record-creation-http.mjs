// From a built checkout: node tests/benchmarks/record-creation-http.mjs [samples] [warmup]
// Times the real ProjectService and loopback HTTP authority; no browser or paint.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {build} from 'esbuild';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {createEmptyProject,encodeProject} from '../../dist/project-files/src/project-codec.js';

const samples=Number(process.argv[2]??20),warmup=Number(process.argv[3]??5);
assert.ok(Number.isSafeInteger(samples)&&samples>0&&Number.isSafeInteger(warmup)&&warmup>=0);
const root=fileURLToPath(new URL('../..',import.meta.url));
const bundled=await build({stdin:{contents:"export * from './apps/web-react/src/project-service.ts'; export * from './apps/web-react/src/project-client.ts';",resolveDir:root,sourcefile:'record-benchmark.ts'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {ProjectService,ProjectClient}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].contents).toString('base64'));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function layeredProject(count){
  const old=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  old.formatVersion='0.5.2';old.exchange={format:'mailuo-exchange',version:1};
  const workspace=await migrateWorkspaceV2ToV3(old),config=workspace.views[0].authoredDisplay;
  for(let i=2;i<count;i++){
    const id=`bench:record:${i}`;
    workspace.records.push({id,typeId:'fixture.person',schemaVersion:1,fields:{name:`名称 ${i}`}});
    config.nodeDisplays.push({id:`bench:display:${i}`,entityId:id,layerId:'layer:letters',position:{x:(i%20)*80,y:Math.floor(i/20)*80},fixed:true});
  }
  const bytes=Buffer.from(JSON.stringify(workspace));
  return encodeProject({manifest:{format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'测试工作区',resources:[{kind:'workspace',path:'workspace.json',size:bytes.length,sha256:digest(bytes)}]},resources:new Map([['workspace.json',bytes]])});
}
const directory=await mkdtemp(join(tmpdir(),'record-http-bench-')),token=randomUUID(),server=await createProjectServer({root:directory,token});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const nativeFetch=globalThis.fetch,base=`http://127.0.0.1:${server.address().port}`,calls=[];
const originals=Object.fromEntries(['document','sessionStorage','fetch'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)])),storage=new Map();
Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector:()=>({content:token})}});
Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)}});
Object.defineProperty(globalThis,'fetch',{configurable:true,value:(path,init)=>{const url=new URL(path,base);calls.push(url.pathname);return nativeFetch(url,init);}});
try{
  const scenarios=[];
  for(const count of [0,100]){
    const bytes=count?await layeredProject(count):await createEmptyProject('空工作区');
    async function connect(direct){
      const opened=await ProjectClient.open(bytes),snapshot=direct?opened.snapshot:{...opened.snapshot,capabilities:{directCanvasNode:true}};
      const host={sessionId:opened.client.sessionId,cacheKey:'project',revision:snapshot.revision,draftRevision:0,pendingDraft:true,readOnly:false,outcome:()=>{}};
      const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(opened.client,snapshot,snapshot.name);
      return {service,host,baseline:structuredClone(snapshot.workspace)};
    }
    const clients={direct:await connect(true),preview:await connect(false)},times={direct:[],preview:[]},requests={direct:[],preview:[]};
    for(let i=0;i<samples+warmup;i++){
      // Alternate order to reduce drift from runtime and filesystem warmup.
      for(const kind of i%2?['preview','direct']:['direct','preview']){
        const {service,host,baseline}=clients[kind],recordId=`user:${randomUUID()}`;
        const intent=count?{viewId:'view:layers',recordId,typeId:'fixture.person',fields:{name:'测试'},name:'测试',layerId:'layer:letters'}:
          {viewId:'default',recordId,fields:{},name:'测试'};
        const before=calls.length,start=performance.now();
        const plan=await service.previewRecordCreation(intent,()=>true),result=await service.commitRecordCreation(plan);
        const elapsed=performance.now()-start,n=calls.length-before;
        assert.equal(plan.direct===true,kind==='direct');assert.equal(n,kind==='direct'?1:2);
        assert.equal(result.workspace.editor.snapshot.records.get(recordId).fields.name,'测试');
        assert.equal(result.workspace.view.authoredDisplay.nodeDisplays.find(node=>node.entityId===recordId)?.layerId,plan.layerId);
        if(i>=warmup){times[kind].push(elapsed);requests[kind].push(n);}
        host.workspace=result.workspace;host.revision=result.state.revision;
        const undo=await service.edit({kind:'undo'});host.workspace=undo.workspace;host.revision=undo.state.revision;
        assert.deepEqual(undo.workspace.exchangeState.raw,baseline);
      }
    }
    const stats=values=>{const sorted=[...values].sort((a,b)=>a-b),at=q=>+sorted[Math.ceil(q*sorted.length)-1].toFixed(2);
      return {n:values.length,p50Ms:at(.5),p95Ms:at(.95),maxMs:+sorted.at(-1).toFixed(2),over50Ms:values.filter(x=>x>50).length};};
    scenarios.push({initialRecords:count,projectBytes:bytes.length,inputSha256:digest(bytes),direct:{...stats(times.direct),requests:[...new Set(requests.direct)]},preview:{...stats(times.preview),requests:[...new Set(requests.preview)]}});
  }
  console.log(JSON.stringify({node:process.version,scope:'loopback HTTP ProjectService preview plus commit; excludes undo, UI rendering and paint',warmup,samples,scenarios},null,2));
}finally{
  for(const [key,descriptor] of Object.entries(originals))if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];
  await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});
}
