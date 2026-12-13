import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {planCrossViewCut} from '../../dist/workspace-commands/src/cross-view-cut.js';
import {createWorkspaceHistoryApi,CutPasteHistoryController} from '../../dist/workspace-commands/src/index.js';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function sample(){
 const raw=structuredClone(fixture);raw.formatVersion='0.5.3';raw.exchange={format:'mailuo-exchange',version:1};
 const a=raw.views[0];a.authoredDisplay.transitions=[{id:'transition:a',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}];
 a.authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#123456'}}]},edge:{displays:[{displayId:'display:letter:letters',style:{color:'#445566'},branches:[{branchId:'sender',style:{line:'dashed'}},{branchId:'author',style:{line:'dotted'}}]}]}};
 raw.views[1]={id:'view:other',label:'目标',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,layers:[{id:'layer:target',name:'目标层',visible:true}],nodeDisplays:[],relationDisplays:[]}};
 raw.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙档案'}]}];raw.citations=[{id:'citation:source',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified'}];return raw;
}
const target=id=>({id,targetLayerId:'layer:target',x:40,y:60});
test('partial relation, explicit transition and atomic undo/redo',async()=>{
 const before=sample(),ids=['node:a:letters'];let next=0;const allocate=()=>`allocated:${++next}`;
 const blocked=await planCrossViewCut(before,'view:layers','view:other',ids.map(target),[],allocate);assert.equal(blocked.canCommit,false);assert.deepEqual(blocked.transitions.map(t=>t.id),['transition:a']);
 const plan=await planCrossViewCut(before,'view:layers','view:other',ids.map(target),['transition:a'],allocate);assert.equal(plan.canCommit,true);assert.equal(plan.relations[0].partial,true);assert.deepEqual(plan.relations[0].branchIds,['sender','author']);
 const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('cross:test',before);
 const commit=async(action,requestId)=>{const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId,action};session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;};
 await commit({kind:'edit',operations:plan.operations},'move');const after=structuredClone(session.workspace);
 assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.citations,before.citations);
 const src=after.views[0].authoredDisplay,dst=after.views[1].authoredDisplay;
 assert.deepEqual(src.relationDisplays[0].branches.map(b=>b.id),['recipient']);assert.deepEqual(dst.relationDisplays[0].branches.map(b=>b.id),['sender','author']);
 assert.equal(dst.nodeDisplays[0].id,'node:a:letters');assert.equal(src.transitions.length,0);
 assert.equal(after.views[1].authoredStyles.node.displays[0].style.fill,'#123456');assert.deepEqual(after.views[1].authoredStyles.edge.displays[0].branches.map(b=>b.branchId),['sender','author']);
 await commit({kind:'undo'},'undo');assert.deepEqual(session.workspace,before);await commit({kind:'redo'},'redo');assert.deepEqual(session.workspace,after);
});
test('target duplicate requires choice and occupied identities do not bind stale styles',async()=>{
 const before=sample(),dest=before.views[1];dest.authoredDisplay.nodeDisplays.push({id:'existing:a',entityId:'person:a',layerId:'layer:target',position:{x:1,y:2}});
 dest.authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#abcdef'}}]}};
 const blocked=await planCrossViewCut(before,'view:layers','view:other',[target('node:a:letters')],['transition:a']);assert.equal(blocked.canCommit,false);assert.equal(blocked.duplicates.length,1);
 let n=0;const plan=await planCrossViewCut(before,'view:layers','view:other',[{...target('node:a:letters'),duplicate:'keep-both'}],['transition:a'],()=>`new:${++n}`);
 assert.equal(plan.canCommit,true);assert.notEqual(plan.nodeIds['node:a:letters'],'node:a:letters');
});
test('controller binds both views and rejects a stale cross-view preview',async()=>{
 const before=sample(),api=createWorkspaceHistoryApi(),ctl=new CutPasteHistoryController(api);let session=await api.startWorkspaceSession('cross:controller',before);
 await ctl.cut({sessionKey:'open:one',session,projectId:'project:one',viewId:'view:layers',displayIds:['node:a:letters']});
 await assert.rejects(ctl.preview({sessionKey:'open:one',session,targetViewId:'view:other',targets:[target('node:b:letters')],requestId:'wrong-selection'}),/剪切标记不一致/);assert.ok(ctl.selection);
 const blocked=await ctl.preview({sessionKey:'open:one',session,targetViewId:'view:other',targets:[target('node:a:letters')],requestId:'blocked'});
 assert.equal(blocked.canCommit,false);assert.equal(blocked.crossView.transitions.length,1);
 const old=await ctl.preview({sessionKey:'open:one',session,targetViewId:'view:other',targets:[target('node:a:letters')],removeTransitions:['transition:a'],requestId:'old'});
 const plan=await ctl.preview({sessionKey:'open:one',session,targetViewId:'view:other',targets:[target('node:a:letters')],removeTransitions:['transition:a'],requestId:'current'});
 await assert.rejects(ctl.commit({sessionKey:'open:one',session,targetViewId:'view:other',preview:old}),/stale|invalid/);
 await assert.rejects(ctl.commit({sessionKey:'open:one',session,targetViewId:'view:layers',preview:plan}),/stale|invalid/);
 const result=await ctl.commit({sessionKey:'open:one',session,targetViewId:'view:other',preview:plan});assert.equal(result.session.revision,1);assert.equal(ctl.selection,null);
 assert.deepEqual(result.session.workspace.relations,before.relations);assert.equal(result.session.workspace.views[1].authoredDisplay.relationDisplays[0].branches.length,2);
});
test('complete relation moves without merging an existing target relation display',async()=>{
 const before=sample(),targetView=before.views[1];targetView.authoredDisplay.nodeDisplays.push(
  {id:'target:a',entityId:'person:a',layerId:'layer:target',position:{x:10,y:10}},
  {id:'target:b',entityId:'person:b',layerId:'layer:target',position:{x:100,y:10}});
 targetView.authoredDisplay.relationDisplays.push({id:'existing:relation',relationId:'relation:letter',layerId:'layer:target',branches:[
  {id:'old:sender',role:'sender',participantId:'person:a',nodeDisplayId:'target:a'}]});
 let n=0;const targets=['node:a:letters','node:b:letters'].map(id=>({...target(id),duplicate:'keep-both'}));
 const plan=await planCrossViewCut(before,'view:layers','view:other',targets,['transition:a'],()=>`created:${++n}`);assert.equal(plan.canCommit,true);assert.equal(plan.relations[0].partial,false);
 const api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('cross:full',before),request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'full',action:{kind:'edit',operations:plan.operations}};
 const after=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session.workspace;
 assert.deepEqual(after.views[1].authoredDisplay.relationDisplays[0],before.views[1].authoredDisplay.relationDisplays[0]);
 assert.equal(after.views[1].authoredDisplay.relationDisplays[1].id,'display:letter:letters');assert.deepEqual(after.views[1].authoredDisplay.relationDisplays[1].branches.map(b=>b.id),['sender','recipient','author']);
 assert.ok(after.views[0].authoredDisplay.nodeDisplays.some(n=>n.id==='node:a:people'));assert.deepEqual(after.citations,before.citations);
});
test('unknown references and occupied style data refuse movement without changing input',async()=>{
 const before=sample(),copy=structuredClone(before);before.views[0].unknownPointer={viewId:'view:layers',nodeDisplayId:'node:a:letters'};
 await assert.rejects(planCrossViewCut(before,'view:layers','view:other',[target('node:a:letters')],['transition:a']),/扩展数据/);
 delete before.views[0].unknownPointer;assert.deepEqual(before,copy);
 before.views[1].authoredStyles={format:'unrecognized'};
 await assert.rejects(planCrossViewCut(before,'view:layers','view:other',[target('node:a:letters')],['transition:a']),/样式/);
});
test('a dangling identity in target opaque metadata does not attach to a moved display',async()=>{
 const before=sample();before.views[1].unknownPointer={reference:'node:a:letters'};let n=0;
 const plan=await planCrossViewCut(before,'view:layers','view:other',[target('node:a:letters')],['transition:a'],()=>`isolated:${++n}`);
 assert.notEqual(plan.nodeIds['node:a:letters'],'node:a:letters');
 const api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('cross:opaque-target',before),request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'move',action:{kind:'edit',operations:plan.operations}};
 const after=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session.workspace;assert.deepEqual(after.views[1].unknownPointer,before.views[1].unknownPointer);assert.ok(!after.views[1].authoredDisplay.nodeDisplays.some(n=>n.id==='node:a:letters'));
});
test('display IDs that are JavaScript object property names remain ordinary identities',async()=>{
 const before=sample(),view=before.views[0];view.authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').id='__proto__';
 for(const display of view.authoredDisplay.relationDisplays)for(const branch of display.branches)if(branch.nodeDisplayId==='node:a:letters')branch.nodeDisplayId='__proto__';
 view.authoredDisplay.transitions[0].upperNodeDisplayId='__proto__';view.authoredStyles.node.displays[0].nodeDisplayId='__proto__';
 const plan=await planCrossViewCut(before,'view:layers','view:other',[target('__proto__')],['transition:a']);assert.equal(plan.canCommit,true);assert.equal(plan.nodeIds['__proto__'],'__proto__');
 const api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('cross:property-name',before),request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'move',action:{kind:'edit',operations:plan.operations}};
 const after=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session.workspace;assert.ok(after.views[1].authoredDisplay.nodeDisplays.some(n=>n.id==='__proto__'));assert.ok(after.views[1].authoredDisplay.relationDisplays[0].branches.every(b=>b.nodeDisplayId==='__proto__'));
});
test('cross-view publication failure and lost acknowledgement use the same request receipt',async()=>{
 const before=sample(),api=createWorkspaceHistoryApi();let fault='before';
 const wrapper={...api,async commitHistoryAction(session,prepared){if(fault==='before')throw Error('injected pre-publication failure');const result=await api.commitHistoryAction(session,prepared);if(fault==='after')throw Error('injected lost acknowledgement');return result;}};
 const ctl=new CutPasteHistoryController(wrapper),session=await api.startWorkspaceSession('cross:fault',before);
 await ctl.cut({sessionKey:'cross:fault-open',session,projectId:'p',viewId:'view:layers',displayIds:['node:a:letters']});
 const preview=await ctl.preview({sessionKey:'cross:fault-open',session,targetViewId:'view:other',targets:[target('node:a:letters')],removeTransitions:['transition:a'],requestId:'same-request'});
 await assert.rejects(ctl.commit({sessionKey:'cross:fault-open',session,targetViewId:'view:other',preview}),/pre-publication/);assert.deepEqual((await api.loadWorkspaceSession('cross:fault')).workspace,before);assert.ok(ctl.selection);
 fault='after';const result=await ctl.commit({sessionKey:'cross:fault-open',session,targetViewId:'view:other',preview});assert.equal(result.receipt.replayed,true);assert.equal(result.session.revision,1);assert.equal(ctl.selection,null);assert.equal(JSON.parse(api.serializeWorkspaceSession(result.session)).state.receipts.length,1);
});
test('other-tab publication rejects a prepared cross-view edit and keeps the cut mark',async()=>{
 const before=sample(),api=createWorkspaceHistoryApi(),ctl=new CutPasteHistoryController(api),session=await api.startWorkspaceSession('cross:concurrent',before);
 await ctl.cut({sessionKey:'cross:open',session,projectId:'p',viewId:'view:layers',displayIds:['node:a:letters']});
 const preview=await ctl.preview({sessionKey:'cross:open',session,targetViewId:'view:other',targets:[target('node:a:letters')],removeTransitions:['transition:a'],requestId:'paste'});
 const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'other',action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,value:{...before.records[1],fields:{name:'乙改'}}}]}};
 const changed=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
 await assert.rejects(ctl.commit({sessionKey:'cross:open',session,targetViewId:'view:other',preview}),/stale|revision|changed/i);assert.ok(ctl.selection);assert.deepEqual((await api.loadWorkspaceSession('cross:concurrent')).workspace,changed.workspace);
});
test('partial and hidden participants are reported without joining another display',async()=>{
 const before=sample(),display=before.views[0].authoredDisplay.relationDisplays[0];display.branches.find(b=>b.role==='author').nodeDisplayId='node:a:people';
 const decoded=await decodeWorkspaceV3(JSON.stringify(before)),view=decoded.views[0],graph=decoded.editor.snapshot;
 const complete=projectAuthoredView(view,graph);assert.equal(complete.status,'authored');assert.ok(complete.projection.edges.filter(e=>e.displayId===display.id).every(e=>!e.partial));
 const hidden=projectAuthoredView(view,graph,{sessionHiddenLayerIds:new Set(['layer:people'])});const edges=hidden.projection.edges.filter(e=>e.displayId===display.id);
 assert.equal(edges.length,2);assert.ok(edges.every(e=>e.partial));assert.deepEqual(edges[0].partial.missing,[{role:'author',participantId:'person:a'}]);
 const partial=structuredClone(view);partial.authoredDisplay.relationDisplays[0].branches=partial.authoredDisplay.relationDisplays[0].branches.filter(b=>b.role!=='recipient');
 const viewed=projectAuthoredView(partial,graph);const partialEdges=viewed.projection.edges.filter(e=>e.displayId===display.id);
 assert.equal(partialEdges.length,2);assert.deepEqual(partialEdges[0].partial.missing,[{role:'recipient',participantId:'person:b'}]);
});
test('same-view move requires explicit removal of a transition that becomes same-layer',async()=>{
 const before=sample(),api=createWorkspaceHistoryApi(),ctl=new CutPasteHistoryController(api);
 before.views[0].authoredDisplay.relationDisplays=[];
 const session=await api.startWorkspaceSession('same:transition',before);
 await ctl.cut({sessionKey:'same:open',session,projectId:'p',viewId:'view:layers',displayIds:['node:a:letters']});
 const t={id:'node:a:letters',targetLayerId:'layer:people',x:20,y:30,duplicate:'keep-both'};
 const blocked=await ctl.preview({sessionKey:'same:open',session,targets:[t],requestId:'blocked'});assert.equal(blocked.canCommit,false);assert.ok(blocked.conflicts.some(c=>c.kind==='transition-same-layer'));
 const preview=await ctl.preview({sessionKey:'same:open',session,targets:[{...t,removeTransitions:['transition:a']}],requestId:'confirmed'});assert.equal(preview.canCommit,true);
 const result=await ctl.commit({sessionKey:'same:open',session,preview});assert.deepEqual(result.session.workspace.views[0].authoredDisplay.transitions,[]);assert.deepEqual(before.views[0].authoredDisplay.transitions,[{id:'transition:a',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}]);
});
test('a third participant stays in the source while the selected two move',async()=>{
 const before=sample();before.schema.relationTypes[0].roles.observer={min:1,max:1};before.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});before.relations[0].roles.observer=['person:c'];
 before.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:220,y:20}});
 before.views[0].authoredDisplay.relationDisplays[0].branches.push({id:'observer',role:'observer',participantId:'person:c',nodeDisplayId:'node:c:letters'});
 const targets=['node:a:letters','node:b:letters'].map(target);const plan=await planCrossViewCut(before,'view:layers','view:other',targets,['transition:a']);assert.equal(plan.canCommit,true);assert.equal(plan.relations[0].partial,true);
 const api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('cross:third',before),request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'third',action:{kind:'edit',operations:plan.operations}};
 const after=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session.workspace;assert.deepEqual(after.views[0].authoredDisplay.relationDisplays[0].branches.map(b=>b.id),['observer']);assert.deepEqual(after.views[1].authoredDisplay.relationDisplays[0].branches.map(b=>b.id),['sender','recipient','author']);assert.deepEqual(after.relations,before.relations);
});
test('a transition whose two endpoints move to different destination layers remains valid',async()=>{
 const before=sample();before.views[1].authoredDisplay.layers.push({id:'layer:other',name:'另一目标层',visible:true});before.views[1].opaque={dangling:'transition:a'};
 let n=0;const targets=[target('node:a:letters'),{...target('node:a:people'),targetLayerId:'layer:other',x:80,y:100}];
 const plan=await planCrossViewCut(before,'view:layers','view:other',targets,[],()=>`new:transition:${++n}`);assert.equal(plan.canCommit,true);assert.deepEqual(plan.transitions,[]);assert.notEqual(plan.transitionIds['transition:a'],'transition:a');
 const api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('cross:transition-transfer',before),request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'move',action:{kind:'edit',operations:plan.operations}};
 const after=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session.workspace;assert.deepEqual(after.views[0].authoredDisplay.transitions,[]);
 assert.deepEqual(after.views[1].authoredDisplay.transitions,[{id:plan.transitionIds['transition:a'],upperNodeDisplayId:plan.nodeIds['node:a:letters'],lowerNodeDisplayId:plan.nodeIds['node:a:people']}]);assert.deepEqual(after.views[1].opaque,before.views[1].opaque);
});
test('cross-view result remains uncertain when publication succeeds and receipt lookup fails',async()=>{
 const before=sample(),api=createWorkspaceHistoryApi();let unavailable=false;
 const wrapper={...api,async commitHistoryAction(session,prepared){await api.commitHistoryAction(session,prepared);unavailable=true;throw Error('lost acknowledgement');},async loadWorkspaceSession(id){if(unavailable)throw Error('receipt unavailable');return api.loadWorkspaceSession(id);}};
 const ctl=new CutPasteHistoryController(wrapper),session=await api.startWorkspaceSession('cross:uncertain',before);await ctl.cut({sessionKey:'cross:uncertain-open',session,projectId:'p',viewId:'view:layers',displayIds:['node:a:letters']});
 const preview=await ctl.preview({sessionKey:'cross:uncertain-open',session,targetViewId:'view:other',targets:[target('node:a:letters')],removeTransitions:['transition:a'],requestId:'uncertain'});
 await assert.rejects(ctl.commit({sessionKey:'cross:uncertain-open',session,targetViewId:'view:other',preview}),/结果暂时无法确认/);assert.ok(ctl.selection);assert.equal((await api.loadWorkspaceSession('cross:uncertain')).revision,1);
});

test('a complete multi-meaning line is not reported as partial and all roles keep their meaning',async()=>{
 const {decodeProject}=await import('../../dist/project-files/src/index.js');
 const {workspace}=await decodeProject(await readFile(new URL('../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url)));
 const from=workspace.views[0],line=from.authoredDisplay.relationDisplays[0];
 workspace.views.push(sample().views[1]);
 const targets=[...new Set(line.branches.map(b=>b.nodeDisplayId))].map(target);
 const whole=await planCrossViewCut(workspace,from.id,'view:other',targets);
 assert.ok(whole.canCommit);assert.equal(whole.relations.length,1);
 assert.equal(whole.relations[0].incomplete,false);
 assert.equal(whole.relations[0].partial,false);
 assert.equal(whole.relations[0].moved.length,6);
 const part=await planCrossViewCut(workspace,from.id,'view:other',[targets[0]]);
 const effect=part.relations[0];
 assert.equal(effect.incomplete,false);assert.equal(effect.partial,true);
 for(const branches of [effect.remaining,effect.moved]){
   assert.deepEqual(new Set(branches.map(b=>b.semanticId)),new Set(line.branches.map(b=>b.semanticId)));
 }
});
