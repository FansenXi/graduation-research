'use strict';

// Synthetic independent file/CLI acceptance for PR #102. No App integration is claimed.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const candidate=path.resolve(process.env.MAILUO_PRODUCT_SW||'../../../_qa_pr102_90c/mailuo/sw');
const old=path.resolve(process.env.MAILUO_OLD_SW||'../../../_qa_pr94/mailuo/sw');
const root=path.resolve(process.env.MAILUO_EVIDENCE||'../../../mailuo/docs/acceptance/independent-pr102-90c2082');
fs.mkdirSync(root,{recursive:true});
const out=fs.mkdtempSync(path.join(root,'run-'));
const disk=name=>path.join(out,name),save=(name,value)=>fs.writeFileSync(disk(name),JSON.stringify(value,null,2));
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const entry=(name,bytes)=>({path:name,size:bytes.length,sha256:hash(bytes),base64:bytes.toString('base64')});
const moduleAt=(dir,file)=>import(pathToFileURL(path.join(dir,file)).href);
const originalFixture=path.resolve(__dirname,'../../../docs/acceptance/independent-layer-integration-593c299/fixture.json');
const sample=JSON.parse(fs.readFileSync(originalFixture,'utf8'));
sample.id='qa:project102';sample.formatVersion='0.5.2';
sample.schema.relationTypes[0].roles.recipient={min:1,max:1};
sample.views[0].authoredDisplay.layers.push({id:'layer:archive',name:'手稿',visible:true});
sample.views[0].authoredDisplay.nodeDisplays[0].position.note={retain:['opaque',null]};
sample.sourceVersions=[{sourceId:'qa:source:letters',versionId:'v1',label:'正文',pages:[{pageId:'p1',text:'合成引文内容'}]}];
sample.citations=[{id:'qa:citation:letters',target:{kind:'relation',id:'qa:relation:letters'},
  locator:{sourceId:'qa:source:letters',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'合成'},
  originalLocator:{sourceId:'qa:source:letters',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'合成'},status:'unverified'}];
const inputManifest=entry('manifest.json',Buffer.from('{"fixture":"project102"}'));
const inputAttachment=entry('evidence/original.bin',Buffer.from([0,17,127,128,238,255]));
sample.exchange={format:'mailuo-exchange',version:1,directory:{kind:'directory',directories:['evidence'],files:[inputManifest,inputAttachment],manifestSha256:inputManifest.sha256}};
sample.extension={opaque:['independent',null]};
const log=[];
function run(program,args,{ok=true,cwd=candidate}={}){
  const r=spawnSync(process.execPath,[program,...args],{cwd,encoding:'utf8',timeout:30000});
  log.push({cwd,program,args,status:r.status,stdout:r.stdout,stderr:r.stderr,error:r.error?.message});save('commands.json',log);
  if(ok)assert.equal(r.status,0,`${program}: ${r.stderr} ${r.stdout}`);
  else assert.notEqual(r.status,0,`${program} unexpectedly succeeded`);
  return r;
}
async function main(){
  const io=await moduleAt(candidate,'dist/package-io/src/index.js');
  const projects=await moduleAt(candidate,'dist/project-files/src/index.js');
  const commands=await moduleAt(candidate,'dist/workspace-commands/src/index.js');
  const {ViewEditor}=await moduleAt(candidate,'dist/view-engine/src/index.js');
  const oldProjects=await moduleAt(old,'dist/project-files/src/index.js');
  save('source-v2.json',sample);const sourceBytes=fs.readFileSync(disk('source-v2.json')),sourceHash=hash(sourceBytes);
  const v3=await io.migrateWorkspaceV2ToV3(sample);
  const deletion={type:'record.delete-linked',id:'qa:b',expectedRevision:0};
  const plan=await commands.previewNodeDeletionV3(v3,deletion);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const pending=(await commands.stageNodeDeletionV3(v3,plan)).workspace;
  const rel=pending.relations.find(r=>r.id==='qa:relation:letters');
  assert.deepEqual(rel.roles,{sender:['qa:a'],recipient:[],author:['qa:a']});
  assert.deepEqual(rel.mailuoRelationCompletion,{format:'mailuo-relation-completion',version:1,status:'incomplete',missing:[{role:'recipient',minimum:1,actual:0}]});
  assert.deepEqual(pending.sources,sample.sources);assert.deepEqual(pending.citations,sample.citations);
  assert.deepEqual(pending.sourceVersions,sample.sourceVersions);assert.deepEqual(pending.exchange,sample.exchange);
  save('pending-v3.json',pending);
  const inputArchive=Buffer.from(await io.encodePackArchiveV3(pending));fs.writeFileSync(disk('pending-v3.zip'),inputArchive);
  run('tools/project-file.mjs',['import','--input',disk('pending-v3.zip'),'--name','独立验收','--output',disk('imported.mlproj')]);
  const imported=await projects.decodeProject(fs.readFileSync(disk('imported.mlproj')));
  assert.deepEqual(imported.workspace,pending);assert.deepEqual(Buffer.from(imported.resources.get('original/input')),inputArchive);
  const vendor=Buffer.from([255,0,34,12,128,19]),attachment=Buffer.from('合成附件\n','utf8');
  imported.manifest.vendor={keep:['manifest',null]};
  const extraResources=[{kind:'vendor-data',path:'vendor/opaque.bin',required:false,custom:{untouched:true},bytes:vendor},
    {kind:'attachment',path:'attachments/evidence.bin',required:false,custom:{untouched:true},bytes:attachment}];
  for(const item of extraResources){const {bytes,...descriptor}=item;imported.manifest.resources.push({...descriptor,size:bytes.length,sha256:hash(bytes)});imported.resources.set(item.path,bytes);}
  const enriched=Buffer.from(await projects.encodeProject(imported));fs.writeFileSync(disk('source.mlproj'),enriched);
  const projectHash=hash(enriched),archiveHash=hash(inputArchive);
  await assert.rejects(oldProjects.decodeProject(enriched),/unsupported V2 workspace/);
  run('tools/project-file.mjs',['inspect','--input',disk('source.mlproj')],{ok:false,cwd:old});
  await assert.rejects(io.migrateWorkspaceV3ToV2(pending),/incomplete/i);
  run('tools/workspace-pack.mjs',['convert','--input',disk('pending-v3.json'),'--to','workspace','--version','2','--output',disk('illegal-v2.json')],{ok:false});
  assert.equal(fs.existsSync(disk('illegal-v2.json')),false);
  const inspection=JSON.parse(run('tools/project-file.mjs',['inspect','--input',disk('source.mlproj')]).stdout);
  assert.equal(inspection.sourceSha256,projectHash);assert.deepEqual(inspection.project.vendor,{keep:['manifest',null]});
  const move={type:'view.edit',viewId:'view:layers',operations:[{type:'node-display.move',id:'node:a:letters',targetLayerId:'layer:letters',x:41,y:75,expectedEntityId:'qa:a'}]};
  save('move.json',[move]);
  run('tools/project-file.mjs',['preview','--input',disk('source.mlproj'),'--operations',disk('move.json')]);
  run('tools/project-file.mjs',['apply','--input',disk('source.mlproj'),'--operations',disk('move.json'),'--output',disk('edited.mlproj')]);
  assert.equal(hash(fs.readFileSync(disk('source.mlproj'))),projectHash);
  const edited=await projects.decodeProject(fs.readFileSync(disk('edited.mlproj'))),expected=structuredClone(pending);
  const moved=expected.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters');
  moved.position={x:41,y:75,note:{retain:['opaque',null]}};moved.fixed=true;
  assert.deepEqual(edited.workspace,expected,'editing only changes the expected concrete node display');
  assert.deepEqual(edited.manifest.vendor,imported.manifest.vendor);
  for(const item of extraResources){
    assert.deepEqual(Buffer.from(edited.resources.get(item.path)),item.bytes);
    assert.deepEqual(edited.manifest.resources.find(r=>r.path===item.path),imported.manifest.resources.find(r=>r.path===item.path));
  }
  assert.deepEqual(Buffer.from(edited.resources.get('original/input')),inputArchive);
  const freshScript="import {readFile} from 'node:fs/promises';import {createHash} from 'node:crypto';import {decodeProject} from './dist/project-files/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));const hash=b=>createHash('sha256').update(b).digest('hex');process.stdout.write(JSON.stringify({workspace:p.workspace,manifest:p.manifest,resources:Object.fromEntries([...p.resources].map(([k,v])=>[k,hash(v)]))}));";
  const fresh=JSON.parse(run('--input-type=module',['-e',freshScript,disk('edited.mlproj')]).stdout);
  assert.deepEqual(fresh.workspace,expected);assert.deepEqual(fresh.manifest,edited.manifest);
  assert.equal(fresh.resources['original/input'],archiveHash);assert.equal(fresh.resources['vendor/opaque.bin'],hash(vendor));
  assert.equal(fresh.resources['attachments/evidence.bin'],hash(attachment));save('fresh-process.json',fresh);
  run('tools/project-file.mjs',['restore-original','--input',disk('edited.mlproj'),'--resource','original/input','--output',disk('restored-v3.zip')]);
  assert.deepEqual(fs.readFileSync(disk('restored-v3.zip')),inputArchive);
  save('repair.json',[{type:'relation.pending.update',id:'qa:relation:letters',expectedRevision:1,roles:{recipient:['qa:c']}}]);
  const beforeSave=fs.readFileSync(disk('edited.mlproj')),beforeSaveHash=hash(beforeSave);
  run('tools/project-file.mjs',['save','--input',disk('edited.mlproj'),'--operations',disk('repair.json'),'--expect-sha256','0'.repeat(64)],{ok:false});
  assert.deepEqual(fs.readFileSync(disk('edited.mlproj')),beforeSave);
  const saved=JSON.parse(run('tools/project-file.mjs',['save','--input',disk('edited.mlproj'),'--operations',disk('repair.json'),'--expect-sha256',beforeSaveHash]).stdout);
  assert.deepEqual(fs.readFileSync(saved.backup),beforeSave);
  const repaired=await projects.decodeProject(fs.readFileSync(disk('edited.mlproj'))),fixed=repaired.workspace.relations.find(r=>r.id==='qa:relation:letters');
  assert.deepEqual(fixed.roles,{sender:['qa:a'],recipient:['qa:c'],author:['qa:a']});assert.equal(Object.hasOwn(fixed,'mailuoRelationCompletion'),false);
  assert.deepEqual(repaired.workspace.citations,pending.citations);assert.deepEqual(repaired.workspace.sources,pending.sources);
  assert.deepEqual(Buffer.from(repaired.resources.get('vendor/opaque.bin')),vendor);assert.deepEqual(Buffer.from(repaired.resources.get('original/input')),inputArchive);
  assert.equal((await io.migrateWorkspaceV3ToV2(repaired.workspace)).formatVersion,'0.5.2');
  // Exercise actual #100 controller with a V2 multi-cut, then persist its command in a project.
  const v2decoded=await io.decodeWorkspaceV2(JSON.stringify(sample)),viewEditor=new ViewEditor(sample.views[0]);
  const graph=v2decoded.editor.snapshot,graphBefore=structuredClone(graph),clipboard=new commands.CutClipboardController();
  const ids=['node:a:letters','node:b:letters'],cutInput={projectId:sample.id,workspaceVersion:'0.5.2',viewEditor,graph,displayIds:ids};
  clipboard.cut(cutInput);const targets=[{id:ids[0],targetLayerId:'layer:archive',x:210,y:30},{id:ids[1],targetLayerId:'layer:archive',x:310,y:30}];
  const cutPlan=clipboard.previewPaste({...cutInput,targets});assert.equal(cutPlan.canCommit,true,JSON.stringify(cutPlan.conflicts));
  assert.deepEqual(cutPlan.relations.map(r=>[r.relation.id,r.displayId,r.beforeLayerIds,r.afterLayerIds]),
    [['qa:relation:letters','display:letters',['layer:letters'],['layer:archive']]]);
  const staged=clipboard.stagePaste({...cutInput,preview:cutPlan}),expectedCut=structuredClone(sample.views[0]);
  for(const target of targets){const node=expectedCut.authoredDisplay.nodeDisplays.find(n=>n.id===target.id);
    node.layerId=target.targetLayerId;node.position={...node.position,x:target.x,y:target.y};node.fixed=true;}
  assert.deepEqual(staged.viewEditor.view,expectedCut);assert.deepEqual(graph,graphBefore);
  assert.equal(staged.viewEditor.undo(),true);assert.deepEqual(staged.viewEditor.view,sample.views[0]);
  assert.equal(staged.viewEditor.redo(),true);assert.deepEqual(staged.viewEditor.view,expectedCut);
  clipboard.confirmPaste({projectId:sample.id,workspaceVersion:'0.5.2',viewEditor:staged.viewEditor,graph,receipt:staged.receipt});assert.equal(clipboard.selection,null);
  save('cut-command.json',[cutPlan.command]);
  run('tools/project-file.mjs',['import','--input',disk('source-v2.json'),'--name','V2 剪切','--output',disk('cut-v2.mlproj')]);
  const v2ProjectBefore=await projects.decodeProject(fs.readFileSync(disk('cut-v2.mlproj')));
  run('tools/project-file.mjs',['apply','--input',disk('cut-v2.mlproj'),'--operations',disk('cut-command.json'),'--output',disk('cut-v2-result.mlproj')]);
  const cutProject=await projects.decodeProject(fs.readFileSync(disk('cut-v2-result.mlproj')));
  assert.deepEqual(cutProject.workspace.views[0],expectedCut);
  for(const key of ['records','relations','sources','citations','sourceVersions','exchange'])assert.deepEqual(cutProject.workspace[key],v2ProjectBefore.workspace[key]);
  assert.deepEqual(Buffer.from(cutProject.resources.get('original/input')),sourceBytes);
  // The V3 controller restriction is independently checked against an actual pending V3 graph.
  const v3decoded=await io.decodeWorkspaceV3(JSON.stringify(pending)),v3view=new ViewEditor(pending.views[0]),v3before=v3view.exportSession();
  const v3clipboard=new commands.CutClipboardController();let cutError;
  try{v3clipboard.cut({projectId:pending.id,workspaceVersion:pending.formatVersion,viewEditor:v3view,graph:v3decoded.editor.snapshot,displayIds:['node:a:letters']});}
  catch(error){cutError=String(error.message||error);}
  assert.match(cutError,/unsupported workspace version for cut: 0\.5\.3/);assert.equal(v3clipboard.selection,null);assert.deepEqual(v3view.exportSession(),v3before);
  const completeV3decoded=await io.decodeWorkspaceV3(JSON.stringify(v3)),completeView=new ViewEditor(v3.views[0]);
  const completeCut=new commands.CutClipboardController();let completeCutError;
  try{completeCut.cut({projectId:v3.id,workspaceVersion:v3.formatVersion,viewEditor:completeView,graph:completeV3decoded.editor.snapshot,displayIds:['node:a:letters']});}
  catch(error){completeCutError=String(error.message||error);}
  assert.match(completeCutError,/unsupported workspace version for cut: 0\.5\.3/);assert.equal(completeCut.selection,null);
  assert.equal(hash(fs.readFileSync(disk('source.mlproj'))),projectHash);assert.equal(hash(fs.readFileSync(disk('pending-v3.zip'))),archiveHash);
  assert.equal(hash(fs.readFileSync(disk('source-v2.json'))),sourceHash);
  const summary={status:'PASS',candidate,old,sourceV2Sha256:sourceHash,pendingV3ArchiveSha256:archiveHash,sourceProjectSha256:projectHash,
    oldProjectReaderRejected:true,pendingDowngradeRejected:true,completedDowngradeAccepted:true,
    freshProcessMatches:true,originalRestoredExactly:true,staleSaveRejected:true,savedBackupMatches:true,
    vendorSha256:hash(vendor),attachmentSha256:hash(attachment),v2Cut:'two concrete displays, cross-layer, one undo/redo, persisted to V2 project',
    v3Cut:{status:'REJECTED',pendingError:cutError,completeError:completeCutError},genericV3ViewEdit:'accepted; relation and evidence retained'};
  save('summary.json',summary);console.log(JSON.stringify(summary));
}
main().catch(error=>{save('failure.json',{error:String(error.stack||error)});console.error(error);process.exitCode=1;});
