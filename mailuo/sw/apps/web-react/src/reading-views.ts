import type {AuthoredViewNodeDisplay,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/authored-display.js';
import {describeLayerNames} from './AuthoringLayerListState';
import {hasReadingStack} from './preview-reading';

export type ReadingLocation={
  viewId:string;viewLabel:string;layerLabel:string;node:AuthoredViewNodeDisplay;
  participants:number;relationCount:number;
};
type ReadingView={
  id:string;label:string;firstLayerId:string;stack:boolean;locations:ReadingLocation[];
};

// A change of view is a lookup of the same record, never a new reading edge.
// Prefer the occurrence that shows the most of a single relationship. Counting
// distinct participants avoids favouring duplicate branches or repeated roles.
export function readingViews(views:readonly ViewDefinition[],graph:Pick<GraphSnapshot,'records'|'relations'>,recordId?:string):ReadingView[]{
  return views.flatMap((view,i)=>{
    const display=inspectAuthoredDisplay(view);
    if(display.status!=='authored')return [];
    const config=display.config;
    const layers=new Map(config.layers.map((layer,index)=>[layer.id,index]));
    const nodes=new Map(config.nodeDisplays.filter(n=>layers.has(n.layerId)&&graph.records.has(n.entityId)).map(n=>[n.id,n]));
    const populated=new Set([...nodes.values()].map(n=>n.layerId));
    const first=config.layers.find(layer=>populated.has(layer.id))??config.layers[0];
    if(!first)return [];
    const label=(typeof view.label==='string'&&view.label.trim())||`视图 ${i+1}`;
    const names=describeLayerNames(config.layers);
    const locations:ReadingLocation[]=[];
    if(recordId){
      const matches=[...nodes.values()].filter(node=>node.entityId===recordId);
      const counts=new Map<string,number>();
      for(const node of matches)counts.set(node.layerId,(counts.get(node.layerId)??0)+1);
      const index=new Map<string,number>();
      const byDisplay=new Map<string,{location:ReadingLocation;relations:Set<string>}>();
      for(const node of matches){
        const ordinal=(index.get(node.layerId)??0)+1;
        index.set(node.layerId,ordinal);
        const layerLabel=names[layers.get(node.layerId)!]+(counts.get(node.layerId)!>1?` · 第 ${ordinal} 处`:'');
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
