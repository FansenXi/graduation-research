import type {RelationEntity,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,inspectAuthoredDisplay,inspectAuthoredStyles} from '../../view-engine/src/index.js';
import type {WorkspaceOperation} from './index.js';

export interface ParticipantImpact {
  key:string;viewId:string;viewName:string;layerId:string;layerName:string;displayId:string;branchId:string;
  role:string;participantId:string;kind:'choice'|'remove';targets:{nodeDisplayId:string;participantId:string;position?:{x:number;y:number}}[];
}
export interface ParticipantEditPlan {impacts:ParticipantImpact[];operations:WorkspaceOperation[];ready:boolean;}
const own=(value:object,keys:string[])=>Object.keys(value).every(key=>keys.includes(key));
const name=(value:unknown,fallback:string)=>typeof value==='string'&&value.trim()?value:fallback;
const keyFor=(viewId:string,displayId:string,branchId:string)=>JSON.stringify([viewId,displayId,branchId]);
function safeStyle(value:object){
  const style=value as Record<string,unknown>;
  return own(style,['line','widthPx','color','lightness','opacity','name','roleLabels','direction'])&&
    (!style.direction||typeof style.direction!=='object'||own(style.direction as object,['fromRole','toRole']))&&
    (!style.widthPx||typeof style.widthPx!=='object'||own(style.widthPx as object,['fieldId','domain','rangePx','fallback']));
}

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
  const impacts:ParticipantImpact[]=[],operations:WorkspaceOperation[]=[{type:'relation.upsert',expectedRevision:previous.revision??0,value:structuredClone(draft)}];
  let ready=true;
  if(![...removed.values()].some(ids=>ids.length))return {impacts,operations,ready};
  for(const view of raw.views){
    const inspected=inspectAuthoredDisplay(view);
    if(inspected.status==='occupied')throw Error('有视图的显示内容无法核验，请先处理该视图。');
    if(inspected.status!=='authored')continue;
    const config=structuredClone(inspected.config),deleted=new Map<string,Set<string>>();let changed=false;
    const displays=config.relationDisplays.flatMap(display=>{
      if(display.relationId!==draft.id)return [display];
      let touched=false;
      const branches=display.branches.flatMap(branch=>{
        if(!(removed.get(branch.role)??[]).includes(branch.participantId))return [branch];
        touched=true;
        if(!own(branch,['id','role','participantId','nodeDisplayId']))throw Error('关系分支包含未知扩展，无法安全修改。');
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
            role:branch.role,participantId:branch.participantId,kind,targets});
          if(kind==='choice'){
            if(!Object.hasOwn(choices,key)){ready=false;return [branch];}
            const choice=choices[key];
            if(choice!=='__hide__'){target=targets.find(item=>item.nodeDisplayId===choice);if(!target)throw Error('所选节点显示不属于该图层或新参与者。');}
          }
        }
        changed=true;
        if(target)return [{...branch,participantId:target.participantId,nodeDisplayId:target.nodeDisplayId}];
        const set=deleted.get(display.id)??new Set<string>();set.add(branch.id);deleted.set(display.id,set);return [];
      });
      if(branches.length||!touched)return [{...display,branches}];
      if(!own(display,['id','relationId','layerId','branches']))throw Error('关系显示包含未知扩展，无法安全移除。');
      return [];
    });
    if(!changed)continue;
    const edits:{type:'view.setting';key:string;value:unknown}[]=[{type:'view.setting',key:AUTHORED_DISPLAY_KEY,value:{...config,relationDisplays:displays}}];
    if(deleted.size){
      const styles=inspectAuthoredStyles(view);
      if(styles.status==='occupied')throw Error('线条样式包含无法识别的数据，无法安全移除分支。');
      if(styles.status==='authored'&&styles.config.edge?.displays){
        const next=structuredClone(styles.config),remaining=new Set(displays.map(display=>display.id));
        next.edge!.displays=next.edge!.displays!.flatMap(style=>{
          const removedIds=deleted.get(style.displayId);if(!removedIds)return [style];
          const removeDisplay=!remaining.has(style.displayId);
          if(removeDisplay&&(!own(style,['displayId','style','branches'])||style.style&&!safeStyle(style.style))||
            style.branches?.some(branch=>(removeDisplay||removedIds.has(branch.branchId))&&(!own(branch,['branchId','style'])||!safeStyle(branch.style))))
            throw Error('要移除的线条样式包含未知扩展，无法安全删除。');
          if(removeDisplay)return [];
          return [{...style,...(style.branches?{branches:style.branches.filter(branch=>!removedIds.has(branch.branchId))}:{})}];
        });
        edits.push({type:'view.setting',key:AUTHORED_STYLES_KEY,value:next});
      }
    }
    operations.push({type:'view.edit',viewId:view.id,operations:edits});
  }
  return {impacts,operations,ready};
}

/** Reject invalid branches introduced by relation updates while tolerating pre-existing invalid branches. */
export function assertNoNewInvalidRelationBranches(before:unknown,after:unknown,relationIds:ReadonlySet<string>):void{
  type Raw={relations:RelationEntity[];views:ViewDefinition[]};
  const collect=(input:unknown)=>{
    const raw=input as Raw,relations=new Map((raw.relations??[]).map(item=>[item.id,item]));const bad=new Set<string>();
    for(const view of raw.views??[]){
      const inspected=inspectAuthoredDisplay(view);if(inspected.status!=='authored')continue;
      for(const display of inspected.config.relationDisplays){
        if(!relationIds.has(display.relationId))continue;
        const relation=relations.get(display.relationId);
        for(const branch of display.branches)if(relation&&!(relation.roles[branch.role]??[]).includes(branch.participantId))
          bad.add(JSON.stringify([view.id,display.id,branch.id,display.relationId,branch.role,branch.participantId]));
      }
    }
    return bad;
  };
  const old=collect(before);for(const item of collect(after))if(!old.has(item))throw Error('关系修改会使已有显示分支失效，请在同一事务中处理。');
}
