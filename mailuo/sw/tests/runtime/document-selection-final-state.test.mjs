import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {ViewEditor,diagnoseAuthoredDisplay,previewNodeDisplayBatchMove} from '../../dist/view-engine/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/authored-styles.js';
import {analyzeSelectedDisplays,planWorkspaceSelectionCopy,commitWorkspaceSelectionCopy,restoreWorkspaceSelectionCopy,createWorkspaceHistoryApi,verifyWorkspaceHistoryTransition,CutPasteHistoryController} from '../../dist/workspace-commands/src/index.js';
import {prepareTrustedE7HistoryMigration} from '../../dist/workspace-commands/src/workspace-history.js';

const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function sample(){const w=structuredClone(input);w.formatVersion='0.5.3';w.exchange={format:'mailuo-exchange',version:1};
  w.views[0].authoredDisplay.layers.push({id:'layer:third',name:'第三层',visible:true});
  w.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#123456'}}]},edge:{displays:[{displayId:'display:letter:letters',style:{color:'#abcdef'},branches:[{branchId:'author',style:{line:'dashed'}}]}]}};
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙通信'}]}];
  w.citations=[{id:'cite:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified'}];return w;}
const allocate=()=>{let i=0;return kind=>`generated:${kind}:${++i}`;};
async function history(api,session,id,action){return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action}))).session;}

test('shared display facts distinguish internal and boundary relation branches and transitions',()=>{
 const w=sample(),config=w.views[0].authoredDisplay;config.transitions=[{id:'route:shared',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'}];
 const one=analyzeSelectedDisplays(config,['node:a:letters']);assert.equal(one.relations[0].scope,'boundary');assert.deepEqual(one.relations[0].selectedBranches.map(b=>b.role),['sender','author']);assert.equal(one.transitions[0].scope,'boundary');
 const all=analyzeSelectedDisplays(config,['node:a:letters','node:b:letters','node:b:people']);assert.equal(all.relations[0].scope,'internal');assert.equal(all.transitions[0].scope,'internal');assert.throws(()=>analyzeSelectedDisplays(config,['missing']),/missing/);
});

for(const filename of ['current-copy-history-v1.json','current-boundary-history-v1.json'])test(`published 0.5.3 history remains verifiable: ${filename}`,async()=>{
 const serialized=await readFile(new URL(`../fixtures/${filename}`,import.meta.url),'utf8'),saved=JSON.parse(serialized).state,migrated=await prepareTrustedE7HistoryMigration(serialized);let authority={serialized:migrated,revision:saved.revision};
 const store={async read(){return structuredClone(authority);},async create(){throw Error('existing authority');},async compareAndSwap(input){const {next}=await verifyWorkspaceHistoryTransition(authority.serialized,input.nextSerialized,input.request,undefined,input.focusOwner);authority={serialized:input.nextSerialized,revision:next.revision};return {status:'committed',committedRevision:next.revision,currentSerialized:input.nextSerialized};}};
 const api=createWorkspaceHistoryApi(store);let session=await api.loadWorkspaceSession(saved.workspaceId);
 assert.deepEqual(session.workspace,saved.workspace);assert.deepEqual(JSON.parse(api.serializeWorkspaceSession(session)).state.past,saved.past);
 session=await history(api,session,'new-undo',{kind:'undo'});assert.deepEqual(session.workspace,saved.past.at(-1).before);assert.equal(JSON.parse(api.serializeWorkspaceSession(session)).state.future.length,1);
 session=await api.restoreWorkspaceSession(api.serializeWorkspaceSession(session));session=await history(api,session,'new-redo',{kind:'redo'});assert.deepEqual(session.workspace,saved.workspace);
 const record=session.workspace.records.find(r=>r.id==='person:a');session=await history(api,session,'new-edit',{kind:'edit',operations:[{type:'record.upsert',expectedRevision:record.revision??0,value:{...record,fields:{...record.fields,name:'恢复后编辑'}}}]});
 assert.equal((await api.restoreWorkspaceSession(api.serializeWorkspaceSession(session))).workspace.records.find(r=>r.id==='person:a').fields.name,'恢复后编辑');
 const entry=saved.past.at(-1);await assert.rejects(commitWorkspaceSelectionCopy(entry.before,entry.action.plan),/invalid copy preview/);
 const forged=structuredClone(entry.action.plan);forged.version=2;await assert.rejects(commitWorkspaceSelectionCopy(entry.before,forged),/allocation|preview|changed/i);
 const altered=structuredClone(entry.copyHistory);altered.plan.nodes[0].recordId='person:tampered';await assert.rejects(restoreWorkspaceSelectionCopy(entry.after,altered,'undo'),/preview|changed|match/i);
 await assert.rejects(createWorkspaceHistoryApi().restoreWorkspaceSession(serialized),/allocation|preview|changed/i);
});

test('copy identifies a relation by selected display branches after its endpoints moved',async()=>{
 const w=sample(),config=w.views[0].authoredDisplay;for(const id of ['node:a:letters','node:b:letters'])config.nodeDisplays.find(n=>n.id===id).layerId='layer:people';
 await decodeWorkspaceV3(JSON.stringify(w));const before=structuredClone(w),request={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters','node:b:letters'],targets:[{sourceLayerId:'layer:people',existingLayerId:'layer:third'}],recordLabels:{'person:a':'甲','person:b':'乙'}};
 const plan=await planWorkspaceSelectionCopy(w,request,allocate());assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));assert.equal(plan.relations.length,1);assert.equal(plan.relations[0].sourceDisplayId,'display:letter:letters');assert.equal(plan.citations.length,1);assert.deepEqual(plan.excludedRelationDisplayIds,[]);
 const api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('copy-test',w),copied=await history(api,session,'copy',{kind:'copy-selection',plan});const result=copied.workspace,relation=plan.relations[0],display=result.views[0].authoredDisplay.relationDisplays.find(d=>d.id===relation.newDisplayId);
 assert.equal(display.layerId,'layer:third');assert.equal(display.branches.length,3);assert.deepEqual(display.branches.map(b=>b.nodeDisplayId),[plan.nodes[0].newDisplayId,plan.nodes[1].newDisplayId,plan.nodes[0].newDisplayId]);
 assert.deepEqual(result.citations.find(c=>c.id===plan.citations[0].newCitationId).locator,w.citations[0].locator);assert.ok(result.views[0].authoredStyles.edge.displays.some(d=>d.displayId===relation.newDisplayId&&d.branches.length===1));
 assert.deepEqual(result.sources,w.sources);assert.deepEqual(result.sourceVersions,w.sourceVersions);assert.deepEqual(w,before);
 const undone=await history(api,copied,'undo',{kind:'undo'});assert.deepEqual(undone.workspace,w);const redone=await history(api,undone,'redo',{kind:'redo'});assert.deepEqual(redone.workspace,result);
 const partial=await planWorkspaceSelectionCopy(w,{...request,selectedNodeDisplayIds:['node:a:letters']},allocate());assert.ok(partial.excludedRelationDisplayIds.includes('display:letter:letters'));
});

test('a relation copied from a different layer inherits the actual target layer and keeps explicit styles',async()=>{
 const w=sample(),config=w.views[0].authoredDisplay;for(const id of ['node:a:letters','node:b:letters'])config.nodeDisplays.find(n=>n.id===id).layerId='layer:people';
 w.views[0].authoredStyles.edge.layers=[{layerId:'layer:letters',style:{widthPx:2}},{layerId:'layer:people',style:{widthPx:4}},{layerId:'layer:third',style:{widthPx:8}}];
 const before=(await decodeWorkspaceV3(JSON.stringify(w))).editor.snapshot,styles=prepareAuthoredStyles(w.views[0],before);assert.equal(styles.status,'ready');assert.deepEqual(styles.resolveEdge({displayId:'display:letter:letters',branchId:'author'}).style,{widthPx:2,color:'#abcdef',line:'dashed'});
 const base={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters','node:b:letters'],recordLabels:{'person:a':'甲','person:b':'乙'}};
 for(const [target,width] of [[{sourceLayerId:'layer:people',existingLayerId:'layer:third'},8],[{sourceLayerId:'layer:people',newLayer:{id:'layer:new',name:'新 C',visible:true,mailuoLayerDepth:{format:'mailuo-authored-layer-depth',version:1,depth:-8}}},4]]){
   const plan=await planWorkspaceSelectionCopy(w,{...base,targets:[target]},allocate());assert.equal(plan.canCommit,true);const after=(await commitWorkspaceSelectionCopy(w,plan)).workspace,decoded=await decodeWorkspaceV3(JSON.stringify(after)),resolved=prepareAuthoredStyles(after.views[0],decoded.editor.snapshot),display=after.views[0].authoredDisplay.relationDisplays.find(d=>d.id===plan.relations[0].newDisplayId);assert.equal(resolved.status,'ready');
   assert.deepEqual(resolved.resolveEdge({displayId:display.id,branchId:display.branches[2].id}).style,{widthPx:width,color:'#abcdef',line:'dashed'});assert.deepEqual(resolved.resolveEdge({displayId:'display:letter:letters',branchId:'author'}).style,{widthPx:2,color:'#abcdef',line:'dashed'});assert.deepEqual(after.citations.find(c=>c.target.id===plan.relations[0].newRelationId).locator,w.citations[0].locator);
 }
});

test('copied relation spanning target layers requires an explicit eligible destination',async()=>{
 const w=sample(),nodes=w.views[0].authoredDisplay.nodeDisplays;nodes.find(n=>n.id==='node:a:letters').layerId='layer:people';nodes.find(n=>n.id==='node:b:letters').layerId='layer:third';await decodeWorkspaceV3(JSON.stringify(w));
 const request={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters','node:b:letters'],targets:[{sourceLayerId:'layer:people',existingLayerId:'layer:people'},{sourceLayerId:'layer:third',existingLayerId:'layer:third'}],recordLabels:{'person:a':'甲','person:b':'乙'},resolutions:{'node:a:letters':{kind:'keep-both'},'node:b:letters':{kind:'keep-both'}}};
 const blocked=await planWorkspaceSelectionCopy(w,request,allocate()),conflict=blocked.conflicts.find(c=>c.kind==='relation-target-ambiguous');assert.equal(blocked.canCommit,false);assert.deepEqual(new Set(conflict.targetLayerIds),new Set(['layer:letters','layer:people','layer:third']));
 const chosen=await planWorkspaceSelectionCopy(w,{...request,relationTargetLayers:{[conflict.displayId]:'layer:third'}},allocate());assert.equal(chosen.canCommit,true,JSON.stringify(chosen.conflicts));const copied=await commitWorkspaceSelectionCopy(w,chosen);assert.equal(copied.workspace.views[0].authoredDisplay.relationDisplays.find(d=>d.id===chosen.relations[0].newDisplayId).layerId,'layer:third');
 const independent=await planWorkspaceSelectionCopy(w,{...request,relationTargetLayers:{[conflict.displayId]:'layer:letters'}},allocate());assert.equal(independent.canCommit,true);assert.equal((await commitWorkspaceSelectionCopy(w,independent)).workspace.views[0].authoredDisplay.relationDisplays.find(d=>d.id===independent.relations[0].newDisplayId).layerId,'layer:letters');
 await assert.rejects(planWorkspaceSelectionCopy(w,{...request,relationTargetLayers:{[conflict.displayId]:'layer:missing'}},allocate()),/target/i);
});

test('relation layer mapping is independent of branch layers and preserves inherited and local styles',async()=>{
 const w=sample(),config=w.views[0].authoredDisplay;w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
 config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:40,y:180}});
 config.nodeDisplays.find(n=>n.id==='node:a:letters').layerId='layer:people';config.nodeDisplays.find(n=>n.id==='node:b:letters').layerId='layer:third';
 w.views[0].authoredStyles.edge.layers=[{layerId:'layer:letters',style:{widthPx:2}},{layerId:'layer:people',style:{widthPx:4}},{layerId:'layer:third',style:{widthPx:6}}];
 w.views[0].authoredStyles.edge.rules=[{id:'rule:original',priority:2,match:{layerId:'layer:letters'},style:{opacity:0.4}}];
 const base=structuredClone(w);await decodeWorkspaceV3(JSON.stringify(w));
 const depth=n=>({format:'mailuo-authored-layer-depth',version:1,depth:n});
 const request={viewId:'view:layers',selectedNodeDisplayIds:['node:c:letters','node:a:letters','node:b:letters'],targets:[{sourceLayerId:'layer:letters',newLayer:{id:'layer:f',name:'F',visible:true,mailuoLayerDepth:depth(-5)}},{sourceLayerId:'layer:people',newLayer:{id:'layer:d',name:'D',visible:true,mailuoLayerDepth:depth(-10)}},{sourceLayerId:'layer:third',newLayer:{id:'layer:e',name:'E',visible:true,mailuoLayerDepth:depth(-15)}}],recordLabels:{'person:a':'甲','person:b':'乙','person:c':'丙'}};
 const plan=await planWorkspaceSelectionCopy(w,request,allocate());assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));assert.equal(plan.relations.length,1);
 const api=createWorkspaceHistoryApi(),initial=await api.startWorkspaceSession('mapped-layer',w),copied=await history(api,initial,'copy',{kind:'copy-selection',plan}),after=copied.workspace,display=after.views[0].authoredDisplay.relationDisplays.find(d=>d.id===plan.relations[0].newDisplayId);
 assert.equal(display.layerId,'layer:f');const nodes=after.views[0].authoredDisplay.nodeDisplays;assert.deepEqual(display.branches.map(b=>nodes.find(n=>n.id===b.nodeDisplayId).layerId),['layer:d','layer:e','layer:d']);
 const decoded=await decodeWorkspaceV3(JSON.stringify(after)),styles=prepareAuthoredStyles(after.views[0],decoded.editor.snapshot);assert.equal(styles.status,'ready');const branch=display.branches[2];
 assert.deepEqual(styles.resolveEdge({displayId:display.id,branchId:branch.id}).style,{widthPx:2,opacity:0.4,color:'#abcdef',line:'dashed'});
 assert.deepEqual(after.citations.find(c=>c.target.id===plan.relations[0].newRelationId).locator,w.citations[0].locator);assert.deepEqual(after.views[0].authoredStyles.edge.layers.filter(x=>!['layer:f','layer:d','layer:e'].includes(x.layerId)),w.views[0].authoredStyles.edge.layers);
 const undone=await history(api,copied,'undo',{kind:'undo'});assert.deepEqual(undone.workspace,base);const redone=await history(api,undone,'redo',{kind:'redo'});assert.deepEqual(redone.workspace,after);
 const existing=structuredClone(base);existing.views[0].authoredDisplay.layers.push({id:'layer:g',name:'既有 G',visible:true});existing.views[0].authoredStyles.edge.layers.push({layerId:'layer:g',style:{widthPx:8}});existing.views[0].authoredStyles.edge.rules.push({id:'rule:g',priority:2,match:{layerId:'layer:g'},style:{opacity:0.8}});
 const existingRequest={...request,targets:[{sourceLayerId:'layer:letters',existingLayerId:'layer:g'},...request.targets.slice(1)]},existingPlan=await planWorkspaceSelectionCopy(existing,existingRequest,allocate());assert.equal(existingPlan.canCommit,true,JSON.stringify(existingPlan.conflicts));
 const existingResult=(await commitWorkspaceSelectionCopy(existing,existingPlan)).workspace,existingDisplay=existingResult.views[0].authoredDisplay.relationDisplays.find(d=>d.id===existingPlan.relations[0].newDisplayId);assert.equal(existingDisplay.layerId,'layer:g');
 const existingDecoded=await decodeWorkspaceV3(JSON.stringify(existingResult)),existingStyles=prepareAuthoredStyles(existingResult.views[0],existingDecoded.editor.snapshot);assert.equal(existingStyles.status,'ready');assert.deepEqual(existingStyles.resolveEdge({displayId:existingDisplay.id,branchId:existingDisplay.branches[2].id}).style,{widthPx:8,opacity:0.8,color:'#abcdef',line:'dashed'});
 assert.deepEqual(existingResult.views[0].authoredStyles.edge.layers,existing.views[0].authoredStyles.edge.layers.concat(existingResult.views[0].authoredStyles.edge.layers.filter(l=>['layer:d','layer:e'].includes(l.layerId))));
});

test('an explicitly selected existing relation layer keeps the existing-style safety check',async()=>{
 const w=sample(),config=w.views[0].authoredDisplay;config.nodeDisplays.find(n=>n.id==='node:a:letters').layerId='layer:people';config.nodeDisplays.find(n=>n.id==='node:b:letters').layerId='layer:third';w.views[0].authoredStyles.extension={unknown:'retain'};
 const depth=n=>({format:'mailuo-authored-layer-depth',version:1,depth:n}),request={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters','node:b:letters'],targets:[{sourceLayerId:'layer:people',newLayer:{id:'layer:d',name:'D',visible:true,mailuoLayerDepth:depth(-5)}},{sourceLayerId:'layer:third',newLayer:{id:'layer:e',name:'E',visible:true,mailuoLayerDepth:depth(-10)}}],relationTargetLayers:{'display:letter:letters':'layer:letters'},recordLabels:{'person:a':'甲','person:b':'乙'}};
 const before=structuredClone(w),plan=await planWorkspaceSelectionCopy(w,request,allocate());assert.equal(plan.canCommit,false);assert.ok(plan.conflicts.some(c=>c.kind==='style-copy-not-supported'));await assert.rejects(commitWorkspaceSelectionCopy(w,plan),/conflict|blocked/i);assert.deepEqual(w,before);
});

async function cutAndCommit(workspace,ids,targets){const api=createWorkspaceHistoryApi(),controller=new CutPasteHistoryController(api),initial=await api.startWorkspaceSession('batch-test',workspace);
 await controller.cut({sessionKey:'opened',session:initial,projectId:workspace.id,viewId:'view:layers',displayIds:ids});
 const preview=await controller.preview({sessionKey:'opened',session:initial,targets,requestId:'move'});assert.equal(preview.canCommit,true,JSON.stringify(preview.conflicts));
 const committed=(await controller.commit({sessionKey:'opened',session:initial,preview})).session;assert.equal(JSON.parse(api.serializeWorkspaceSession(committed)).state.past.length,1);
 const undone=await history(api,committed,'undo',{kind:'undo'});assert.deepEqual(undone.workspace,workspace);const redone=await history(api,undone,'redo',{kind:'redo'});assert.deepEqual(redone.workspace,committed.workspace);return committed.workspace;}

test('each batch node preview reports relation layers from complete original and final states',async()=>{
 const w=sample(),decoded=await decodeWorkspaceV3(JSON.stringify(w)),items=['node:a:letters','node:b:letters'].map((id,i)=>({type:'node-display.move',id,targetLayerId:'layer:people',x:10+i,y:20,duplicate:'keep-both'}));
 for(const order of [items,[...items].reverse()]){const plan=previewNodeDisplayBatchMove(w.views[0],decoded.editor.snapshot,{type:'node-displays.move',items:order});assert.equal(plan.canCommit,true);
   for(const node of plan.nodes){const effect=node.relations.find(r=>r.displayId==='display:letter:letters');assert.deepEqual(effect.beforeLayerIds,['layer:letters']);assert.deepEqual(effect.afterLayerIds,['layer:people']);}}
});

test('two-display swap preserves a valid transition and is independent of selection order',async()=>{
 const w=sample(),config=w.views[0].authoredDisplay;config.transitions=[{id:'route:swap',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'}];const decoded=await decodeWorkspaceV3(JSON.stringify(w));assert.deepEqual(diagnoseAuthoredDisplay(config,decoded.editor.snapshot),[]);
 const ids=['node:a:letters','node:b:people'],targets=[{id:ids[0],targetLayerId:'layer:people',x:11,y:12,duplicate:'keep-both'},{id:ids[1],targetLayerId:'layer:letters',x:111,y:112,duplicate:'keep-both'}];
 const forward=await cutAndCommit(w,ids,targets),reverse=await cutAndCommit(w,[...ids].reverse(),[...targets].reverse());assert.deepEqual(forward,reverse);assert.deepEqual(forward.views[0].authoredDisplay.transitions,config.transitions);assert.deepEqual(forward.relations,w.relations);assert.deepEqual(forward.citations,w.citations);assert.deepEqual(forward.views[0].authoredStyles,w.views[0].authoredStyles);
});

test('three-layer rotation checks the final arrangement independent of order',async()=>{
 const w=sample(),config=w.views[0].authoredDisplay;config.nodeDisplays.push({id:'node:a:third',entityId:'person:a',layerId:'layer:third',position:{x:250,y:50}});config.transitions=[{id:'route:rotate',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'}];
 const decoded=await decodeWorkspaceV3(JSON.stringify(w));assert.deepEqual(diagnoseAuthoredDisplay(config,decoded.editor.snapshot),[]);
 const ids=['node:a:letters','node:b:people','node:a:third'],targets=[{id:ids[0],targetLayerId:'layer:people',x:3,y:4,duplicate:'keep-both'},{id:ids[1],targetLayerId:'layer:third',x:5,y:6},{id:ids[2],targetLayerId:'layer:letters',x:7,y:8}];
 const a=await cutAndCommit(w,ids,targets),b=await cutAndCommit(w,[...ids].reverse(),[...targets].reverse());assert.deepEqual(a,b);const final=await decodeWorkspaceV3(JSON.stringify(a));assert.deepEqual(diagnoseAuthoredDisplay(a.views[0].authoredDisplay,final.editor.snapshot),[]);assert.deepEqual(a.views[0].authoredDisplay.transitions,config.transitions);
});

test('a transition actually collapsed by the final state needs explicit removal',async()=>{
 const w=sample(),config=w.views[0].authoredDisplay;config.transitions=[{id:'route:collapse',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'}];const api=createWorkspaceHistoryApi(),controller=new CutPasteHistoryController(api),session=await api.startWorkspaceSession('collapse',w),ids=['node:a:letters'];
 await controller.cut({sessionKey:'opened',session,projectId:w.id,viewId:'view:layers',displayIds:ids});const base={id:ids[0],targetLayerId:'layer:people',x:1,y:2,duplicate:'keep-both'};
 const blocked=await controller.preview({sessionKey:'opened',session,targets:[base],requestId:'blocked'});assert.equal(blocked.canCommit,false);assert.ok(blocked.conflicts.some(c=>c.kind==='transition-same-layer'));assert.deepEqual(session.workspace,w);
 const accepted=await controller.preview({sessionKey:'opened',session,targets:[{...base,removeTransitions:['route:collapse']}],requestId:'accepted'});assert.equal(accepted.canCommit,true);const moved=(await controller.commit({sessionKey:'opened',session,preview:accepted})).session;assert.deepEqual(moved.workspace.views[0].authoredDisplay.transitions,[]);const undone=await history(api,moved,'undo',{kind:'undo'});assert.deepEqual(undone.workspace,w);
});
