import {decodeWorkspaceV3} from '../../package-io/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,ViewEditor,inspectAuthoredDisplay,inspectAuthoredStyles} from '../../view-engine/src/index.js';
import {supportsExistingLayerStyleCopy} from './copy-style-safety.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';
import {requireJsonValue} from './versioned-batch.js';
import {sameValue} from './value-equality.js';

export interface NodeDisplayDeletionIntent {viewId:string;displayIds:readonly string[];}
export interface NodeDisplayDeletionPreview {
  intent:NodeDisplayDeletionIntent;baseline:Record<string,unknown>;operations:unknown[];
  nodes:{id:string;entityId:string;layerId:string}[];
  displays:{id:string;relationId:string;layerId:string}[];
  branches:{displayId:string;branchId:string;relationId:string;layerId:string}[];
  transitions:{id:string;upperNodeDisplayId:string;lowerNodeDisplayId:string}[];
  nodeStyles:number;edgeStyles:number;branchStyles:number;
}
const only=(value:object,keys:readonly string[])=>Object.keys(value).every(key=>keys.includes(key));

/** Plan removal of exactly the selected displays; shared records, relations and evidence are untouched. */
export async function previewNodeDisplayDeletion(input:unknown,intent:NodeDisplayDeletionIntent):Promise<NodeDisplayDeletionPreview>{
  requireJsonValue(input,'workspace');requireJsonValue(intent,'display deletion intent');
  if(!intent||!only(intent,['viewId','displayIds'])||typeof intent.viewId!=='string'||!intent.viewId.trim()||
    !Array.isArray(intent.displayIds)||!intent.displayIds.length||intent.displayIds.some(id=>typeof id!=='string'||!id.trim())||new Set(intent.displayIds).size!==intent.displayIds.length)
    throw Error('请选择不同的节点显示。');
  const captured=structuredClone(input),request=structuredClone(intent),decoded=await decodeWorkspaceV3(JSON.stringify(captured)),raw=decoded.raw;
  const view=decoded.views.find(item=>item.id===request.viewId);if(!view)throw Error('原视图已不存在。');
  const inspected=inspectAuthoredDisplay(view);if(inspected.status!=='authored')throw Error('当前视图没有可编辑的节点显示。');
  const before=inspected.config,ids=new Set(request.displayIds),nodes=before.nodeDisplays.filter(node=>ids.has(node.id));
  if(nodes.length!==ids.size)throw Error('选中的节点显示已变化，请重新选择。');
  for(const node of nodes)if(!only(node,['id','entityId','layerId','position','fixed'])||node.position&&!only(node.position,['x','y']))throw Error('选中的节点显示含未知扩展，无法安全移除。');
  const transitions=(before.transitions??[]).filter(route=>ids.has(route.upperNodeDisplayId)||ids.has(route.lowerNodeDisplayId));
  for(const route of transitions)if(!only(route,['id','upperNodeDisplayId','lowerNodeDisplayId']))throw Error('层间对应含未知扩展，无法安全移除。');
  const removedDisplays:NodeDisplayDeletionPreview['displays']=[],removedBranches:NodeDisplayDeletionPreview['branches']=[];
  const branchIds=new Set<string>(),displayIds=new Set<string>(),branchByDisplay=new Map<string,Set<string>>();
  const relationDisplays=before.relationDisplays.flatMap(display=>{
    const removed=display.branches.filter(branch=>ids.has(branch.nodeDisplayId));if(!removed.length)return [display];
    if(!only(display,['id','relationId','layerId','branches'])||removed.some(branch=>!only(branch,['id','role','participantId','nodeDisplayId'])))throw Error('关联关系显示或分支含未知扩展，无法安全移除。');
    for(const branch of removed){removedBranches.push({displayId:display.id,branchId:branch.id,relationId:display.relationId,layerId:display.layerId});branchIds.add(branch.id);const set=branchByDisplay.get(display.id)??new Set<string>();set.add(branch.id);branchByDisplay.set(display.id,set);}
    const branches=display.branches.filter(branch=>!ids.has(branch.nodeDisplayId));
    if(!branches.length){removedDisplays.push({id:display.id,relationId:display.relationId,layerId:display.layerId});displayIds.add(display.id);return [];}
    return [{...display,branches}];
  });
  const next={...before,nodeDisplays:before.nodeDisplays.filter(node=>!ids.has(node.id)),relationDisplays,
    ...(before.transitions?{transitions:before.transitions.filter(route=>!ids.has(route.upperNodeDisplayId)&&!ids.has(route.lowerNodeDisplayId))}:{})};
  const viewOperations:{type:'view.setting';key:string;value:unknown}[]=[];
  const styles=inspectAuthoredStyles(view);let nodeStyles=0,edgeStyles=0,branchStyles=0;
  if(styles.status==='occupied')throw Error('显示样式包含无法识别的数据，无法安全移除。');
  if(styles.status==='authored'){
    const nodeEntries=styles.config.node?.displays?.filter(item=>ids.has(item.nodeDisplayId))??[];
    const edgeEntries=styles.config.edge?.displays?.filter(item=>displayIds.has(item.displayId)||branchByDisplay.has(item.displayId))??[];
    const selected={format:'mailuo-authored-styles' as const,version:1 as const,node:{displays:nodeEntries},edge:{displays:edgeEntries}};
    if(!supportsExistingLayerStyleCopy(selected))throw Error('受影响的显示样式含未知扩展，无法安全移除。');
    const changed=structuredClone(styles.config);nodeStyles=nodeEntries.length;
    edgeStyles=edgeEntries.filter(item=>displayIds.has(item.displayId)).length;
    branchStyles=edgeEntries.reduce((sum,item)=>sum+(item.branches?.filter(branch=>displayIds.has(item.displayId)||branchByDisplay.get(item.displayId)?.has(branch.branchId)).length??0),0);
    if(changed.node?.displays)changed.node={...changed.node,displays:changed.node.displays.filter(item=>!ids.has(item.nodeDisplayId))};
    if(changed.edge?.displays)changed.edge={...changed.edge,displays:changed.edge.displays.filter(item=>!displayIds.has(item.displayId)).map(item=>({...item,...(item.branches?{branches:item.branches.filter(branch=>!branchByDisplay.get(item.displayId)?.has(branch.branchId))}:{})}))};
    if(!sameValue(changed,styles.config))viewOperations.push({type:'view.setting',key:AUTHORED_STYLES_KEY,value:changed});
  }
  viewOperations.push({type:'view.setting',key:AUTHORED_DISPLAY_KEY,value:next});
  const editor=new ViewEditor(view);editor.transact(viewOperations,decoded.editor.snapshot);
  const candidate=structuredClone(raw);candidate.views=candidate.views.map(item=>item.id===view.id?editor.view:item);
  const nonBranch=new Set([...ids,...displayIds,...transitions.map(route=>route.id)]);
  const refs=opaqueDeletionReferences(raw as unknown as Record<string,unknown>,candidate as unknown as Record<string,unknown>,new Set(),
    new Map([[view.id,new Set([...nonBranch,...branchIds])]]),branchIds,nonBranch,'');
  if(refs.length)throw Error('其他扩展数据仍引用要移除的显示或分支，无法安全处理。');
  await decodeWorkspaceV3(JSON.stringify(candidate));
  if(!sameValue(input,captured)||!sameValue(intent,request))throw Error('工作区或选择已变化，请重新预览。');
  return {intent:request,baseline:raw as unknown as Record<string,unknown>,operations:[{type:'view.edit',viewId:view.id,operations:viewOperations}],
    nodes:nodes.map(({id,entityId,layerId})=>({id,entityId,layerId})),displays:removedDisplays,branches:removedBranches,
    transitions:transitions.map(({id,upperNodeDisplayId,lowerNodeDisplayId})=>({id,upperNodeDisplayId,lowerNodeDisplayId})),nodeStyles,edgeStyles,branchStyles};
}
