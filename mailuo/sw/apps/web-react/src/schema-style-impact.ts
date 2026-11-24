import type {AuthoredLabelStage,AuthoredNodeStyle,RecordEntity,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {inspectAuthoredDisplay,inspectAuthoredStyles} from '../../../packages/view-engine/src/index.js';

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
