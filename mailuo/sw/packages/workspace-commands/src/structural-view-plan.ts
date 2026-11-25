import type {ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_STYLES_KEY,inspectAuthoredDisplay,inspectAuthoredStyles} from '../../view-engine/src/index.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';
import {sameValue} from './value-equality.js';
import {analyzeRetainedBindings} from './structural-binding-analysis.js';

type Json=Record<string,any>;
export type StructuralDependencyImpact='binding'|'removal'|'mixed'|'unknown';
/** Preserve machine-readable context and detailed diagnostics without making a UI parse messages. */
export class StructuralDependencyError extends Error{
  readonly code='workspace-structural-dependency';
  readonly impact:StructuralDependencyImpact;
  readonly diagnostics:readonly string[];
  constructor(plan:{removed:readonly string[];bindings:readonly unknown[];blockers:readonly string[]},prefix=''){
    super(prefix+plan.blockers.join('；'));
    this.name='StructuralDependencyError';
    this.impact=plan.bindings.length?(plan.removed.length?'mixed':'binding'):(plan.removed.length?'removal':'unknown');
    this.diagnostics=[...plan.blockers];
  }
}
const lost=<T>(before:readonly T[],after:readonly T[],key:(v:T)=>string)=>{
  const retained=new Set(after.map(key));return before.filter(item=>!retained.has(key(item)));
};

/** An empty workspace has one implicit view until its first view edit. */
export function workspaceStartingViews(views:readonly ViewDefinition[]):readonly ViewDefinition[]{
  return views.length?views:[{id:'default',positions:{}}];
}

/** A workspace-level plan for identities removed by a view edit. The caller publishes
 * the returned candidate and history together; the view engine remains workspace agnostic. */
export function planStructuralViewChange(before:Json,candidate:Json,viewId:string){
  const beforeViews=before.views as ViewDefinition[],candidateViews=candidate.views as ViewDefinition[];
  const original=workspaceStartingViews(beforeViews).find(v=>v.id===viewId);
  const target=(beforeViews.length?candidateViews:workspaceStartingViews(candidateViews)).find(v=>v.id===viewId);
  if(!original||!target)throw Error('view no longer exists');
  const old=inspectAuthoredDisplay(original),next=inspectAuthoredDisplay(target);
  if(old.status==='authored'&&next.status!=='authored')return {candidate,removed:[viewId],bindings:[],blockers:['作者图层数据不能替换为无法识别的结构']};
  if(old.status!=='authored'||next.status!=='authored')return {candidate,removed:[],bindings:[],blockers:[]};
  const layers=lost(old.config.layers,next.config.layers,x=>x.id),nodes=lost(old.config.nodeDisplays,next.config.nodeDisplays,x=>x.id),
    displays=lost(old.config.relationDisplays,next.config.relationDisplays,x=>x.id),transitions=lost(old.config.transitions??[],next.config.transitions??[],x=>x.id);
  const nextDisplays=new Map(next.config.relationDisplays.map(x=>[x.id,x]));
  const branches=old.config.relationDisplays.flatMap(display=>lost(display.branches,nextDisplays.get(display.id)?.branches??[],x=>x.id).map(branch=>({displayId:display.id,branch})));
  const binding=analyzeRetainedBindings(before,candidate,viewId);
  if(!layers.length&&!nodes.length&&!displays.length&&!transitions.length&&!branches.length)return {candidate,removed:[],bindings:binding.changes,blockers:binding.blockers};
  const blockers:string[]=[...binding.blockers];
  const layerIds=new Set(layers.map(x=>x.id)),nodeIds=new Set(nodes.map(x=>x.id)),displayIds=new Set(displays.map(x=>x.id)),
    branchIds=new Set(branches.map(x=>x.branch.id)),routeIds=new Set(transitions.map(x=>x.id)),branchByDisplay=new Map<string,Set<string>>();
  for(const {displayId,branch} of branches){const ids=branchByDisplay.get(displayId)??new Set<string>();ids.add(branch.id);branchByDisplay.set(displayId,ids);}
  const originalStyles=inspectAuthoredStyles(original),targetStyles=inspectAuthoredStyles(target),rules=new Set<string>();
  if((layers.length||nodes.length||displays.length||branches.length)&&
    (originalStyles.status==='occupied'||targetStyles.status==='occupied'))blockers.push('样式包含无法识别的数据，无法安全移除目标');
  if(originalStyles.status==='authored'){
    const source=originalStyles.config;
    for(const rule of [...source.node?.rules??[],...source.edge?.rules??[]])if(rule.match.layerId&&layerIds.has(rule.match.layerId))rules.add(rule.id);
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
  return {candidate,removed:[...all],bindings:binding.changes,blockers};
}
