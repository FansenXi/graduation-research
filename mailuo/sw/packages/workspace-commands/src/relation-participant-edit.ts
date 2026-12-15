import type {RelationEntity,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,checkAuthoredDisplay} from '../../view-engine/src/index.js';
import type {WorkspaceOperation} from './index.js';
import {planStructuralViewChange,StructuralDependencyError} from './structural-view-plan.js';
import {structuralDisplay} from './structural-binding-analysis.js';
import {sameValue} from './value-equality.js';

export interface ParticipantImpact {
  key:string;viewId:string;viewName:string;layerId:string;layerName:string;displayId:string;branchId:string;
  role:string;participantId:string;kind:'choice'|'remove';targets:{nodeDisplayId:string;participantId:string;position?:{x:number;y:number}}[];
}
export interface ParticipantEditPlan {impacts:ParticipantImpact[];operations:WorkspaceOperation[];ready:boolean;}
const name=(value:unknown,fallback:string)=>typeof value==='string'&&value.trim()?value:fallback;
const keyFor=(viewId:string,displayId:string,branchId:string)=>JSON.stringify([viewId,displayId,branchId]);

/** Plan against one complete workspace without changing the input. */
export function planRelationParticipantEdit(input:unknown,draft:RelationEntity,choices:Record<string,string>={}):ParticipantEditPlan{
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('工作区不可用');
  const raw=input as {formatVersion?:string;relations?:RelationEntity[];views?:ViewDefinition[]};
  if(raw.formatVersion!=='0.5.3'||!Array.isArray(raw.relations)||!Array.isArray(raw.views))throw Error('需要完整的 V3 工作区');
  const previous=raw.relations.find(relation=>relation.id===draft.id);
  if(!previous)throw Error('关系已被移除');
  const removed=new Map<string,string[]>(),added=new Map<string,string[]>();
  for(const role of new Set([...Object.keys(previous.roles),...Object.keys(draft.roles)])){
    removed.set(role,(previous.roles[role]??[]).filter(id=>!(draft.roles[role]??[]).includes(id)));
    added.set(role,(draft.roles[role]??[]).filter(id=>!(previous.roles[role]??[]).includes(id)));
  }
  const replacement=structuredClone(draft);
  const impacts:ParticipantImpact[]=[],operations:WorkspaceOperation[]=[{type:'relation.upsert',expectedRevision:previous.revision??0,value:replacement}];
  let ready=true;
  if(![...removed.values()].some(ids=>ids.length))return {impacts,operations,ready};
  for(const view of raw.views){
    if(!Object.hasOwn(view,AUTHORED_DISPLAY_KEY))continue;
    const config=structuralDisplay(view);
    if(!config)throw Error('有视图的显示内容无法核验，请先处理该视图。');
    if(!config.relationDisplays.some(display=>display.relationId===draft.id))continue;
    let changed=false;
    const displays=config.relationDisplays.flatMap(display=>{
      if(display.relationId!==draft.id)return [display];
      let touched=false;
      const branches=display.branches.flatMap(branch=>{
        if(!(removed.get(branch.role)??[]).includes(branch.participantId))return [branch];
        touched=true;
        const node=config.nodeDisplays.find(item=>item.id===branch.nodeDisplayId);
        if(!node)throw Error('关系分支的原节点显示不可用。');
        const candidates=added.get(branch.role)??[];
        const targets=config.nodeDisplays.filter(item=>item.layerId===node.layerId&&candidates.includes(item.entityId))
          .map(item=>({nodeDisplayId:item.id,participantId:item.entityId,...(item.position?{position:item.position}:{})}));
        const key=keyFor(view.id,display.id,branch.id);
        const automatic=(removed.get(branch.role)?.length===1&&candidates.length===1&&targets.length===1)?targets[0]:undefined;
        let target=automatic;
        if(!automatic){
          const kind=candidates.length?'choice':'remove';
          impacts.push({key,viewId:view.id,viewName:name(view.label,view.id),layerId:node.layerId,
            layerName:name(config.layers.find(layer=>layer.id===node.layerId)?.name,node.layerId),displayId:display.id,branchId:branch.id,
            role:branch.role,participantId:branch.participantId,kind,targets:structuredClone(targets)});
          if(kind==='choice'){
            if(!Object.hasOwn(choices,key)){ready=false;return [branch];}
            const choice=choices[key];
            if(choice!=='__hide__'){target=targets.find(item=>item.nodeDisplayId===choice);if(!target)throw Error('所选节点显示不属于该图层或新参与者。');}
          }
        }
        changed=true;
        if(target)return [{...branch,participantId:target.participantId,nodeDisplayId:target.nodeDisplayId}];
        return [];
      });
      if(branches.length||!touched)return [{...display,branches}];
      return [];
    });
    if(!changed)continue;
    // Only the public plan needs its own mutable copy of a replacement.
    const edits:{type:'view.setting';key:string;value:unknown}[]=[{type:'view.setting',key:AUTHORED_DISPLAY_KEY,
      value:structuredClone({...config,relationDisplays:displays})}];
    operations.push({type:'view.edit',viewId:view.id,operations:edits});
  }
  if(ready&&operations.length>1){
    // Structural planning reads the whole candidate for opaque references.
    // Only the top-level styles slot of an edited view can be replaced.
    const candidate={...raw,relations:raw.relations.map(item=>item.id===draft.id?replacement:item),views:raw.views.slice()};
    for(const op of operations)if(op.type==='view.edit'){
      const index=candidate.views.findIndex(item=>item.id===op.viewId);
      const view={...candidate.views[index]};
      candidate.views[index]=view;
      for(const edit of op.operations)if(edit.type==='view.setting')(view as Record<string,unknown>)[edit.key]=structuredClone(edit.value);
    }
    for(const op of operations)if(op.type==='view.edit'){
      const plan=planStructuralViewChange(raw as Record<string,unknown>,candidate as Record<string,unknown>,op.viewId);
      if(plan.blockers.length)throw new StructuralDependencyError(plan);
      const view=candidate.views.find(item=>item.id===op.viewId)!,oldView=raw.views.find(item=>item.id===op.viewId)!;
      if(!sameValue(view[AUTHORED_STYLES_KEY],oldView[AUTHORED_STYLES_KEY]))
        op.operations.push({type:'view.setting',key:AUTHORED_STYLES_KEY,value:structuredClone(view[AUTHORED_STYLES_KEY])});
    }
  }
  return {impacts,operations,ready};
}

/** Reject invalid branches introduced by relation updates while tolerating pre-existing invalid branches. */
export function assertNoNewInvalidRelationBranches(before:unknown,after:unknown,relationIds:ReadonlySet<string>):void{
  type Raw={relations:RelationEntity[];views:ViewDefinition[]};
  const collect=(input:unknown)=>{
    const raw=input as Raw,relations=new Map((raw.relations??[]).map(item=>[item.id,item]));const bad=new Set<string>();
    for(const view of raw.views??[]){
      const config=view[AUTHORED_DISPLAY_KEY];
      if(!Object.hasOwn(view,AUTHORED_DISPLAY_KEY)||!checkAuthoredDisplay(config))continue;
      for(const display of config.relationDisplays){
        if(!relationIds.has(display.relationId))continue;
        const relation=relations.get(display.relationId);
        for(const branch of display.branches){
          const roles=branch.semanticId===undefined?relation?.roles:relation?.mailuoSemantics?.items.find(item=>item.id===branch.semanticId)?.roles;
          if(relation&&!(roles?.[branch.role]??[]).includes(branch.participantId))
            bad.add(JSON.stringify([view.id,display.id,branch.id,display.relationId,branch.role,branch.participantId]));
        }
      }
    }
    return bad;
  };
  const old=collect(before);for(const item of collect(after))if(!old.has(item))throw Error('关系修改会使已有显示分支失效，请在同一事务中处理。');
}
