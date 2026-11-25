import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import * as C from '../../dist/workspace-commands/src/index.js';
import {decodeProject,encodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';
const base=JSON.parse(await readFile(new URL('../fixtures/record-fusion-context-v3.json',import.meta.url))),copy=structuredClone;
const operation={type:'record.fuse',viewId:'view:one',displayIds:['da','db'],keepRecordId:'a',keepDisplayId:'da',positionFromDisplayId:'db',styleFromDisplayId:'db',fields:{name:'甲乙',note:'乙备注'},branchChoices:[{viewId:'view:one',displayId:'disp:group',role:'member',keepBranchId:'group:b'}],contextTimestamp:'2026-11-25T09:00:00.000Z',contextActivityChoices:[{contextId:'ctx:one',kind:'activity'}],layoutChoices:[{viewId:'view:one',from:'remove'},{viewId:'view:one',contextId:'ctx:one',from:'keep'}]};
const out=process.env.FUSION_CONTEXT_EVIDENCE;
async function save(name,value){if(out){await mkdir(out,{recursive:true});await writeFile(`${out}/${name}`,JSON.stringify(value,null,2));}}
async function apply(api,session,id,action){const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;}

test('context references and independently chosen positions commit atomically, preserving history and evidence',async()=>{
 const before=copy(base),p=await C.previewRecordFusion(before,operation);assert.equal(p.canCommit,true,JSON.stringify(p.blockers));assert.deepEqual(before,base);
 assert.equal(p.contextImpacts.length,1);assert.equal(p.layoutImpacts.length,2);const w=p.candidate,c=w.contexts[0];
 assert.deepEqual(c.context.focusRecordIds,['a','c']);assert.deepEqual(c.context.activityRecordIds,['a']);assert.deepEqual(c.context.macroAnchorIds,['a']);
 assert.deepEqual(c.memberships.map(m=>[m.id,m.subject.kind,m.subject.id,m.role]),[['m:a','activity','a','作者'],['m:b','activity','a','研究对象']]);
 assert.deepEqual(c.anchors.map(a=>[a.id,a.subject.id,a.macroRecordId]),[['anchor:a','a','a'],['anchor:b','a','c']]);
 assert.equal(c.claims[0].id,'b');assert.equal(c.claims[0].statement,'b');assert.equal(c.paths[0].steps[0].note,'b');
 assert.deepEqual(c.claims[0].subjectIds,['a']);assert.deepEqual(c.claims[0].activityIds,['a']);assert.deepEqual(w.contextVersions[0],before.contextVersions[0]);assert.equal(c.context.version,3);
 assert.deepEqual(w.views[0].positions.a,{x:50,y:60});assert.deepEqual(w.views[0].contextLayouts['ctx:one'].positions.a,{x:11,y:21});assert.deepEqual(w.views[0].contextLayouts['ctx:one'].fixed.a,{x:11,y:21});
 assert.deepEqual(w.sources,before.sources);assert.deepEqual(w.sourceVersions,before.sourceVersions);
 assert.deepEqual(w.relations.map(r=>r.id),before.relations.map(r=>r.id));assert.deepEqual(w.citations,before.citations.map(c=>c.target.kind==='record'&&c.target.id==='b'?{...c,target:{...c.target,id:'a'}}:c));
 const api=C.createWorkspaceHistoryApi();let s=await api.startWorkspaceSession('context-fuse',before);s=await apply(api,s,'fusion',{kind:'edit',operations:[{...operation,expectedPreviewSha256:p.previewSha256}]});assert.deepEqual(s.workspace,w);
 const after=JSON.parse(api.serializeWorkspaceSession(s));s=await apply(api,s,'undo',{kind:'undo'});assert.deepEqual(s.workspace,before);const undo=JSON.parse(api.serializeWorkspaceSession(s));assert.deepEqual(undo.state.future,after.state.past);
 s=await apply(api,s,'redo',{kind:'redo'});assert.deepEqual(s.workspace,w);const redo=JSON.parse(api.serializeWorkspaceSession(s));assert.deepEqual(redo.state.past,after.state.past);
 await save('after.json',w);await save('history-after.json',after);await save('history-undo.json',undo);await save('history-redo.json',redo);await save('preview.json',C.publicRecordFusionPreview(p));
 if(out&&process.env.FUSION_CONTEXT_PROJECT){const project=await decodeProject(await readFile(process.env.FUSION_CONTEXT_PROJECT));const bytes=await encodeProject(await replaceProjectWorkspace(project,Buffer.from(JSON.stringify(w))));const opened=await decodeProject(bytes);assert.deepEqual(opened.workspace,w);assert.deepEqual(Buffer.from(opened.resources.get('attachments/test.txt')),Buffer.from('专题融合测试附件'));await writeFile(`${out}/fused.mlproj`,bytes);}
});

test('choices, stale state and unknown references never publish; valid self anchors remain',async()=>{
 const missing=await C.previewRecordFusion(base,{...operation,contextActivityChoices:[],layoutChoices:[]});assert.ok(missing.blockers.some(b=>b.kind==='context-activity-choice'));assert.equal(missing.layoutImpacts.length,2);assert.ok(missing.blockers.some(b=>b.kind==='layout-choice'));
 const p=await C.previewRecordFusion(base,operation),changed=copy(base);changed.records[2].fields.name='变化';const stale=await C.previewRecordFusion(changed,{...operation,expectedPreviewSha256:p.previewSha256});assert.ok(stale.blockers.some(b=>b.kind==='stale-preview'));await assert.rejects(C.prepareVersionedWorkspaceBatch(changed,[{...operation,expectedPreviewSha256:p.previewSha256}]));
 const extra=copy(base);extra.contexts[0].extension={pointer:'b'};const blocked=await C.previewRecordFusion(extra,operation);assert.ok(blocked.blockers.some(b=>b.kind==='context-reference'));
 const anchor=copy(base);const a=anchor.contexts[0].anchors[0];a.basis='historical_relation';a.relationIds=['rel:group'];delete a.reason;
 const plan=await C.previewRecordFusion(anchor,operation);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
 assert.equal(plan.candidate.contexts[0].anchors[0].subject.id,'a');assert.equal(plan.candidate.contexts[0].anchors[0].macroRecordId,'a');assert.deepEqual(plan.candidate.contexts[0].anchors[0].relationIds,['rel:group']);
});

test('same activity and single existing positions are retained without a choice',async()=>{
 const w=copy(base);w.contexts[0].context.activityRecordIds=['a','b'];w.contexts[0].memberships[0].subject.kind='activity';delete w.views[0].positions.a;delete w.views[0].contextLayouts['ctx:one'].positions.a;delete w.views[0].contextLayouts['ctx:one'].fixed.a;
 const op={...operation,contextActivityChoices:[],layoutChoices:[]},p=await C.previewRecordFusion(w,op);assert.equal(p.canCommit,true,JSON.stringify(p.blockers));assert.deepEqual(p.candidate.views[0].positions.a,{x:50,y:60});assert.deepEqual(p.candidate.views[0].contextLayouts['ctx:one'].positions.a,{x:51,y:61});
});

test('historic restore exposes mapping, leaves archives intact, and rejects stale or ambiguous identities',async()=>{
 const p=await C.previewRecordFusion(base,operation),w=p.candidate,op={type:'context.version.restore',contextId:'ctx:one',version:1,timestamp:'2026-11-25T10:00:00.000Z'};
 const r=await C.previewContextVersionRestore(w,op);assert.equal(r.canCommit,true,JSON.stringify(r.blockers));assert.ok(r.mappings.some(m=>m.from==='b'&&m.to==='a'));assert.deepEqual(r.candidate.contextVersions.slice(0,w.contextVersions.length),w.contextVersions);
 const doc=r.candidate.contexts[0];assert.equal(doc.context.version,4);assert.equal(doc.claims[0].id,'b');assert.equal(doc.claims[0].statement,'b');assert.deepEqual(doc.claims[0].subjectIds,['a']);
 const api=C.createWorkspaceHistoryApi();let s=await api.startWorkspaceSession('context-restore',w);s=await apply(api,s,'restore',{kind:'edit',operations:[{...op,expectedPreviewSha256:r.previewSha256}]});assert.deepEqual(s.workspace,r.candidate);const after=JSON.parse(api.serializeWorkspaceSession(s));s=await apply(api,s,'undo',{kind:'undo'});assert.deepEqual(s.workspace,w);assert.deepEqual(JSON.parse(api.serializeWorkspaceSession(s)).state.future,after.state.past);s=await apply(api,s,'redo',{kind:'redo'});assert.deepEqual(s.workspace,r.candidate);
 const stale=copy(w);stale.records[0].fields.name='外部变更';await assert.rejects(C.prepareVersionedWorkspaceBatch(stale,[{...op,expectedPreviewSha256:r.previewSha256}]));
 const absent=copy(w);delete absent.mailuoRecordFusionAliases;const blocked=await C.previewContextVersionRestore(absent,op);assert.equal(blocked.canCommit,false);assert.match(blocked.blockers.join(),/没有可确认的融合目标/);assert.deepEqual(absent.contextVersions,w.contextVersions);
 const reused=copy(w);reused.records.push(copy(base.records.find(x=>x.id==='b')));const ambiguous=await C.previewContextVersionRestore(reused,op);assert.equal(ambiguous.canCommit,false);assert.match(ambiguous.blockers.join(),/历史对象「乙」.*被当前对象占用/);
 await save('restore-preview.json',{...r,candidate:undefined});await save('restore-after.json',r.candidate);
});

test('successive fusions, a historic restore and undo retain exact identity mappings',async()=>{
 const first=await C.previewRecordFusion(base,operation),api=C.createWorkspaceHistoryApi();let s=await api.startWorkspaceSession('successive',base);
 s=await apply(api,s,'first',{kind:'edit',operations:[{...operation,expectedPreviewSha256:first.previewSha256}]});
 const secondOp={type:'record.fuse',viewId:'view:one',displayIds:['da','dc'],keepRecordId:'a',keepDisplayId:'da',positionFromDisplayId:'da',styleFromDisplayId:'da',fields:{name:'甲乙丙',note:'乙备注'},branchChoices:[],contextTimestamp:'2026-11-25T11:00:00.000Z',contextActivityChoices:[{contextId:'ctx:one',kind:'activity'}]};
 const second=await C.previewRecordFusion(s.workspace,secondOp);assert.equal(second.canCommit,true,JSON.stringify(second.blockers));
 s=await apply(api,s,'second',{kind:'edit',operations:[{...secondOp,expectedPreviewSha256:second.previewSha256}]});assert.deepEqual(s.workspace.mailuoRecordFusionAliases.aliases.map(({from,to})=>({from,to})),[{from:'b',to:'a'},{from:'c',to:'a'}]);assert.deepEqual(s.workspace.mailuoRecordFusionAliases.aliases.map(x=>x.source.name),['乙','丙']);
 const restore=await C.previewContextVersionRestore(s.workspace,{type:'context.version.restore',contextId:'ctx:one',version:1,timestamp:'2026-11-25T12:00:00.000Z'});assert.equal(restore.canCommit,true,JSON.stringify(restore.blockers));assert.deepEqual([...new Set(restore.mappings.map(x=>x.from))].sort(),['b','c']);
 const two=copy(s.workspace);s=await apply(api,s,'undo-second',{kind:'undo'});assert.deepEqual(s.workspace,first.candidate);s=await apply(api,s,'undo-first',{kind:'undo'});assert.deepEqual(s.workspace,base);s=await apply(api,s,'redo-first',{kind:'redo'});s=await apply(api,s,'redo-second',{kind:'redo'});assert.deepEqual(s.workspace,two);await save('successive-workspace.json',two);
});

test('two sessions cannot publish a stale context fusion, and rejected storage leaves data intact',async()=>{
 const store=C.createInMemoryWorkspaceHistoryStore(),leftApi=C.createWorkspaceHistoryApi(store),rightApi=C.createWorkspaceHistoryApi(store),left=await leftApi.startWorkspaceSession('contexts-two-sessions',base),right=await rightApi.loadWorkspaceSession('contexts-two-sessions');
 const p=await C.previewRecordFusion(base,operation),req={workspaceId:left.workspaceId,expectedRevision:left.revision,requestId:'fusion',action:{kind:'edit',operations:[{...operation,expectedPreviewSha256:p.previewSha256}]}};
 const prepared=await leftApi.prepareHistoryAction(left,req);await apply(rightApi,right,'rename',{kind:'edit',operations:[{type:'record.upsert',value:{...copy(base.records[2]),fields:{...base.records[2].fields,name:'另一会话'}},expectedRevision:0}]});
 await assert.rejects(leftApi.commitHistoryAction(left,prepared));const current=await leftApi.loadWorkspaceSession(left.workspaceId);assert.equal(current.workspace.records.find(r=>r.id==='c').fields.name,'另一会话');assert.deepEqual(current.workspace.contexts,base.contexts);assert.deepEqual(current.workspace.contextVersions,base.contextVersions);
 const failing={...C.createInMemoryWorkspaceHistoryStore(),async compareAndSwap(){throw Error('injected write failure');}},api=C.createWorkspaceHistoryApi(failing),session=await api.startWorkspaceSession('contexts-failure',base);
 await assert.rejects(apply(api,session,'failure',{kind:'edit',operations:[{...operation,expectedPreviewSha256:p.previewSha256}]}),/injected write failure/);const unchanged=await api.loadWorkspaceSession('contexts-failure');assert.deepEqual(unchanged.workspace,base);assert.equal(unchanged.canUndo,false);
});

test('identity chains flatten through a second surviving object and reverse cleanly',async()=>{
 const w=copy(base),template=w.relations.find(r=>r.id==='rel:other');for(let i=0;i<3;i++){const r=copy(template);r.id=`chain:${i}`;r.roles={left:['c'],right:['d']};w.relations.push(r);}
 const first=await C.previewRecordFusion(w,operation);assert.equal(first.canCommit,true,JSON.stringify(first.blockers));
 const api=C.createWorkspaceHistoryApi();let s=await api.startWorkspaceSession('identity-chain',w);s=await apply(api,s,'one',{kind:'edit',operations:[{...operation,expectedPreviewSha256:first.previewSha256}]});
 const op={type:'record.fuse',viewId:'view:one',displayIds:['da','dc'],keepRecordId:'c',keepDisplayId:'dc',positionFromDisplayId:'dc',styleFromDisplayId:'dc',fields:{name:'甲乙丙',note:'乙备注'},branchChoices:[],contextTimestamp:'2026-11-25T11:00:00Z',contextActivityChoices:[{contextId:'ctx:one',kind:'activity'}]};
 const second=await C.previewRecordFusion(s.workspace,op);assert.equal(second.canCommit,true,JSON.stringify(second.blockers));s=await apply(api,s,'two',{kind:'edit',operations:[{...op,expectedPreviewSha256:second.previewSha256}]});
 assert.deepEqual(s.workspace.mailuoRecordFusionAliases.aliases.map(({from,to})=>({from,to})),[{from:'b',to:'c'},{from:'a',to:'c'}]);assert.deepEqual(s.workspace.mailuoRecordFusionAliases.aliases.map(x=>x.source.name),['乙','甲乙']);const result=await C.previewContextVersionRestore(s.workspace,{type:'context.version.restore',contextId:'ctx:one',version:1,timestamp:'2026-11-25T12:00:00Z'});
 assert.equal(result.canCommit,true,JSON.stringify(result.blockers));assert.ok(result.mappings.some(x=>x.from==='b'&&x.to==='c'));assert.ok(result.mappings.some(x=>x.from==='a'&&x.to==='c'));
 const twice=copy(s.workspace);s=await apply(api,s,'undo-two',{kind:'undo'});assert.deepEqual(s.workspace,first.candidate);s=await apply(api,s,'undo-one',{kind:'undo'});assert.deepEqual(s.workspace,w);s=await apply(api,s,'redo-one',{kind:'redo'});s=await apply(api,s,'redo-two',{kind:'redo'});assert.deepEqual(s.workspace,twice);await save('identity-chain.json',twice);
});

test('an absorbed-only activity needs no arbitrary choice and unrelated layout data survives',async()=>{
 const w=copy(base),doc=w.contexts[0];doc.context.focusRecordIds=['b','c'];doc.context.macroAnchorIds=['b'];doc.memberships=doc.memberships.filter(m=>m.id==='m:b');doc.sections[0].membershipIds=['m:b'];doc.paths[0].steps=doc.paths[0].steps.filter(s=>s.membershipId==='m:b');doc.anchors=doc.anchors.filter(a=>a.id==='anchor:b');doc.context.anchorIds=['anchor:b'];doc.claims[0].subjectIds=['b'];
 w.views[1].contextLayouts={unrelated:{unexpected:true}};const op={...operation,contextActivityChoices:[]};
 const p=await C.previewRecordFusion(w,op);assert.equal(p.canCommit,true,JSON.stringify(p.blockers));assert.deepEqual(p.candidate.contexts[0].context.activityRecordIds,['a']);assert.deepEqual(p.candidate.views[1].contextLayouts,w.views[1].contextLayouts);
});

test('later deletion preserves historical mappings without blocking normal deletion or inventing a restore target',async()=>{
 const w=JSON.parse(await readFile(new URL('../fixtures/record-fusion-short-id-v3.json',import.meta.url),'utf8'));
 const op={type:'record.fuse',viewId:'v:one',displayIds:['n:x','n:y'],keepRecordId:'x',keepDisplayId:'n:x',positionFromDisplayId:'n:y',styleFromDisplayId:'n:y',fields:{name:'星月'},branchChoices:[]};
 const p=await C.previewRecordFusion(w,op);assert.equal(p.canCommit,true,JSON.stringify(p.blockers));const fused=p.candidate;
 const item={id:'x',expectedRevision:fused.records.find(r=>r.id==='x').revision??0};
 for(const deletion of [{type:'record.delete-linked',...item},{type:'record.delete-linked.batch',items:[item]}]){
  const result=await C.prepareVersionedWorkspaceBatch(fused,[deletion],{preview:true});assert.equal(result.blocked,undefined,JSON.stringify(result));
  assert.deepEqual(result.workspace.mailuoRecordFusionAliases,fused.mailuoRecordFusionAliases);assert.equal(result.workspace.records.some(r=>r.id==='x'),false);
 }
});

test('declared ordinary text and unrelated contexts with equal spelling are preserved',async()=>{
 const w=copy(base),doc=w.contexts[0];doc.context.scope={timeRange:'b',regions:['b'],keywords:['b']};doc.context.coverageGaps=['b'];doc.context.revisionHistory=[{revision:1,author:'b',at:'2026-01-01',summary:'b',ops:1}];doc.memberships[0].role='b';doc.memberships[0].addedBy='b';doc.paths[0].provenance=[{kind:'editorial',id:'b',note:'b'}];
 const other=copy(doc);other.context.id='ctx:unrelated';other.context.label='b';other.context.focusRecordIds=[];other.context.activityRecordIds=[];other.context.macroAnchorIds=[];other.context.claimIds=[];other.context.sectionIds=[];other.context.pathIds=[];other.context.anchorIds=[];other.context.viewIds=[];other.sections=[];other.memberships=[];other.anchors=[];other.paths=[];other.claims=[];w.contexts.push(other);
 const p=await C.previewRecordFusion(w,operation);assert.equal(p.canCommit,true,JSON.stringify(p.blockers));assert.deepEqual(p.candidate.contexts[1],other);assert.deepEqual(p.candidate.contexts[0].context.scope,doc.context.scope);assert.equal(p.candidate.contexts[0].memberships[0].role,'b');assert.deepEqual(p.candidate.contexts[0].paths[0].provenance,doc.paths[0].provenance);
});

test('author may choose ordinary-object status and independently retain the other layout positions',async()=>{
 const op={...operation,contextActivityChoices:[{contextId:'ctx:one',kind:'record'}],layoutChoices:[{viewId:'view:one',from:'keep'},{viewId:'view:one',contextId:'ctx:one',from:'remove'}]};
 const p=await C.previewRecordFusion(base,op);assert.equal(p.canCommit,true,JSON.stringify(p.blockers));assert.deepEqual(p.candidate.contexts[0].context.activityRecordIds,[]);
 assert.deepEqual(p.candidate.contexts[0].memberships.map(m=>m.subject.kind),['record','record']);assert.equal(p.candidate.contexts[0].anchors[1].subject.kind,'record');
 assert.deepEqual(p.candidate.views[0].positions.a,{x:10,y:20});assert.deepEqual(p.candidate.views[0].contextLayouts['ctx:one'].positions.a,{x:51,y:61});assert.equal(Object.hasOwn(p.candidate.views[0].contextLayouts['ctx:one'].fixed,'a'),false);
});

test('restore groups one identity pair and exposes readable source evidence and affected context items',async()=>{
 const p=await C.previewRecordFusion(base,operation),r=await C.previewContextVersionRestore(p.candidate,{type:'context.version.restore',contextId:'ctx:one',version:1,timestamp:'2026-11-25T14:00:00Z'});
 assert.equal(r.canCommit,true,JSON.stringify(r.blockers));assert.ok(r.mappings.length>1);assert.equal(r.mappingGroups.length,1);const group=r.mappingGroups[0];
 assert.deepEqual([group.from,group.to,group.source.name,group.source.typeLabel],['b','a','乙','人物']);assert.deepEqual(Object.keys(group.source).sort(),['display','name','typeLabel']);
 assert.deepEqual(group.source.display,{viewName:'主视图',layerName:'第一层',position:{x:90,y:10}});assert.ok(group.impacts.some(i=>i.label.includes('专题关联对象')));assert.ok(group.impacts.some(i=>i.label.includes('单元')&&i.label.includes('研究对象')));assert.ok(group.impacts.some(i=>i.label.includes('锚点')));assert.ok(group.impacts.some(i=>i.label.includes('主张')));
 assert.equal(new Set(group.impacts.map(i=>i.label)).size,group.impacts.length);await save('readable-preview.json',{mappingGroups:r.mappingGroups,mappings:r.mappings});
});

test('activity choices preview exact subject kind changes, preserving all unrelated members and anchors',async()=>{
 const w=copy(base),doc=w.contexts[0],member=copy(doc.memberships[0]);member.id='m:c';member.subject={kind:'record',id:'c'};member.role='无关角色';doc.memberships.push(member);doc.sections[0].membershipIds.push('m:c');
 const anchor=copy(doc.anchors[0]);anchor.id='anchor:c';anchor.subject={kind:'record',id:'c'};anchor.macroRecordId='c';anchor.reason='无关锚点';doc.anchors.push(anchor);doc.context.anchorIds.push(anchor.id);
 const p=await C.previewRecordFusion(w,operation);assert.equal(p.canCommit,true,JSON.stringify(p.blockers));const impact=p.contextImpacts[0];assert.equal(impact.contextLabel,'专题一');
 assert.deepEqual(impact.activity.options.activity.kindChanges.map(x=>[x.resource,x.id,x.object,x.recordName,x.beforeKind,x.afterKind]),[['membership','m:a','keep','甲','record','activity'],['anchor','anchor:a','keep','甲','record','activity']]);
 assert.deepEqual(impact.activity.options.record.kindChanges.map(x=>[x.resource,x.id,x.beforeKind,x.afterKind]),[['membership','m:b','activity','record'],['anchor','anchor:b','activity','record']]);
 assert.equal(impact.activity.options.activity.kindChanges[0].summary,'单元「单元」的成员（作者）：保留对象「甲」从普通对象改为活动对象');
 assert.equal(impact.activity.options.record.kindChanges[1].summary,'锚点（研究者定义 · 保留第二锚点）：被并入对象「乙」从活动对象改为普通对象');
 assert.equal(impact.activity.options.activity.resultIsActivity,true);assert.equal(impact.activity.options.record.resultIsActivity,false);
 assert.deepEqual(p.candidate.contexts[0].memberships.find(m=>m.id==='m:c'),member);assert.deepEqual(p.candidate.contexts[0].anchors.find(a=>a.id==='anchor:c'),anchor);
 await save('activity-preview.json',impact);
});

test('same-name and unnamed records retain distinct identity evidence without merging sources by title',async()=>{
 const same=copy(base);same.records.find(r=>r.id==='a').fields.name='同名';same.records.find(r=>r.id==='b').fields.name='同名';same.sources.forEach(s=>s.title='同名来源');
 const op={...operation,fields:{name:'同名',note:'甲备注'}},p=await C.previewRecordFusion(same,op);assert.equal(p.canCommit,true,JSON.stringify(p.blockers));
 assert.equal(p.candidate.mailuoRecordFusionAliases.aliases[0].source.name,'同名');assert.deepEqual(p.candidate.sources,same.sources);assert.deepEqual(p.candidate.sourceVersions,same.sourceVersions);assert.deepEqual(p.candidate.records.find(r=>r.id==='a').mailuoFieldSources.fields[0].sourceIds,['src:red','src:blue']);
 const r=await C.previewContextVersionRestore(p.candidate,{type:'context.version.restore',contextId:'ctx:one',version:1,timestamp:'2026-11-25T14:00:00Z'});assert.equal(r.canCommit,true,JSON.stringify(r.blockers));assert.equal(r.mappingGroups[0].source.name,'同名');
 const unnamed=copy(base);unnamed.schema.recordTypes[0].fields.find(f=>f.id==='name').required=false;delete unnamed.records.find(r=>r.id==='a').fields.name;delete unnamed.records.find(r=>r.id==='b').fields.name;
 const q=await C.previewRecordFusion(unnamed,{...operation,fields:{note:'合并说明'}});assert.equal(q.canCommit,true,JSON.stringify(q.blockers));assert.equal(q.candidate.mailuoRecordFusionAliases.aliases[0].source.name,'');assert.equal(q.candidate.mailuoRecordFusionAliases.aliases[0].source.display.position.x,90);
});

test('identity evidence is minimal and malformed or earlier trial alias formats are rejected',async()=>{
 const p=await C.previewRecordFusion(base,operation),w=p.candidate,entry=w.mailuoRecordFusionAliases.aliases[0];assert.deepEqual(Object.keys(entry.source).sort(),['display','name','typeLabel']);assert.ok(!JSON.stringify(entry.source).includes('乙备注'));
 const old=copy(w);old.mailuoRecordFusionAliases.version=1;const op={type:'context.version.restore',contextId:'ctx:one',version:1,timestamp:'2026-11-25T14:00:00Z'},blocked=await C.previewContextVersionRestore(old,op);assert.equal(blocked.canCommit,false);assert.match(blocked.blockers.join(),/融合身份记录格式无法识别/);assert.deepEqual(old.contextVersions,w.contextVersions);
 const malformed=copy(w);malformed.mailuoRecordFusionAliases.aliases[0].source.hidden={ref:'a'};const restore=await C.previewContextVersionRestore(malformed,op);assert.equal(restore.canCommit,false);assert.match(restore.blockers.join(),/融合身份记录有冲突/);
});

test('activity choice preserves the relative order of unaffected activity IDs',async()=>{
 const w=copy(base),doc=w.contexts[0];doc.context.activityRecordIds=['a','c'];doc.memberships.find(m=>m.id==='m:a').subject.kind='activity';doc.memberships.find(m=>m.id==='m:b').subject.kind='record';
 const p=await C.previewRecordFusion(w,operation);assert.equal(p.canCommit,true,JSON.stringify(p.blockers));assert.deepEqual(p.candidate.contexts[0].context.activityRecordIds,['a','c']);
});

test('the author-visible original name is preserved in full without retaining discarded fields',async()=>{
 const w=copy(base),longName='人物'+('甲'.repeat(350));w.records.find(r=>r.id==='b').fields.name=longName;w.records.find(r=>r.id==='b').fields.note='作者明确没有选用的完整说明';
 const p=await C.previewRecordFusion(w,operation);assert.equal(p.canCommit,true,JSON.stringify(p.blockers));const identity=p.candidate.mailuoRecordFusionAliases.aliases[0].source;
 assert.equal(identity.name,longName);assert.ok(!JSON.stringify(identity).includes('作者明确没有选用的完整说明'));const r=await C.previewContextVersionRestore(p.candidate,{type:'context.version.restore',contextId:'ctx:one',version:1,timestamp:'2026-11-25T15:00:00Z'});assert.equal(r.mappingGroups[0].source.name,longName);
});
