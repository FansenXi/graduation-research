import type {AuthoredDisplayConfig,AuthoredRelationBranch,AuthoredRelationDisplay,AuthoredViewNodeDisplay,GraphProjection,ViewDefinition} from '../../core-model/src/index.js';
import {inspectAuthoredDisplay,type AuthoredDisplayGraph} from './authored-display.js';
import {assignNewManualLayerPositions} from './authored-layer-layout.js';
import {setAuthoredLayerSpace} from './authored-layer-space.js';

export type AuthoredLayerIdKind='layer'|'node'|'relation-display'|'branch';
export type AuthoredLayerIdFactory=(kind:AuthoredLayerIdKind)=>string;

/** Build a draft from the visible projection. The caller decides whether to save it. */
export function createInitialAuthoredLayer(view:ViewDefinition,graph:AuthoredDisplayGraph,projection:GraphProjection,
  createId:AuthoredLayerIdFactory,options:{v3?:boolean}={}):AuthoredDisplayConfig {
  if(inspectAuthoredDisplay(view).status!=='absent')throw Error('authoredDisplay is already present or occupied');
  const used=new Map<AuthoredLayerIdKind,Set<string>>();
  const nextId=(kind:AuthoredLayerIdKind)=>{
    const id=createId(kind);
    if(typeof id!=='string'||!id.trim())throw Error(`invalid ${kind} ID`);
    const ids=used.get(kind)??new Set<string>();
    if(ids.has(id))throw Error(`duplicate ${kind} ID ${id}`);
    ids.add(id);used.set(kind,ids);return id;
  };
  const layerId=nextId('layer'),displaysByRenderId=new Map<string,AuthoredViewNodeDisplay>();
  const nodeDisplays:AuthoredViewNodeDisplay[]=[];
  for(const node of projection.nodes){
    if(node.kind!=='record'||!node.entityId)continue;
    if(!graph.records.has(node.entityId))throw Error(`projected node ${node.entityId} is missing`);
    if(displaysByRenderId.has(node.renderId))throw Error(`duplicate projected node ${node.renderId}`);
    const position=view.positions[node.entityId];
    const display:AuthoredViewNodeDisplay={id:nextId('node'),entityId:node.entityId,layerId,
      ...(position?{position:{x:position.x,y:position.y},fixed:true}:{})};
    nodeDisplays.push(display);displaysByRenderId.set(node.renderId,display);
  }

  const visibleEnds=new Map<string,Set<string>>();
  for(const edge of projection.edges){
    if(!graph.relations.has(edge.relationId))throw Error(`projected relation ${edge.relationId} is missing`);
    const ends=visibleEnds.get(edge.relationId)??new Set<string>();
    for(const renderId of [edge.source,edge.target]){
      const display=displaysByRenderId.get(renderId);
      if(display)ends.add(display.id);
    }
    visibleEnds.set(edge.relationId,ends);
  }
  const relationDisplays:AuthoredRelationDisplay[]=[];
  for(const [relationId,ends] of visibleEnds){
    const relation=graph.relations.get(relationId)!;
    const branches:AuthoredRelationBranch[]=[];
    for(const [role,participants] of Object.entries(relation.roles))for(const participantId of participants){
      for(const display of nodeDisplays)if(display.entityId===participantId&&ends.has(display.id))
        branches.push({id:nextId('branch'),role,participantId,nodeDisplayId:display.id});
    }
    if(branches.length)relationDisplays.push({id:nextId('relation-display'),relationId,layerId,branches});
  }
  const mode=nodeDisplays.some(display=>!!display.position)?'manual':'auto';
  const draft:AuthoredDisplayConfig={format:'mailuo-authored-display',version:1,
    layers:[{id:layerId,name:'图层0',visible:true,mailuoLayoutMode:mode}],nodeDisplays,relationDisplays};
  const config=mode==='manual'?assignNewManualLayerPositions({...draft,nodeDisplays:[]},draft):draft;
  return options.v3?setAuthoredLayerSpace(config,{type:'layer.space.set',id:layerId,scale:1,originX:0,originY:0}):config;
}
