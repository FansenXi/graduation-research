import type {EditOperation} from '../../command-engine/src/index.js';
import type {AuthoredLayer,AuthoredRelationDisplay,AuthoredStylesConfig,AuthoredViewNodeDisplay,GraphSnapshot,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,inspectAuthoredDisplay,inspectAuthoredStyles} from '../../view-engine/src/index.js';

export type CopyIdKind='node-display'|'relation'|'relation-display'|'branch'|'transition'|'node-style-rule'|'edge-style-rule';
export type CopyIdFactory=(kind:CopyIdKind,originalId:string)=>string;
export interface SelectedLayerCopyInput {
  selectedNodeDisplayIds:string[];
  targets:{sourceLayerId:string;newLayer:AuthoredLayer}[];
  /** Complete citation index, including an empty array for a workspace with no citations. */
  citations:readonly {id:string;target:{kind:'record'|'relation';id:string}}[];
}
export type SelectedLayerCopyConflict={kind:'citation-copy-not-supported';relationId:string;citationIds:string[]}|{kind:'style-copy-not-supported'};
export interface SelectedLayerCopyPreview {
  nodes:{sourceDisplayId:string;newDisplayId:string;recordId:string;targetLayerId:string}[];
  relations:{sourceDisplayId:string;sourceRelationId:string;newRelationId:string;newDisplayId:string}[];
  excludedRelationDisplayIds:string[];conflicts:SelectedLayerCopyConflict[];canCommit:boolean;
  operations:(EditOperation|{type:'view.edit';viewId:string;operations:{type:'view.setting';key:string;value:unknown}[]})[];
}

/** Preview copying selected layer content to newly created layers in the same workspace. */
export function planSelectedLayerCopy(view:ViewDefinition,graph:Pick<GraphSnapshot,'records'|'relations'>,
  input:SelectedLayerCopyInput,createId:CopyIdFactory):SelectedLayerCopyPreview {
  const inspected=inspectAuthoredDisplay(view);
  if(inspected.status!=='authored')throw Error('a supported layer configuration is required');
  const config=inspected.config;
  if(!Array.isArray(input.selectedNodeDisplayIds)||!input.selectedNodeDisplayIds.length||
    new Set(input.selectedNodeDisplayIds).size!==input.selectedNodeDisplayIds.length)throw Error('select distinct node displays');
  if(!Array.isArray(input.targets)||!Array.isArray(input.citations))throw Error('copy requires targets and a complete citation index');
  for(const citation of input.citations)if(!citation||typeof citation.id!=='string'||!citation.id.trim()||!citation.target||
    !['record','relation'].includes(citation.target.kind)||typeof citation.target.id!=='string'||!citation.target.id.trim())
    throw Error('invalid citation index');
  const selected=input.selectedNodeDisplayIds.map(id=>config.nodeDisplays.find(node=>node.id===id));
  if(selected.some(node=>!node))throw Error('selected node display is missing');
  const targets=new Map<string,AuthoredLayer>(),layerIds=new Set(config.layers.map(layer=>layer.id));
  for(const target of input.targets){
    const layer=target.newLayer;
    if(!config.layers.some(item=>item.id===target.sourceLayerId)||targets.has(target.sourceLayerId))throw Error('unknown or duplicate source layer');
    if(!layer||typeof layer.id!=='string'||!layer.id.trim()||typeof layer.name!=='string'||!layer.name.trim()||
      typeof layer.visible!=='boolean'||layerIds.has(layer.id))throw Error('invalid or duplicate target layer');
    layerIds.add(layer.id);targets.set(target.sourceLayerId,structuredClone(layer));
  }
  if(new Set(selected.map(node=>node!.layerId)).size!==targets.size||selected.some(node=>!targets.has(node!.layerId)))
    throw Error('each selected source layer requires exactly one target');
  const styleInspection=inspectAuthoredStyles(view);
  const styles=styleInspection.status==='authored'?styleInspection.config:undefined;
  const used:Record<CopyIdKind,Set<string>>={
    'node-display':new Set(config.nodeDisplays.map(item=>item.id)),relation:new Set(graph.relations.keys()),
    'relation-display':new Set(config.relationDisplays.map(item=>item.id)),
    branch:new Set(config.relationDisplays.flatMap(item=>item.branches.map(branch=>branch.id))),
    transition:new Set((config.transitions??[]).map(item=>item.id)),
    'node-style-rule':new Set(styles?.node?.rules?.map(item=>item.id)),
    'edge-style-rule':new Set(styles?.edge?.rules?.map(item=>item.id)),
  };
  const nextId=(kind:CopyIdKind,original:string)=>{
    const value=createId(kind,original);
    if(typeof value!=='string'||!value.trim()||used[kind].has(value))throw Error(`invalid or duplicate ${kind} ID`);
    used[kind].add(value);return value;
  };
  const newNodes:AuthoredViewNodeDisplay[]=[],nodes:SelectedLayerCopyPreview['nodes']=[],nodeMap=new Map<string,string>();
  for(const item of selected){
    const node=item!,target=targets.get(node.layerId)!;
    if(!graph.records.has(node.entityId))throw Error(`record ${node.entityId} is missing`);
    const id=nextId('node-display',node.id);nodeMap.set(node.id,id);
    newNodes.push({...structuredClone(node),id,layerId:target.id});
    nodes.push({sourceDisplayId:node.id,newDisplayId:id,recordId:node.entityId,targetLayerId:target.id});
  }
  const relations:SelectedLayerCopyPreview['relations']=[],excludedRelationDisplayIds:string[]=[];
  const relationDisplays:AuthoredRelationDisplay[]=[],graphOperations:EditOperation[]=[],conflicts:SelectedLayerCopyConflict[]=[];
  const displayMap=new Map<string,string>(),branchMap=new Map<string,string>();
  if(styleInspection.status==='occupied')conflicts.push({kind:'style-copy-not-supported'});
  for(const display of config.relationDisplays){
    const target=targets.get(display.layerId);
    if(!target||!display.branches.some(branch=>nodeMap.has(branch.nodeDisplayId)))continue;
    const relation=graph.relations.get(display.relationId);
    if(!relation)throw Error(`relation ${display.relationId} is missing`);
    for(const branch of display.branches){
      const node=config.nodeDisplays.find(item=>item.id===branch.nodeDisplayId);
      if(!node||node.entityId!==branch.participantId)throw Error(`relation branch ${branch.id} has a mismatched participant`);
    }
    const expected=Object.entries(relation.roles).flatMap(([role,ids])=>ids.map(id=>JSON.stringify([role,id]))).sort();
    const actual=display.branches.map(branch=>JSON.stringify([branch.role,branch.participantId])).sort();
    const complete=expected.length===actual.length&&expected.every((item,index)=>item===actual[index]);
    if(!complete||display.branches.some(branch=>!nodeMap.has(branch.nodeDisplayId))){excludedRelationDisplayIds.push(display.id);continue;}
    const newRelationId=nextId('relation',relation.id),newDisplayId=nextId('relation-display',display.id);
    displayMap.set(display.id,newDisplayId);
    const {revision:_,...relationCopy}=structuredClone(relation);
    graphOperations.push({type:'relation.upsert',value:{...relationCopy,id:newRelationId}});
    relationDisplays.push({...structuredClone(display),id:newDisplayId,relationId:newRelationId,layerId:target.id,
      branches:display.branches.map(branch=>{
        const id=nextId('branch',branch.id);branchMap.set(JSON.stringify([display.id,branch.id]),id);
        return {...structuredClone(branch),id,nodeDisplayId:nodeMap.get(branch.nodeDisplayId)!};
      })});
    relations.push({sourceDisplayId:display.id,sourceRelationId:relation.id,newRelationId,newDisplayId});
    const citationIds=input.citations.filter(citation=>citation.target.kind==='relation'&&citation.target.id===relation.id).map(citation=>citation.id);
    if(citationIds.length)conflicts.push({kind:'citation-copy-not-supported',relationId:relation.id,citationIds});
  }
  const transitions=(config.transitions??[]).flatMap(route=>{
    const upper=nodeMap.get(route.upperNodeDisplayId),lower=nodeMap.get(route.lowerNodeDisplayId);
    return upper&&lower?[{...structuredClone(route),id:nextId('transition',route.id),upperNodeDisplayId:upper,lowerNodeDisplayId:lower}]:[];
  });
  const next={...config,layers:[...config.layers,...targets.values()],nodeDisplays:[...config.nodeDisplays,...newNodes],
    relationDisplays:[...config.relationDisplays,...relationDisplays],
    ...(config.transitions!==undefined||transitions.length?{transitions:[...config.transitions??[],...transitions]}:{})};
  let nextStyles:AuthoredStylesConfig|undefined;
  if(styles){
    const node=styles.node,edge=styles.edge;
    const nodeLayers=node?.layers?.flatMap(layer=>{
      const target=targets.get(layer.layerId);return target?[{...structuredClone(layer),layerId:target.id}]:[];
    });
    const edgeLayers=edge?.layers?.flatMap(layer=>{
      const target=targets.get(layer.layerId);return target?[{...structuredClone(layer),layerId:target.id}]:[];
    });
    const nodeRules=node?.rules?.flatMap(rule=>{
      const target=rule.match.layerId?targets.get(rule.match.layerId):undefined;
      return target?[rule,{...structuredClone(rule),id:nextId('node-style-rule',rule.id),match:{...structuredClone(rule.match),layerId:target.id}}]:[rule];
    });
    const edgeRules=edge?.rules?.flatMap(rule=>{
      const target=rule.match.layerId?targets.get(rule.match.layerId):undefined;
      return target?[rule,{...structuredClone(rule),id:nextId('edge-style-rule',rule.id),match:{...structuredClone(rule.match),layerId:target.id}}]:[rule];
    });
    const nodeDisplays=node?.displays?.flatMap(display=>{
      const id=nodeMap.get(display.nodeDisplayId);return id?[{...structuredClone(display),nodeDisplayId:id}]:[];
    });
    const edgeDisplays=edge?.displays?.flatMap(display=>{
      const id=displayMap.get(display.displayId);
      if(!id)return [];
      const missing=display.branches?.some(branch=>!branchMap.has(JSON.stringify([display.displayId,branch.branchId])));
      if(missing){conflicts.push({kind:'style-copy-not-supported'});return [];}
      return [{...structuredClone(display),displayId:id,...(display.branches?{branches:display.branches.map(branch=>({
        ...structuredClone(branch),branchId:branchMap.get(JSON.stringify([display.displayId,branch.branchId]))!,
      }))}:{})}];
    });
    nextStyles={...styles,
      ...(node?{node:{...node,...(node.layers?{layers:[...node.layers,...nodeLayers??[]]}:{}),
        ...(node.rules?{rules:nodeRules}:{}),...(node.displays?{displays:[...node.displays,...nodeDisplays??[]]}:{})}}:{}),
      ...(edge?{edge:{...edge,...(edge.layers?{layers:[...edge.layers,...edgeLayers??[]]}:{}),
        ...(edge.rules?{rules:edgeRules}:{}),...(edge.displays?{displays:[...edge.displays,...edgeDisplays??[]]}:{})}}:{})};
  }
  const viewOperations=[{type:'view.setting' as const,key:AUTHORED_DISPLAY_KEY,value:next},
    ...(nextStyles?[{type:'view.setting' as const,key:AUTHORED_STYLES_KEY,value:nextStyles}]:[])];
  const operations=conflicts.length?[]:[...graphOperations,{type:'view.edit' as const,viewId:view.id,operations:viewOperations}];
  return {nodes,relations,excludedRelationDisplayIds,conflicts,canCommit:!conflicts.length,operations};
}
