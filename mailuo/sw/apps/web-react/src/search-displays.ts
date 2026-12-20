import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,ViewDefinition,GraphSnapshot,DomainSchema,RecordEntity} from '../../../packages/core-model/src/index.js';
import {readAuthoredDisplay} from '../../../packages/view-engine/src/authored-display.js';
import {describeLayerNames} from './AuthoringLayerListState';
import {resolveAuthoredNodePaint,type NodeReferenceNames,authoredNodeHeading,authoredNodeLabel,type AuthoredCanvasNodeStyle} from './authored-node-styles';
import {readingViewLabel} from './reading-views';
import {nodeDisplayRenderId} from './preview-reading';
import type {SearchDisplayTitle} from './search-fields';

interface SearchLocation extends SearchDisplayTitle {
  node:AuthoredViewNodeDisplay;
  ordinal?:number;
  heading?:string;
}

/** Index the whole authored view, including locations outside the current
 * reading projection. Selection and viewport changes do not rename records. */
export function indexSearchDisplays(config:AuthoredDisplayConfig,viewId:string,reading:boolean,
  styles:ReadonlyMap<string,AuthoredCanvasNodeStyle>|undefined,recordName:(id:string)=>string){
  const layers=new Map(config.layers.map(layer=>[layer.id,layer]));
  const byId=new Map<string,AuthoredViewNodeDisplay>();
  const byRecord=new Map<string,SearchLocation[]>();
  for(const node of config.nodeDisplays){
    byId.set(node.id,node);
    const renderId=nodeDisplayRenderId(viewId,node.id);
    const style=styles?.get(renderId);
    let heading:string|undefined,titles:string[]|undefined;
    if(style){
      const name=recordName(node.entityId);
      const selected=authoredNodeHeading(style,name,reading);
      if(selected!==name)heading=selected;
      // A zoom label may be different from the heading shown after clicking.
      const labels=new Set([selected,authoredNodeLabel(style,'overview',name),authoredNodeLabel(style,'detail',name)]);
      labels.delete(name);labels.delete('');
      if(labels.size)titles=[...labels];
    }
    // Display IDs are local to a view. A search hit must identify both.
    const location={node,id:renderId,heading,titles};
    const group=byRecord.get(node.entityId);
    if(group)group.push(location);else byRecord.set(node.entityId,[location]);
  }
  for(const group of byRecord.values()){
    if(group.length===1)continue;
    const counts=new Map<string,number>();
    for(const {node} of group)counts.set(node.layerId,(counts.get(node.layerId)??0)+1);
    const seen=new Map<string,number>();
    for(const item of group){
      const layer=item.node.layerId;
      if(counts.get(layer)!<2)continue;
      item.ordinal=(seen.get(layer)??0)+1;
      seen.set(layer,item.ordinal);
    }
  }
  return {byId,byRecord,layers};
}

export interface ReadingSearchTarget extends SearchDisplayTitle {
  viewId:string;viewLabel:string;layerLabel:string;displayId:string;recordId:string;heading?:string;
}

/** Build only in reading mode while a nonempty search is active. Never
 * materialise a workspace or compute a relationship ranking per result. */
export function otherReadingTargets(views:readonly ViewDefinition[],activeId:string,graph:GraphSnapshot,
  schema:DomainSchema,references:NodeReferenceNames){
  const targets=new Map<string,ReadingSearchTarget[]>();
  for(const [i,view] of views.entries()){
    if(view.id===activeId)continue;
    const config=readAuthoredDisplay(view);
    if(!config?.nodeDisplays.length)continue;
    const names=describeLayerNames(config.layers);
    const layers=new Map(config.layers.map((layer,index)=>[layer.id,names[index]]));
    const viewLabel=readingViewLabel(view,i);
    let paint:ReturnType<typeof resolveAuthoredNodePaint>;
    // A broken optional style must not prevent finding a record by name.
    try{paint=resolveAuthoredNodePaint(view,graph,schema,references);}catch{paint=undefined;}
    const index=indexSearchDisplays(config,view.id,true,paint?.styles,references.recordName);
    for(const [recordId,items] of index.byRecord){
      if(!graph.records.has(recordId))continue;
      for(const {id,node,ordinal,heading,titles} of items){
        const name=layers.get(node.layerId);
        if(!name)continue;
        const list=targets.get(recordId)??[];
        list.push({id,recordId,viewId:view.id,viewLabel,displayId:node.id,heading,titles,
          layerLabel:ordinal?name+' · 第 '+ordinal+' 处':name});
        targets.set(recordId,list);
      }
    }
  }
  return targets;
}

type SearchIndex=ReturnType<typeof indexSearchDisplays>;
export function allSearchTitles(local:SearchIndex|undefined,others:ReadonlyMap<string,ReadingSearchTarget[]>|undefined){
  if(!others?.size)return local?.byRecord;
  const combined=new Map<string,readonly SearchDisplayTitle[]>(local?.byRecord);
  for(const [record,entries] of others){
    const aliases=entries.filter(item=>item.titles?.length);
    if(aliases.length)combined.set(record,[...combined.get(record)??[],...aliases]);
  }
  return combined;
}

/** Prefer current-view locations unless only another view carries the title
 * that matched. One record appears once even when used in many views. */
export function groupSearchResults(records:readonly RecordEntity[],local:SearchIndex|undefined,
  others:ReadonlyMap<string,ReadingSearchTarget[]>|undefined,hits:ReadonlyMap<string,ReadonlyMap<string,string>>){
  const displayMatches:RecordEntity[]=[],undisplayedMatches:RecordEntity[]=[];
  const otherMatches=new Map<string,ReadingSearchTarget[]>();
  for(const record of records){
    const here=local?.byRecord.get(record.id),there=others?.get(record.id);
    const labels=hits.get(record.id);
    if(there&&(!here||labels&&!here.some(item=>labels.has(item.id)))){
      const choices=labels?there.filter(item=>labels.has(item.id)):there;
      if(choices.length){otherMatches.set(record.id,choices);continue;}
    }
    if(local&&!here)undisplayedMatches.push(record);
    else displayMatches.push(record);
  }
  return {displayMatches,otherMatches,undisplayedMatches};
}
