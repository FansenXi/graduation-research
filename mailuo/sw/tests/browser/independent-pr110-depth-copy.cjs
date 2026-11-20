'use strict';

// Independent versioned-copy, navigation and real-file migration acceptance.
// Actual historical files are read only; their copies stay outside the evidence tree.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
const candidate=path.resolve(process.env.MAILUO_PRODUCT_SW||'../../../_qa_pr110_candidate/mailuo/sw');
const old=path.resolve(process.env.MAILUO_OLD_SW||'../../../_qa_pr94/mailuo/sw');
const oldV3=path.resolve(process.env.MAILUO_OLD_V3_SW||'../../../_qa_pr102_90c/mailuo/sw');
const out=path.resolve(process.env.MAILUO_EVIDENCE||'../../../mailuo/docs/acceptance/independent-pr110');
const privateRoot=path.resolve(process.env.MAILUO_PRIVATE_OUTPUT||'../../../_tmp_pr110_real');
const sources=[
  {kind:'project',path:'D:/Grad/mailuo/_work/integration/mlproj-design-20261120/研究笔记-甲.mlproj',sha256:'1227dab2db0bc9f1edfb12919b82b150a3068b20d5e7f31d09f9dc84672d709d'},
  {kind:'project',path:'D:/Grad/mailuo/_work/integration/mlproj-design-20261120/研究笔记-乙.mlproj',sha256:'becefab40d7c00e3ce1ca0e7ac495d3313b6cb5028cfc198ef97bfe9025e4e99'},
  {kind:'workspace',path:'D:/Grad/mailuo/_work/integration/case-review-20261119/timekeeping/clock-workspace.json',sha256:'3eed27b59b1d569de5acbe2dd7e3b0bd985011f2a1d1f5aae49fd54a3fe24d7f'},
  {kind:'workspace',path:'D:/Grad/mailuo/_work/integration/case-review-20261119/greek/quadrature-workspace.json',sha256:'ab1b774dbfb4022285bb20ab95f93b673dcd862e3d6b2346dd2675a7b5977ee3'},
];
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const moduleAt=(root,file)=>import(pathToFileURL(path.join(root,file)).href);
const template=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
const depth=value=>({format:'mailuo-authored-layer-depth',version:1,depth:value});
const ids=()=>{const count={};return kind=>`audit:${kind}:${count[kind]=(count[kind]??0)+1}`;};
const results=[];

async function main(){
  fs.mkdirSync(out,{recursive:true});fs.mkdirSync(privateRoot,{recursive:true});
  const privateDir=fs.mkdtempSync(path.join(privateRoot,'migration-'));
  const io=await moduleAt(candidate,'dist/package-io/src/index.js');
  const commands=await moduleAt(candidate,'dist/workspace-commands/src/index.js');
  const view=await moduleAt(candidate,'dist/view-engine/src/index.js');
  const spatial=await moduleAt(candidate,'dist/spatial-engine/src/index.js');
  const project=await moduleAt(candidate,'dist/project-files/src/index.js');
  const oldProject=await moduleAt(old,'dist/project-files/src/index.js');
  const oldIO=await moduleAt(old,'dist/package-io/src/index.js');
  const priorIO=await moduleAt(oldV3,'dist/package-io/src/index.js');
  const priorSpatial=await moduleAt(oldV3,'dist/spatial-engine/src/index.js');
  async function run(name,fn){
    const result={case:name};try{result.details=await fn();result.status='PASS';}
    catch(error){result.status='FAIL';result.error=String(error.stack||error);}
    results.push(result);fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({candidate,old,oldV3,privateDir,results},null,2));
    console.log(`${result.status} ${name}`,result.status==='PASS'?JSON.stringify(result.details):result.error.split('\n')[0]);
  }
  function initial(){
    const w=structuredClone(template);w.id='qa:depth-copy';w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
    w.views[0].authoredDisplay.layers[0].mailuoLayerDepth=undefined;
    delete w.views[0].authoredDisplay.layers[0].mailuoLayerDepth;
    w.schema.relationTypes[0].roles.recipient={min:1,max:1};w.schema.relationTypes[0].roles.carrier={min:1,max:1};
    w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
    w.relations[0].roles.carrier=['person:c'];w.relations[0].opaque={keep:['relation',null]};
    w.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:people',entityId:'person:c',layerId:'layer:people',position:{x:200,y:120}});
    w.views[0].authoredDisplay.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:people'});
    w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙通信'}]}];
    w.citations=[{id:'citation:letter',target:{kind:'relation',id:'relation:letter'},
      locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'},
      originalLocator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified',vendor:{keep:true}},
      {id:'citation:record',target:{kind:'record',id:'person:a'},
        locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'},
        originalLocator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'},status:'unverified'}];
    return w;
  }
  async function versioned(){
    const w=await io.migrateWorkspaceV2ToV3(initial());
    w.views[0].authoredDisplay.layers[0].mailuoLayerDepth=depth(0);
    w.views[0].authoredDisplay.layers[1].mailuoLayerDepth=depth(-5.5);
    return w;
  }
  await run('new-layer-depth',async()=>{
    const before=await versioned(),saved=structuredClone(before);
    const request={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters','node:b:letters'],
      targets:[{sourceLayerId:'layer:letters',newLayer:{id:'layer:new',name:'新层',visible:true}}]};
    const rejected=await commands.planWorkspaceSelectionCopy(before,request,ids());
    assert.equal(rejected.canCommit,false);assert.ok(rejected.conflicts.some(c=>c.kind==='new-layer-depth-required'&&c.layerId==='layer:new'));
    await assert.rejects(commands.commitWorkspaceSelectionCopy(before,rejected),/conflict|unresolved/i);assert.deepEqual(before,saved);
    const invalidRequest={...request,targets:[{sourceLayerId:'layer:letters',newLayer:{...request.targets[0].newLayer,mailuoLayerDepth:{...depth(0),depth:'invalid'}}}]};
    const invalid=await commands.planWorkspaceSelectionCopy(before,invalidRequest,ids());assert.equal(invalid.canCommit,false);
    assert.ok(invalid.conflicts.some(c=>c.kind==='new-layer-depth-invalid'&&c.layerId==='layer:new'));
    await assert.rejects(commands.commitWorkspaceSelectionCopy(before,invalid),/conflict|unresolved/i);assert.deepEqual(before,saved);
    const planned=view.createAuthoredLayerWithDepth(before.views[0].authoredDisplay,request.targets[0].newLayer).layers.at(-1);
    assert.deepEqual(planned,{id:'layer:new',name:'新层',visible:true,mailuoLayerDepth:depth(-11)});
    const plan=await commands.planWorkspaceSelectionCopy(before,{...request,targets:[{sourceLayerId:'layer:letters',newLayer:planned}]},ids());
    assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
    const staged=await commands.commitWorkspaceSelectionCopy(before,plan),after=staged.workspace;
    const config=after.views[0].authoredDisplay,newLayer=config.layers.find(l=>l.id==='layer:new');
    assert.deepEqual(newLayer,{id:'layer:new',name:'新层',visible:true,mailuoLayerDepth:depth(-11)});
    assert.deepEqual(config.layers.slice(0,2),saved.views[0].authoredDisplay.layers);
    for(const n of saved.views[0].authoredDisplay.nodeDisplays)assert.deepEqual(config.nodeDisplays.find(x=>x.id===n.id),n);
    assert.deepEqual(after.sources,saved.sources);assert.deepEqual(after.sourceVersions,saved.sourceVersions);
    assert.deepEqual(after.citations.slice(0,saved.citations.length),saved.citations);
    const decoded=await io.decodeWorkspaceV3(JSON.stringify(after)),prepared=await spatial.prepareAuthoredSpatial({view:decoded.views[0],snapshot:decoded.editor.snapshot});
    const projection=spatial.composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:true}).projection;
    const copied=projection.nodes.filter(n=>n.kind==='record'&&n.layerId==='layer:new');assert.equal(copied.length,2);
    assert.ok(copied.every(n=>n.position[2]===-11));
    assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(after,staged.history,'undo'),before);
    assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(before,staged.history,'redo'),after);assert.deepEqual(before,saved);
    await assert.rejects(io.migrateWorkspaceV3ToV2(after),/depth/i);
    fs.writeFileSync(path.join(out,'new-layer-before.json'),JSON.stringify(before,null,2));
    fs.writeFileSync(path.join(out,'new-layer-after.json'),JSON.stringify(after,null,2));
    return {missingDepth:'rejected',oldDepths:[0,-5.5],newLayer,newNodeDepths:copied.map(n=>n.position[2]),undoRedo:true};
  });
  await run('pending-cross-layer-navigation-and-copy',async()=>{
    const before=await versioned(),deletion={type:'record.delete-linked',id:'person:b',expectedRevision:0};
    const delPlan=await commands.previewNodeDeletionV3(before,deletion);assert.equal(delPlan.canCommit,true,JSON.stringify(delPlan.blockers));
    const pending=(await commands.stageNodeDeletionV3(before,delPlan)).workspace,saved=structuredClone(pending);
    const relation=pending.relations.find(r=>r.id==='relation:letter');
    assert.deepEqual(relation.roles,{sender:['person:a'],recipient:[],author:['person:a'],carrier:['person:c']});
    assert.deepEqual(relation.mailuoRelationCompletion,{format:'mailuo-relation-completion',version:1,status:'incomplete',missing:[{role:'recipient',minimum:1,actual:0}]});
    const originalBranches=pending.views[0].authoredDisplay.relationDisplays.find(d=>d.id==='display:letter:letters').branches;
    assert.deepEqual(originalBranches.map(b=>[b.id,b.role,b.participantId,b.nodeDisplayId]),[
      ['sender','sender','person:a','node:a:letters'],['author','author','person:a','node:a:letters'],['carrier','carrier','person:c','node:c:people']]);
    const decoded=await io.decodeWorkspaceV3(JSON.stringify(pending));
    const nav=view.resolveAuthoredLayerNavigation({viewId:'view:layers',config:decoded.views[0].authoredDisplay,graph:decoded.editor.snapshot,
      schema:decoded.editor.schema,nodeDisplayId:'node:a:letters',targetLayerId:'layer:people',allowIncompleteRelations:true,citationIndex:pending.citations,sourceVersions:pending.sourceVersions});
    const strictNav=view.resolveAuthoredLayerNavigation({viewId:'view:layers',config:decoded.views[0].authoredDisplay,graph:decoded.editor.snapshot,
      schema:decoded.editor.schema,nodeDisplayId:'node:a:letters',targetLayerId:'layer:people'});
    assert.equal(strictNav.kind,'unmapped','without explicit V3 capability pending relations remain strict');
    assert.equal(nav.kind,'target',JSON.stringify(nav));assert.equal(nav.target.nodeDisplayId,'node:c:people');
    assert.equal(nav.target.relations.length,1);
    const route=nav.target.relations[0];assert.equal(route.relationDisplayId,'display:letter:letters');
    assert.deepEqual(route.from.branches.map(b=>[b.branchId,b.role,b.participantId]),[['sender','sender','person:a'],['author','author','person:a']]);
    assert.deepEqual(route.to.branches.map(b=>[b.branchId,b.role,b.participantId]),[['carrier','carrier','person:c']]);
    assert.deepEqual(route.relation,relation);assert.deepEqual(route.evidence.citations.map(c=>c.reference.id),['citation:letter']);
    const reverse=view.resolveAuthoredLayerNavigation({viewId:'view:layers',config:decoded.views[0].authoredDisplay,graph:decoded.editor.snapshot,
      schema:decoded.editor.schema,nodeDisplayId:'node:c:people',targetLayerId:'layer:letters',allowIncompleteRelations:true,
      citationIndex:pending.citations,sourceVersions:pending.sourceVersions});
    assert.equal(reverse.kind,'target');assert.equal(reverse.target.nodeDisplayId,'node:a:letters');
    assert.deepEqual(reverse.target.relations[0].from.branches.map(b=>b.role),['carrier']);
    assert.deepEqual(reverse.target.relations[0].to.branches.map(b=>b.role),['sender','author']);
    const multi=structuredClone(decoded.views[0].authoredDisplay);
    multi.nodeDisplays.push({id:'node:c:second',entityId:'person:c',layerId:'layer:people'});
    multi.relationDisplays.find(d=>d.id==='display:letter:letters').branches.push({id:'carrier:second',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:second'});
    const multiInput={viewId:'view:layers',config:multi,graph:decoded.editor.snapshot,schema:decoded.editor.schema,
      nodeDisplayId:'node:a:letters',targetLayerId:'layer:people',allowIncompleteRelations:true};
    const unresolved=view.resolveAuthoredLayerNavigation(multiInput);assert.equal(unresolved.kind,'choice-required');assert.equal(unresolved.reason,'creation-order-unavailable');
    const ordered=view.resolveAuthoredLayerNavigation({...multiInput,creationOrder:new Map([['node:c:people',9],['node:c:second',2]])});
    assert.equal(ordered.kind,'target');assert.equal(ordered.target.nodeDisplayId,'node:c:second');
    const malformed=structuredClone(relation);malformed.mailuoRelationCompletion.missing[0].actual=1;
    const alteredGraph={...decoded.editor.snapshot,relations:new Map(decoded.editor.snapshot.relations)};alteredGraph.relations.set(relation.id,malformed);
    const invalidNav=view.resolveAuthoredLayerNavigation({viewId:'view:layers',config:decoded.views[0].authoredDisplay,graph:alteredGraph,
      schema:decoded.editor.schema,nodeDisplayId:'node:a:letters',targetLayerId:'layer:people',allowIncompleteRelations:true});
    assert.equal(invalidNav.kind,'unmapped','an inconsistent completion marker must not create a valid route');
    assert.ok(invalidNav.issues.some(issue=>issue.reason==='relation-invalid'&&issue.relationId==='relation:letter'));
    const upperConfig=view.createAuthoredLayerWithDepth(pending.views[0].authoredDisplay,{id:'layer:copy-upper',name:'甲副本',visible:true});
    const upper=upperConfig.layers.at(-1),lower=view.createAuthoredLayerWithDepth(upperConfig,{id:'layer:copy-lower',name:'丙副本',visible:true}).layers.at(-1);
    assert.equal(upper.mailuoLayerDepth.depth,-11);assert.equal(lower.mailuoLayerDepth.depth,-16.5);
    const request={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters','node:c:people'],
      targets:[{sourceLayerId:'layer:letters',newLayer:upper},{sourceLayerId:'layer:people',newLayer:lower}]};
    const plan=await commands.planWorkspaceSelectionCopy(pending,request,ids());assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
    assert.deepEqual(plan.relations.map(r=>[r.sourceDisplayId,r.sourceRelationId,r.newRelationId]),[['display:letter:letters','relation:letter','audit:relation:1']]);
    const staged=await commands.commitWorkspaceSelectionCopy(pending,plan),after=staged.workspace,config=after.views[0].authoredDisplay;
    assert.deepEqual(config.layers.filter(l=>l.id.startsWith('layer:copy-')).map(l=>[l.id,l.mailuoLayerDepth?.depth]),
      [['layer:copy-upper',-11],['layer:copy-lower',-16.5]]);
    const copy=after.relations.find(r=>r.id==='audit:relation:1');assert.deepEqual(copy.roles,relation.roles);
    assert.deepEqual(copy.mailuoRelationCompletion,relation.mailuoRelationCompletion);assert.deepEqual(copy.fields,relation.fields);assert.deepEqual(copy.opaque,relation.opaque);
    const copiedDisplay=config.relationDisplays.find(d=>d.relationId==='audit:relation:1');
    assert.deepEqual(copiedDisplay.branches.map(b=>[b.role,b.participantId,b.nodeDisplayId]),[
      ['sender','person:a','audit:node-display:1'],['author','person:a','audit:node-display:1'],['carrier','person:c','audit:node-display:2']]);
    assert.deepEqual(after.citations.slice(0,pending.citations.length),pending.citations);
    assert.deepEqual(after.citations.find(c=>c.id==='audit:citation:1'),{...pending.citations[0],id:'audit:citation:1',target:{kind:'relation',id:'audit:relation:1'}});
    assert.deepEqual(after.sources,pending.sources);assert.deepEqual(after.sourceVersions,pending.sourceVersions);
    for(const n of saved.views[0].authoredDisplay.nodeDisplays)assert.deepEqual(config.nodeDisplays.find(x=>x.id===n.id),n);
    for(const d of saved.views[0].authoredDisplay.relationDisplays)assert.deepEqual(config.relationDisplays.find(x=>x.id===d.id),d);
    assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(after,staged.history,'undo'),pending);
    assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(pending,staged.history,'redo'),after);assert.deepEqual(pending,saved);
    fs.writeFileSync(path.join(out,'pending-before.json'),JSON.stringify(pending,null,2));fs.writeFileSync(path.join(out,'pending-after.json'),JSON.stringify(after,null,2));
    fs.writeFileSync(path.join(out,'navigation.json'),JSON.stringify(nav,null,2));
    return {target:nav.target.nodeDisplayId,reverseTarget:reverse.target.nodeDisplayId,unrecordedOrder:'choice-required',suppliedOrder:'node:c:second',relationDisplay:route.relationDisplayId,sourceBranches:['sender','author'],targetBranches:['carrier'],
      copiedRelation:copy.id,newDepths:[-11,-16.5],copiedCitation:'audit:citation:1',undoRedo:true};
  });
  await run('legacy-v2-opaque-marker-navigation',async()=>{
    const w=initial();w.relations[0].mailuoRelationCompletion={vendor:'old-user-data'};
    const saved=structuredClone(w),decoded=await io.decodeWorkspaceV2(JSON.stringify(w));
    const nav=view.resolveAuthoredLayerNavigation({viewId:'view:layers',config:decoded.views[0].authoredDisplay,
      graph:decoded.editor.snapshot,schema:decoded.editor.schema,nodeDisplayId:'node:a:letters',targetLayerId:'layer:people'});
    assert.equal(nav.kind,'target',JSON.stringify(nav));assert.equal(nav.target.nodeDisplayId,'node:c:people');
    const forged=structuredClone(decoded.editor.snapshot.relations.get('relation:letter'));
    forged.roles.recipient=[];forged.mailuoRelationCompletion={format:'mailuo-relation-completion',version:1,status:'incomplete',missing:[{role:'recipient',minimum:1,actual:0}]};
    const graph={...decoded.editor.snapshot,relations:new Map(decoded.editor.snapshot.relations)};graph.relations.set(forged.id,forged);
    const rejected=view.resolveAuthoredLayerNavigation({viewId:'view:layers',config:decoded.views[0].authoredDisplay,
      graph,schema:decoded.editor.schema,nodeDisplayId:'node:a:letters',targetLayerId:'layer:people'});
    assert.equal(rejected.kind,'unmapped');assert.ok(rejected.issues.some(i=>i.reason==='relation-invalid'));
    assert.deepEqual(w,saved);return {target:nav.target.nodeDisplayId,oldMarkerPreserved:true,forgedIncomplete:'rejected without V3 capability'};
  });
  await run('legacy-readers-and-downgrade',async()=>{
    const w=await versioned(),bytes=Buffer.from(JSON.stringify(w)),archive=await io.encodePackArchiveV3(w);
    await assert.rejects(oldIO.decodeWorkspaceV2(bytes.toString('utf8')),/unsupported/i);
    await assert.rejects(oldIO.decodePackArchiveV2(archive),/unsupported|missing/i);
    const oldDecoded=await priorIO.decodeWorkspaceV3(bytes.toString('utf8'));
    const oldPrepared=await priorSpatial.prepareAuthoredSpatial({view:oldDecoded.views[0],snapshot:oldDecoded.editor.snapshot});
    assert.deepEqual(priorSpatial.composePreparedAuthoredSpatial(oldPrepared).projection.layers.map(l=>l.depth),[0,0]);
    const current=await io.decodeWorkspaceV3(bytes.toString('utf8'));
    const prepared=await spatial.prepareAuthoredSpatial({view:current.views[0],snapshot:current.editor.snapshot});
    assert.deepEqual(spatial.composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:true}).projection.layers.map(l=>l.depth),[0,-5.5]);
    await assert.rejects(io.migrateWorkspaceV3ToV2(w),/depth/i);
    return {oldV2:'rejected V3',priorInternalV3Depths:[0,0],currentDepths:[0,-5.5],downgrade:'rejected'};
  });
  await run('real-old-file-copy-migration',async()=>{
    const reports=[];
    for(const [index,item] of sources.entries()){
      const bytes=fs.readFileSync(item.path),beforeHash=hash(bytes);assert.equal(beforeHash,item.sha256);
      let imported,sourceWorkspace;
      if(item.kind==='project'){
        imported=await oldProject.decodeProject(bytes);sourceWorkspace=imported.workspace;assert.equal(sourceWorkspace.formatVersion,'0.5.2');
      }else{
        const raw=JSON.parse(bytes);assert.equal(raw.formatVersion,'0.5.1');
        imported=await project.decodeProject(await project.convertWorkspaceToProject(bytes,{name:`case-${index}`,sourceName:'original.json'}));
        assert.deepEqual(Buffer.from(imported.resources.get('original/input')),bytes);sourceWorkspace=imported.workspace;
        for(const key of ['records','relations','sources','views'])assert.deepEqual(sourceWorkspace[key],raw[key]);
      }
      const migrated=await io.migrateWorkspaceV2ToV3(sourceWorkspace);
      assert.deepEqual({...migrated,formatVersion:'0.5.2'},sourceWorkspace);
      const copy=Buffer.from(await project.encodeProject(await project.replaceProjectWorkspace(imported,Buffer.from(JSON.stringify(migrated)))));
      const target=path.join(privateDir,`migrated-${index}.mlproj`);fs.writeFileSync(target,copy,{flag:'wx'});
      const reopened=await project.decodeProject(fs.readFileSync(target));assert.deepEqual(reopened.workspace,migrated);
      for(const descriptor of imported.manifest.resources.filter(r=>r.kind!=='workspace'))
        assert.deepEqual(Buffer.from(reopened.resources.get(descriptor.path)),Buffer.from(imported.resources.get(descriptor.path)));
      await assert.rejects(oldProject.decodeProject(copy),/unsupported V2 workspace|unsupported/i);
      assert.equal(hash(fs.readFileSync(item.path)),beforeHash);
      reports.push({kind:item.kind,source:item.path,sourceSha256:beforeHash,copySha256:hash(copy),records:migrated.records.length,relations:migrated.relations.length,sources:migrated.sources.length,views:migrated.views.length});
    }
    return reports;
  });
  if(results.some(r=>r.status==='FAIL'))process.exitCode=1;
}
main().catch(error=>{console.error(error);process.exitCode=1;});
