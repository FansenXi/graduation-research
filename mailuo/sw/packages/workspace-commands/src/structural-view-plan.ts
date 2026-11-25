import type {AuthoredStylesConfig,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_STYLES_KEY,inspectAuthoredDisplay,inspectAuthoredStyles} from '../../view-engine/src/index.js';
import {supportsExistingLayerStyleCopy} from './copy-style-safety.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';
import {sameValue} from './value-equality.js';

type Json=Record<string,any>;
const only=(value:object,keys:string[])=>Object.keys(value).every(key=>keys.includes(key));
const lost=<T>(before:readonly T[],after:readonly T[],key:(v:T)=>string)=>{
  const retained=new Set(after.map(key));return before.filter(item=>!retained.has(key(item)));
};

/** A workspace-level plan for identities removed by a view edit. The caller publishes
 * the returned candidate and history together; the view engine remains workspace agnostic. */
export function planStructuralViewChange(before:Json,candidate:Json,viewId:string){
  const original=(before.views as ViewDefinition[]).find(v=>v.id===viewId),target=(candidate.views as ViewDefinition[]).find(v=>v.id===viewId);
  if(!original||!target)throw Error('view no longer exists');
  const old=inspectAuthoredDisplay(original),next=inspectAuthoredDisplay(target);
  if(old.status==='authored'&&next.status!=='authored')return {candidate,removed:[viewId],blockers:['作者图层数据不能替换为无法识别的结构']};
  if(old.status!=='authored'||next.status!=='authored')return {candidate,removed:[],blockers:[]};
  const layers=lost(old.config.layers,next.config.layers,x=>x.id),nodes=lost(old.config.nodeDisplays,next.config.nodeDisplays,x=>x.id),
    displays=lost(old.config.relationDisplays,next.config.relationDisplays,x=>x.id),transitions=lost(old.config.transitions??[],next.config.transitions??[],x=>x.id);
  const nextDisplays=new Map(next.config.relationDisplays.map(x=>[x.id,x]));
  const branches=old.config.relationDisplays.flatMap(display=>lost(display.branches,nextDisplays.get(display.id)?.branches??[],x=>x.id).map(branch=>({displayId:display.id,branch})));
  if(!layers.length&&!nodes.length&&!displays.length&&!transitions.length&&!branches.length)return {candidate,removed:[],blockers:[]};
  const blockers:string[]=[];
  for(const layer of layers){const depth=(layer as unknown as Json).mailuoLayerDepth;if(!only(layer,['id','name','visible','mailuoLayerDepth'])||depth!==undefined&&(!depth||typeof depth!=='object'||Array.isArray(depth)||!only(depth,['format','version','depth'])))blockers.push(`图层 ${layer.id} 包含无法识别的数据`);}
  for(const node of nodes)if(!only(node,['id','entityId','layerId','position','fixed'])||node.position&&!only(node.position,['x','y']))blockers.push(`节点显示 ${node.id} 包含无法识别的数据`);
  for(const route of transitions)if(!only(route,['id','upperNodeDisplayId','lowerNodeDisplayId']))blockers.push(`层间对应 ${route.id} 包含无法识别的数据`);
  for(const display of displays)if(!only(display,['id','relationId','layerId','branches']))blockers.push(`关系显示 ${display.id} 包含无法识别的数据`);
  for(const {branch} of branches)if(!only(branch,['id','role','participantId','nodeDisplayId']))blockers.push(`关系分支 ${branch.id} 包含无法识别的数据`);
  const layerIds=new Set(layers.map(x=>x.id)),nodeIds=new Set(nodes.map(x=>x.id)),displayIds=new Set(displays.map(x=>x.id)),
    branchIds=new Set(branches.map(x=>x.branch.id)),routeIds=new Set(transitions.map(x=>x.id)),branchByDisplay=new Map<string,Set<string>>();
  for(const {displayId,branch} of branches){const ids=branchByDisplay.get(displayId)??new Set<string>();ids.add(branch.id);branchByDisplay.set(displayId,ids);}
  const originalStyles=inspectAuthoredStyles(original),targetStyles=inspectAuthoredStyles(target),rules=new Set<string>();
  if((layers.length||nodes.length||displays.length||branches.length)&&
    (originalStyles.status==='occupied'||targetStyles.status==='occupied'))blockers.push('样式包含无法识别的数据，无法安全移除目标');
  if(originalStyles.status==='authored'){
    const source=originalStyles.config;
    for(const rule of [...source.node?.rules??[],...source.edge?.rules??[]])if(rule.match.layerId&&layerIds.has(rule.match.layerId))rules.add(rule.id);
    const selected:AuthoredStylesConfig={format:'mailuo-authored-styles',version:1,
      ...(source.node?{node:{layers:source.node.layers?.filter(x=>layerIds.has(x.layerId)),rules:source.node.rules?.filter(x=>!!x.match.layerId&&layerIds.has(x.match.layerId)),displays:source.node.displays?.filter(x=>nodeIds.has(x.nodeDisplayId))}}:{}),
      ...(source.edge?{edge:{layers:source.edge.layers?.filter(x=>layerIds.has(x.layerId)),rules:source.edge.rules?.filter(x=>!!x.match.layerId&&layerIds.has(x.match.layerId)),displays:source.edge.displays?.filter(x=>displayIds.has(x.displayId)||branchByDisplay.has(x.displayId)).map(x=>displayIds.has(x.displayId)?x:{displayId:x.displayId,branches:x.branches?.filter(b=>branchByDisplay.get(x.displayId)?.has(b.branchId))})}}:{})};
    if(!supportsExistingLayerStyleCopy(JSON.parse(JSON.stringify(selected))))blockers.push('受影响的样式包含未知扩展，无法安全移除');
  }
  if(targetStyles.status==='authored'){
    const styles=structuredClone(targetStyles.config);
    if(styles.node){styles.node.layers=styles.node.layers?.filter(x=>!layerIds.has(x.layerId));styles.node.rules=styles.node.rules?.filter(x=>!x.match.layerId||!layerIds.has(x.match.layerId));styles.node.displays=styles.node.displays?.filter(x=>!nodeIds.has(x.nodeDisplayId));}
    if(styles.edge){styles.edge.layers=styles.edge.layers?.filter(x=>!layerIds.has(x.layerId));styles.edge.rules=styles.edge.rules?.filter(x=>!x.match.layerId||!layerIds.has(x.match.layerId));styles.edge.displays=styles.edge.displays?.filter(x=>!displayIds.has(x.displayId)).map(x=>({...x,...(x.branches?{branches:x.branches.filter(b=>!branchByDisplay.get(x.displayId)?.has(b.branchId))}:{})}));}
    if(!sameValue(styles,targetStyles.config))(target as Json)[AUTHORED_STYLES_KEY]=JSON.parse(JSON.stringify(styles));
  }
  const nonBranch=new Set([...layerIds,...nodeIds,...displayIds,...routeIds,...rules]),all=new Set([...nonBranch,...branchIds]);
  const refs=opaqueDeletionReferences(before,candidate,new Set(),new Map([[viewId,all]]),branchIds,nonBranch,'')
    .filter(path=>!/^workspace\.views\.\d+\.authoredStyles\.(node|edge)\.rules\.\d+\.id$/.test(path));
  if(refs.length)blockers.push(...refs.map(path=>`其他扩展数据仍引用已移除目标：${path}`));
  return {candidate,removed:[...all],blockers};
}
