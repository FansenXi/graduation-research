import type {AuthoredLabelStage,AuthoredNodeStyle,RecordEntity,TypeDefinition,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {applyAuthoredNodeRuleEdit,applyAuthoredStyleEdit,inspectAuthoredDisplay,inspectAuthoredStyles,type AuthoredStyleEdit} from '../../../packages/view-engine/src/index.js';

export interface SchemaStyleImpact {viewId:string;viewName:string;fieldId:string;kind:'rule'|'label';location:string;scope:'type'|'shared'|'display';}

/** Inspect declared node-style references only. Edge rules address relation fields. */
export function schemaStyleImpact(views:readonly ViewDefinition[],records:ReadonlyMap<string,RecordEntity>,typeId:string,removed:readonly string[]):{impacts:SchemaStyleImpact[];uninspectable:string[]}{
  const impacts:SchemaStyleImpact[]=[],uninspectable:string[]=[],fields=new Set(removed);
  if(!fields.size)return {impacts,uninspectable};
  for(const view of views){
    const viewName=typeof view.label==='string'&&view.label.trim()?view.label:view.id;
    try{
      const styles=inspectAuthoredStyles(view),display=inspectAuthoredDisplay(view);
      if(styles.status==='occupied'){uninspectable.push(viewName);continue;}
      if(styles.status!=='authored'||!styles.config.node)continue;
      if(display.status==='occupied'){uninspectable.push(viewName);continue;}
      const nodes=display.status==='authored'?display.config.nodeDisplays.filter(node=>records.get(node.entityId)?.typeId===typeId):[];
      const addLabels=(style:AuthoredNodeStyle|undefined,location:string,scope:SchemaStyleImpact['scope'])=>{
        for(const stage of ['overview','detail','selected'] as AuthoredLabelStage[]){
          for(const field of style?.labels?.[stage]?.fields??[])if(fields.has(field.fieldId))
            impacts.push({viewId:view.id,viewName,fieldId:field.fieldId,kind:'label',location:`${location} · ${stage==='overview'?'概览':stage==='detail'?'详情':'选中'}标签`,scope});
        }
      };
      const node=styles.config.node;
      if(nodes.length)addLabels(node.defaults,'视图默认','shared');
      for(const layer of node.layers??[])if(nodes.some(item=>item.layerId===layer.layerId))addLabels(layer.style,`图层 ${layer.layerId}`,'shared');
      for(const rule of node.rules??[]){
        if(rule.match.typeId&&rule.match.typeId!==typeId)continue;
        const scope=rule.match.typeId?'type':'shared';
        if(rule.match.field&&fields.has(rule.match.field.fieldId))impacts.push({viewId:view.id,viewName,fieldId:rule.match.field.fieldId,kind:'rule',location:`规则 ${rule.id}`,scope});
        if(!rule.match.layerId||nodes.some(item=>item.layerId===rule.match.layerId))addLabels(rule.style,`规则 ${rule.id}`,scope);
      }
      for(const item of node.displays??[])if(nodes.some(node=>node.id===item.nodeDisplayId))addLabels(item.style,`节点显示 ${item.nodeDisplayId}`,'display');
    }catch{uninspectable.push(viewName);}
  }
  return {impacts,uninspectable};
}

/** Plan only references whose ownership is known; existing view-edit validators protect opaque data. */
export function planSchemaStyleCleanup(views:readonly ViewDefinition[],records:ReadonlyMap<string,RecordEntity>,types:readonly TypeDefinition[],typeId:string,removed:readonly string[]){
  const drop=new Set(removed),shared=new Set(types.filter(type=>type.id!==typeId).flatMap(type=>type.fields.map(field=>field.id)));
  const operations:{type:'view.edit';viewId:string;operations:{type:'view.setting';key:string;value:unknown}[]}[]=[];
  for(const original of views){
    const styles=inspectAuthoredStyles(original),display=inspectAuthoredDisplay(original);
    if(styles.status==='occupied'||display.status==='occupied')throw Error(`视图「${original.label??original.id}」含无法识别的样式或显示，不能安全清理。`);
    if(styles.status!=='authored'||!styles.config.node)continue;
    const nodes=display.status==='authored'?display.config.nodeDisplays:[];
    let current=structuredClone(original),changed=false;
    const set=(config:unknown)=>{current={...current,authoredStyles:config};changed=true;};
    const cleanLabels=(style:AuthoredNodeStyle|undefined,target:AuthoredStyleEdit['target'],exclusive:boolean)=>{
      for(const stage of ['overview','detail','selected'] as AuthoredLabelStage[]){
        const spec=style?.labels?.[stage];if(!spec)continue;
        const fields=spec.fields.filter(field=>!drop.has(field.fieldId)||!exclusive&&shared.has(field.fieldId));
        if(fields.length===spec.fields.length)continue;
        set(applyAuthoredStyleEdit(current,{kind:'node',target,property:`labels.${stage}`,value:{...spec,fields}}));
      }
    };
    const node=styles.config.node;
    cleanLabels(node.defaults,{scope:'view'},false);
    for(const layer of node.layers??[])cleanLabels(layer.style,{scope:'layer',layerId:layer.layerId},false);
    for(const rule of node.rules??[]){
      if(rule.match.typeId&&rule.match.typeId!==typeId)continue;
      const exclusive=rule.match.typeId===typeId;
      const field=rule.match.field?.fieldId;
      if(field&&drop.has(field)&&(exclusive||!shared.has(field))){set(applyAuthoredNodeRuleEdit(current,{action:'remove',ruleId:rule.id}));continue;}
      cleanLabels(rule.style,{scope:'rule',ruleId:rule.id},exclusive);
    }
    for(const item of node.displays??[]){
      const target=nodes.find(node=>node.id===item.nodeDisplayId);
      if(!target){
        const references=Object.values(item.style.labels??{}).some(spec=>spec?.fields.some(field=>drop.has(field.fieldId)));
        if(references)throw Error(`视图「${original.label??original.id}」中的节点显示 ${item.nodeDisplayId} 不存在，不能安全判断其标签。`);
        continue;
      }
      if(records.get(target.entityId)?.typeId===typeId)cleanLabels(item.style,{scope:'node-display',nodeDisplayId:item.nodeDisplayId},true);
    }
    if(changed)operations.push({type:'view.edit',viewId:original.id,operations:[{type:'view.setting',key:'authoredStyles',value:current.authoredStyles}]});
  }
  return operations;
}
