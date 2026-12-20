import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {collapsedTopicDisplays} from '../../../packages/view-engine/src/topic-hierarchy.js';
import {inspectAuthoredDisplay,readAuthoredDisplay} from '../../../packages/view-engine/src/authored-display.js';
import {describeLayerNames} from './AuthoringLayerListState';
import {hasReadingStack} from './preview-reading';

export type ReadingLocation={
  viewId:string;viewLabel:string;layerLabel:string;node:AuthoredViewNodeDisplay;
  participants:number;relationCount:number;
};
type ReadingView={
  id:string;label:string;firstLayerId:string;stack:boolean;locations:ReadingLocation[];
};

export function readingViewLabel(view:ViewDefinition,index:number){
  return (typeof view.label==='string'&&view.label.trim())||'视图 '+(index+1);
}

// Number occurrences in authored order, before ranking destinations. The same
// location must have the same name in a shortcut and in the return menu.
export function recordLayerLabels(config:AuthoredDisplayConfig,recordId?:string){
  const names=describeLayerNames(config.layers);
  const layers=new Map(config.layers.map((layer,i)=>[layer.id,{name:names[i],order:new Map<string,number>()}]));
  if(recordId)for(const node of config.nodeDisplays){
    if(node.entityId!==recordId)continue;
    const order=layers.get(node.layerId)?.order;
    if(order)order.set(node.id,order.size+1);
  }
  return (layerId:string,displayId?:string)=>{
    const layer=layers.get(layerId);
    if(!layer)return '';
    const ordinal=displayId&&layer.order.get(displayId);
    return ordinal&&layer.order.size>1?layer.name+' · 第 '+ordinal+' 处':layer.name;
  };
}

/** A shared record can also be placed on hidden layers and under collapsed topics.
 * List those exact occurrences in authored order, without ranking by relationships. */
export function recordPlaces(views:readonly ViewDefinition[],recordId:string){
  return views.flatMap((view,i)=>{
    const config=readAuthoredDisplay(view);
    if(!config)return [];
    const nodes=config.nodeDisplays.filter(node=>node.entityId===recordId);
    if(!nodes.length)return [];
    const layerLabel=recordLayerLabels(config,recordId),viewLabel=readingViewLabel(view,i);
    const visible=new Map(config.layers.map(layer=>[layer.id,layer.visible]));
    const folded=config.nodeDisplays.some(node=>node.mailuoCollapsed)?collapsedTopicDisplays(config.nodeDisplays):undefined;
    return nodes.map(node=>({
      viewId:view.id,displayId:node.id,viewLabel,layerLabel:layerLabel(node.layerId,node.id),
      hidden:!visible.get(node.layerId),folded:!!folded?.has(node.id),
    }));
  });
}

export function readingLayerLabel(view:ViewDefinition,layerId:string,displayId?:string):string{
  const display=inspectAuthoredDisplay(view);
  if(display.status!=='authored')return '';
  const node=display.config.nodeDisplays.find(n=>n.id===displayId&&n.layerId===layerId);
  return recordLayerLabels(display.config,node?.entityId)(layerId,displayId);
}

// A change of view is a lookup of the same record, never a new reading edge.
// Prefer the occurrence that shows the most of a single relationship. Counting
// distinct participants avoids favouring duplicate branches or repeated roles.
export function readingViews(views:readonly ViewDefinition[],graph:Pick<GraphSnapshot,'records'|'relations'>,recordId?:string):ReadingView[]{
  return views.flatMap((view,i)=>{
    const display=inspectAuthoredDisplay(view);
    if(display.status!=='authored')return [];
    const config=display.config;
    const layers=new Set(config.layers.map(layer=>layer.id));
    const nodes=new Map(config.nodeDisplays.filter(n=>layers.has(n.layerId)&&graph.records.has(n.entityId)).map(n=>[n.id,n]));
    const populated=new Set([...nodes.values()].map(n=>n.layerId));
    const first=config.layers.find(layer=>populated.has(layer.id))??config.layers[0];
    if(!first)return [];
    const label=readingViewLabel(view,i);
    const locations:ReadingLocation[]=[];
    if(recordId){
      const matches=[...nodes.values()].filter(node=>node.entityId===recordId);
      const layerLabelFor=recordLayerLabels(config,recordId);
      const byDisplay=new Map<string,{location:ReadingLocation;relations:Set<string>}>();
      for(const node of matches){
        const layerLabel=layerLabelFor(node.layerId,node.id);
        const location={viewId:view.id,viewLabel:label,layerLabel,node,participants:0,relationCount:0};
        byDisplay.set(node.id,{location,relations:new Set()});
        locations.push(location);
      }
      for(const rel of config.relationDisplays){
        if(!graph.relations.has(rel.relationId)||!rel.branches.some(b=>byDisplay.has(b.nodeDisplayId))||
          !rel.branches.every(b=>{
            const node=nodes.get(b.nodeDisplayId);
            return node?.layerId===rel.layerId&&node.entityId===b.participantId;
          }))continue;
        const participants=new Set(rel.branches.map(b=>b.participantId)).size;
        for(const branch of rel.branches){
          const entry=byDisplay.get(branch.nodeDisplayId);
          if(!entry)continue;
          entry.relations.add(rel.relationId);
          entry.location.relationCount=entry.relations.size;
          entry.location.participants=Math.max(entry.location.participants,participants);
        }
      }
      locations.sort(byCoverage);
    }
    return [{id:view.id,label,firstLayerId:first.id,stack:hasReadingStack(config),locations}];
  });
}

function byCoverage(a:ReadingLocation,b:ReadingLocation){
  return b.participants-a.participants||b.relationCount-a.relationCount;
}

export function otherLocations(views:readonly ReadingView[],currentId:string){
  return views.flatMap(view=>view.id===currentId?[]:view.locations).sort(byCoverage);
}

/** otherLocations ranks occurrences by coverage. Show the best occurrence
 * in each view, leaving only repeated appearances behind the disclosure. */
export function groupReadingLocations(locations:readonly ReadingLocation[]){
  const shown=new Set<string>(),primary:ReadingLocation[]=[],others:ReadingLocation[]=[];
  for(const item of locations){
    if(shown.has(item.viewId))others.push(item);
    else{shown.add(item.viewId);primary.push(item);}
  }
  return {primary,others};
}
