import {preserveTopicSides} from '../../view-engine/src/topic-sides.js';
import {retainTopicParents} from '../../view-engine/src/topic-integrity.js';
import type {AuthoredStylesConfig,AuthoredViewNodeDisplay,AuthoredRelationBranch} from '../../core-model/src/index.js';
import {decodeWorkspaceV3} from '../../package-io/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,ViewEditor,inspectAuthoredDisplay,inspectAuthoredStyles,type ViewOp} from '../../view-engine/src/index.js';
import {previewNodeDisplayDeletion} from './node-display-deletion.js';
import {supportsExistingLayerStyleCopy} from './copy-style-safety.js';
import {createIdentityReservations,type AllocatedIdentityKind} from './identity-reservations.js';
import type {CutPasteTarget} from './cut-clipboard.js';

export interface CrossViewTransitionImpact {id:string;upperNodeDisplayId:string;lowerNodeDisplayId:string;upperLayer:string;lowerLayer:string;upperName:string;lowerName:string;reason:'cross-view'|'same-layer';}
type BranchEnd=Pick<AuthoredRelationBranch,'role'|'participantId'|'nodeDisplayId'|'semanticId'>;
export interface CrossViewCutPlan {
  duplicates:{nodeDisplayId:string;existingDisplayIds:string[]}[];
  transitions:CrossViewTransitionImpact[];
  relations:{displayId:string;relationId:string;label:string;branchIds:string[];partial:boolean;incomplete:boolean;
    moved:BranchEnd[];remaining:BranchEnd[]}[];
  canCommit:boolean;
  operations?:{type:'view.edit';viewId:string;operations:ViewOp[]}[];
  nodeIds:Record<string,string>;displayIds:Record<string,string>;transitionIds:Record<string,string>;
}
const clone=<T>(x:T):T=>structuredClone(x);

/** Plan both views from one workspace snapshot. No stored project data is modified here. */
export async function planCrossViewCut(input:unknown,sourceViewId:string,targetViewId:string,targets:readonly CutPasteTarget[],
  removeTransitions:readonly string[]=[],allocate:()=>string=()=>crypto.randomUUID()):Promise<CrossViewCutPlan>{
  if(typeof sourceViewId!=='string'||!sourceViewId.trim()||typeof targetViewId!=='string'||!targetViewId.trim())throw Error('源视图和目标视图不能为空。');
  if(sourceViewId===targetViewId)throw Error('跨视图计划需要不同的源视图和目标视图。');
  if(!Array.isArray(targets)||!targets.length||targets.some(t=>!t||typeof t!=='object'||typeof t.id!=='string'||!t.id.trim()||Object.keys(t).some(key=>!['id','targetLayerId','x','y','duplicate'].includes(key)))||new Set(targets.map(t=>t.id)).size!==targets.length)throw Error('请选择不同的节点显示。');
  if(!Array.isArray(removeTransitions)||removeTransitions.some(id=>typeof id!=='string'||!id.trim())||new Set(removeTransitions).size!==removeTransitions.length)throw Error('对应选择无效。');
  const decoded=await decodeWorkspaceV3(JSON.stringify(input)),source=decoded.views.find(v=>v.id===sourceViewId),target=decoded.views.find(v=>v.id===targetViewId);
  if(!source||!target)throw Error('源视图或目标视图不存在。');
  const si=inspectAuthoredDisplay(source),ti=inspectAuthoredDisplay(target);
  if(si.status!=='authored'||ti.status!=='authored')throw Error('源视图和目标视图均需有可编辑图层。');
  const src=si.config,dst=ti.config,ids=new Set(targets.map(t=>t.id));
  const nodes=src.nodeDisplays.filter(n=>ids.has(n.id));if(nodes.length!==ids.size)throw Error('剪切的节点显示已变化，请重新剪切。');
  for(const t of targets){if(!Number.isFinite(t.x)||!Number.isFinite(t.y)||!dst.layers.some(l=>l.id===t.targetLayerId))throw Error('目标图层或位置无效。');if(t.duplicate!==undefined&&t.duplicate!=='keep-both')throw Error('重复显示选择无效。');}
  const touched=(src.transitions??[]).filter(t=>ids.has(t.upperNodeDisplayId)||ids.has(t.lowerNodeDisplayId));
  const invalid=touched.filter(t=>{const upper=targets.find(x=>x.id===t.upperNodeDisplayId),lower=targets.find(x=>x.id===t.lowerNodeDisplayId);return !upper||!lower||upper.targetLayerId===lower.targetLayerId;});
  const transitions=invalid.map(t=>{
    const upper=src.nodeDisplays.find(n=>n.id===t.upperNodeDisplayId),lower=src.nodeDisplays.find(n=>n.id===t.lowerNodeDisplayId);
    if(!upper||!lower)throw Error('层间对应的节点显示不存在。');
    const name=(id:string)=>{const record=decoded.editor.snapshot.records.get(id);return typeof record?.fields.name==='string'?record.fields.name:id;};
    return {id:t.id,upperNodeDisplayId:upper.id,lowerNodeDisplayId:lower.id,upperLayer:src.layers.find(l=>l.id===upper.layerId)?.name??upper.layerId,lowerLayer:src.layers.find(l=>l.id===lower.layerId)?.name??lower.layerId,
      upperName:name(upper.entityId),lowerName:name(lower.entityId),reason:ids.has(upper.id)&&ids.has(lower.id)?'same-layer' as const:'cross-view' as const};
  });
  if(removeTransitions.some(id=>!transitions.some(t=>t.id===id)))throw Error('移除选择包含无关对应。');
  const duplicates=targets.flatMap(t=>{const node=nodes.find(n=>n.id===t.id)!,existing=dst.nodeDisplays.filter(n=>n.entityId===node.entityId).map(n=>n.id);return existing.length&&t.duplicate!=='keep-both'?[{nodeDisplayId:t.id,existingDisplayIds:existing}]:[];});
  const relations=src.relationDisplays.flatMap(display=>{const branches=display.branches.filter(b=>ids.has(b.nodeDisplayId));if(!branches.length)return [];
    const relation=decoded.editor.snapshot.relations.get(display.relationId);if(!relation)throw Error('关联的共享关系不存在。');
    const identity=({role,participantId,nodeDisplayId,semanticId}:AuthoredRelationBranch):BranchEnd=>
      ({role,participantId,nodeDisplayId,...(semanticId!==undefined?{semanticId}:{})});
    const meanings=relation.mailuoSemantics?.items;
    const expected=(meanings?.length?meanings:[{id:undefined,roles:relation.roles}]).flatMap(item=>
      Object.entries(item.roles).flatMap(([role,participants])=>participants.map(id=>JSON.stringify([item.id,role,id])))).sort();
    const actual=display.branches.map(b=>JSON.stringify([b.semanticId??meanings?.[0]?.id,b.role,b.participantId])).sort();
    return [{displayId:display.id,relationId:display.relationId,label:String(relation.fields.alias??relation.typeId),branchIds:branches.map(b=>b.id),partial:branches.length!==display.branches.length,incomplete:JSON.stringify(expected)!==JSON.stringify(actual),moved:branches.map(identity),remaining:display.branches.filter(b=>!ids.has(b.nodeDisplayId)).map(identity)}];});
  const basic={duplicates,transitions,relations,nodeIds:Object.create(null) as Record<string,string>,displayIds:Object.create(null) as Record<string,string>,transitionIds:Object.create(null) as Record<string,string>};
  if(duplicates.length||transitions.some(t=>!removeTransitions.includes(t.id)))return {...basic,canCommit:false};
  // The existing deletion planner checks removed identities, transitions and opaque references.
  const removal=await previewNodeDisplayDeletion(input,{viewId:sourceViewId,displayIds:[...ids]});
  const sourceOps=removal.operations[0] as {type:'view.edit';viewId:string;operations:ViewOp[]};
  const sourceStyles=inspectAuthoredStyles(source),targetStyles=inspectAuthoredStyles(target);
  if(sourceStyles.status==='occupied'||targetStyles.status==='occupied')throw Error('显示样式包含无法识别的数据，无法安全移动。');
  const styles:AuthoredStylesConfig=targetStyles.status==='authored'?clone(targetStyles.config):{format:'mailuo-authored-styles',version:1};
  const beforeStyles=sourceStyles.status==='authored'?sourceStyles.config:undefined;
  // Opaque target metadata can itself contain a dangling identity. Never attach it to a moved display by accident.
  const allocated=new Set<string>();
  const reservations=createIdentityReservations(decoded.raw);
  const unique=(desired:string,kind:AllocatedIdentityKind,forceNew=false,displayId?:string)=>{let result=desired;
    const key=(value:string)=>JSON.stringify([kind,displayId??null,value]);
    const occupied=(value:string)=>allocated.has(key(value))||reservations.has(kind,value,{viewId:targetViewId,displayId});
    if(forceNew||occupied(result)){const tried=new Set<string>();do{result=allocate();if(typeof result!=='string'||!result.trim()||tried.has(result))throw Error('无法分配显示身份。');tried.add(result);}while(occupied(result));}
    allocated.add(key(result));return result;};
  const nodeIds:Record<string,string>=Object.create(null),displayIds:Record<string,string>=Object.create(null),transitionIds:Record<string,string>=Object.create(null);
  const movedNodes:AuthoredViewNodeDisplay[]=targets.map(t=>{const node=nodes.find(n=>n.id===t.id)!;nodeIds[t.id]=unique(t.id,'node-display');return {...clone(node),id:nodeIds[t.id]!,layerId:t.targetLayerId,position:{x:t.x,y:t.y},fixed:true};});
  const movedBranchIds=new Map<string,string>();
  const movedDisplays=src.relationDisplays.flatMap(display=>{const branches=display.branches.filter(b=>ids.has(b.nodeDisplayId));if(!branches.length)return [];
    const movedId=unique(display.id,'relation-display',branches.length!==display.branches.length);displayIds[display.id]=movedId;
    const layers=new Set(branches.map(b=>targets.find(t=>t.id===b.nodeDisplayId)!.targetLayerId));if(layers.size!==1)throw Error('同一关系的迁入分支必须指定同一目标图层。');
    return [{...clone(display),id:movedId,layerId:[...layers][0]!,branches:branches.map(b=>{const id=unique(b.id,'branch',false,movedId);movedBranchIds.set(JSON.stringify([display.id,b.id]),id);return {...clone(b),id,nodeDisplayId:nodeIds[b.nodeDisplayId]!};})}];});
  const movedNodeStyles=(beforeStyles?.node?.displays??[]).filter(s=>ids.has(s.nodeDisplayId)).map(s=>({...clone(s),nodeDisplayId:nodeIds[s.nodeDisplayId]!}));
  const movedEdgeStyles=(beforeStyles?.edge?.displays??[]).flatMap(s=>{const effect=relations.find(r=>r.displayId===s.displayId);if(!effect)return [];return [{...clone(s),displayId:displayIds[s.displayId]!,...(s.branches?{branches:s.branches.filter(b=>effect.branchIds.includes(b.branchId)).map(b=>({...clone(b),branchId:movedBranchIds.get(JSON.stringify([s.displayId,b.branchId]))!}))}:{})}];});
  if(!supportsExistingLayerStyleCopy({format:'mailuo-authored-styles',version:1,node:{displays:movedNodeStyles},edge:{displays:movedEdgeStyles}}))throw Error('受影响的显示样式含未知扩展，无法安全移动。');
  const transferred=touched.filter(t=>!invalid.includes(t)).map(t=>{const id=unique(t.id,'transition');transitionIds[t.id]=id;return {...clone(t),id,upperNodeDisplayId:nodeIds[t.upperNodeDisplayId]!,lowerNodeDisplayId:nodeIds[t.lowerNodeDisplayId]!};});
  const targetConfig={...dst,nodeDisplays:preserveTopicSides(dst.nodeDisplays,[...dst.nodeDisplays,...retainTopicParents(movedNodes,new Map(Object.entries(nodeIds)))],dst.layers),relationDisplays:[...dst.relationDisplays,...movedDisplays],...(transferred.length?{transitions:[...dst.transitions??[],...transferred]}:{})};
  const targetOps:ViewOp[]=[{type:'view.setting',key:AUTHORED_DISPLAY_KEY,value:targetConfig}];
  if(movedNodeStyles.length||movedEdgeStyles.length){
    const next={...styles,...(movedNodeStyles.length?{node:{...styles.node,displays:[...styles.node?.displays??[],...movedNodeStyles]}}:{}),
      ...(movedEdgeStyles.length?{edge:{...styles.edge,displays:[...styles.edge?.displays??[],...movedEdgeStyles]}}:{})};
    targetOps.push({type:'view.setting',key:AUTHORED_STYLES_KEY,value:next});
  }
  const check=new ViewEditor(target);check.transact(targetOps,decoded.editor.snapshot,{authoredLayerDepth:'v3'});
  return {...basic,nodeIds,displayIds,transitionIds,canCommit:true,operations:[sourceOps,{type:'view.edit',viewId:targetViewId,operations:targetOps}]};
}
