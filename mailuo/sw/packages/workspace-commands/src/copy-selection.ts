import {preserveTopicSides} from '../../view-engine/src/topic-sides.js';
import {retainTopicParents} from '../../view-engine/src/topic-integrity.js';
import {WorkspaceEditor,type EditOperation} from '../../command-engine/src/index.js';
import {primarySemanticId,relationEndpointUniquenessKey} from '../../core-model/src/relation-semantics.js';
import type {AuthoredLayer,AuthoredRelationDisplay,AuthoredStylesConfig,AuthoredViewNodeDisplay,GraphSnapshot,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,assignNewManualLayerPositions,inspectAuthoredDisplay,inspectAuthoredStyles,ViewEditor} from '../../view-engine/src/index.js';
import {sameValue} from './value-equality.js';
import type {CoordinatedLayerHistoryEntry} from './layer-authoring.js';
import {supportsExistingLayerStyleCopy} from './copy-style-safety.js';
import {analyzeSelectedDisplays} from './selection-facts.js';

export type CopyIdKind='node-display'|'relation'|'relation-display'|'branch'|'transition'|'node-style-rule'|'edge-style-rule';
export type CopyIdFactory=(kind:CopyIdKind,originalId:string,scope?:{displayId:string})=>string;
export interface SelectedLayerCopyOptions {allowIncompleteRelationCopy?:boolean;}
export interface SelectedLayerCopyInput {
  selectedNodeDisplayIds:string[];
  targets:({sourceLayerId:string;newLayer:AuthoredLayer;existingLayerId?:never}|{sourceLayerId:string;existingLayerId:string;newLayer?:never})[];
  /** Complete citation index, including an empty array for a workspace with no citations. */
  citations:readonly {id:string;target:{kind:'record'|'relation';id:string}}[];
  /** User-visible labels are required when an existing target can contain distinct namesakes. */
  recordLabels?:Readonly<Record<string,string>>;
  resolutions?:Readonly<Record<string,{kind:'keep-both'}|{kind:'reuse-display';displayId:string}>>;
  /** Explicit destination when a relation display's layer cannot be determined. */
  relationTargetLayers?:Readonly<Record<string,string>>;
}
export type SelectedLayerCopyConflict={kind:'citation-copy-not-supported';relationId:string;citationIds:string[]}|
  {kind:'incomplete-relation-copy-not-supported';relationId:string}|{kind:'style-copy-not-supported'}|
  {kind:'duplicate-target'|'name-collision';sourceDisplayId:string;existingDisplayIds:string[]}|
  {kind:'position-metadata-not-supported';sourceDisplayId:string}|{kind:'transition-same-target';transitionId:string}|
  {kind:'identity-merge-not-supported';sourceDisplayId:string;targetDisplayId:string}|
  {kind:'relation-already-displayed';relationId:string;layerId:string}|
  {kind:'relation-target-ambiguous';displayId:string;relationId:string;targetLayerIds:string[]};
export interface SelectedLayerCopyStyleEffects {
  existingTargetStyles:'unchanged';
  targets:{sourceLayerId:string;targetLayerId:string;inheritance:'copied-source-layer-and-rules'|'target-layer-and-rules'}[];
  nodes:{sourceDisplayId:string;targetDisplayId:string;explicitOverride:'copy-source'|'none'|'keep-target'}[];
  relations:{sourceDisplayId:string;targetDisplayId:string;explicitOverride:'copy-source'|'none';
    branchOverrides:{sourceBranchId:string;targetBranchId:string}[]}[];
}
export interface SelectedLayerCopyPreview {
  nodes:{sourceDisplayId:string;newDisplayId:string;recordId:string;targetLayerId:string;reused?:true;position?:{x:number;y:number}}[];
  relations:{sourceDisplayId:string;sourceRelationId:string;newRelationId:string;newDisplayId:string;shared?:true}[];
  excludedRelationDisplayIds:string[];conflicts:SelectedLayerCopyConflict[];canCommit:boolean;
  styleEffects:SelectedLayerCopyStyleEffects;
  operations:(EditOperation|{type:'view.edit';viewId:string;operations:{type:'view.setting';key:string;value:unknown}[]})[];
  baseline:{view:ViewDefinition;graph:ReturnType<typeof graphBaseline>;citations:SelectedLayerCopyInput['citations']};
}

function graphBaseline(graph:GraphSnapshot){return {revision:graph.revision,records:[...graph.records.values()],
  relations:[...graph.relations.values()],sources:[...graph.sources.values()]};}

// Layer visibility is view presentation state, not copy content: hiding or showing a
// layer after preview must not invalidate a copy whose selected identities are unchanged.
function copyBaselineView(view:ViewDefinition):ViewDefinition{
  const display=(view as unknown as {authoredDisplay?:Record<string,unknown>}).authoredDisplay;
  const layers=display?.layers;
  if(!display||!Array.isArray(layers))return view;
  return {...view,authoredDisplay:{...display,layers:layers.map(layer=>({...(layer as Record<string,unknown>),visible:true}))}};
}

/** Normalize presentation-only layer visibility so a stale check cannot reject a copy for it. */
export function copyBaselineWorkspace<T>(workspace:T):T{
  const copy=structuredClone(workspace) as unknown as {views?:unknown};
  if(!Array.isArray(copy.views))return copy as T;
  copy.views=copy.views.map(view=>view&&typeof view==='object'
    ? copyBaselineView(view as ViewDefinition):view);
  return copy as T;
}

/** Preview copying selected layer content within the same workspace. */
export function planSelectedLayerCopy(view:ViewDefinition,graph:GraphSnapshot,
  input:SelectedLayerCopyInput,createId:CopyIdFactory,options:SelectedLayerCopyOptions={}):SelectedLayerCopyPreview {
  const inspected=inspectAuthoredDisplay(view);
  if(inspected.status!=='authored')throw Error('a supported layer configuration is required');
  const config=inspected.config;
  if(!Array.isArray(input.selectedNodeDisplayIds)||!input.selectedNodeDisplayIds.length||
    new Set(input.selectedNodeDisplayIds).size!==input.selectedNodeDisplayIds.length)throw Error('select distinct node displays');
  if(!Array.isArray(input.targets)||!Array.isArray(input.citations))throw Error('copy requires targets and a complete citation index');
  if(input.relationTargetLayers!==undefined&&(!input.relationTargetLayers||typeof input.relationTargetLayers!=='object'||Array.isArray(input.relationTargetLayers)||
    Object.values(input.relationTargetLayers).some(value=>typeof value!=='string'||!value.trim())))throw Error('invalid relation target selection');
  if(input.resolutions!==undefined){
    if(!input.resolutions||typeof input.resolutions!=='object'||Array.isArray(input.resolutions))throw Error('invalid copy resolutions');
    for(const [id,resolution] of Object.entries(input.resolutions)){
      if(!input.selectedNodeDisplayIds.includes(id)||!resolution||typeof resolution!=='object'||
        resolution.kind==='keep-both'&&Object.keys(resolution).some(key=>key!=='kind')||
        resolution.kind==='reuse-display'&&(typeof resolution.displayId!=='string'||!resolution.displayId.trim()||Object.keys(resolution).some(key=>key!=='kind'&&key!=='displayId'))||
        !['keep-both','reuse-display'].includes(resolution.kind))throw Error('invalid copy resolution');
    }
  }
  for(const citation of input.citations)if(!citation||typeof citation.id!=='string'||!citation.id.trim()||!citation.target||
    !['record','relation'].includes(citation.target.kind)||typeof citation.target.id!=='string'||!citation.target.id.trim())
    throw Error('invalid citation index');
  const selection=analyzeSelectedDisplays(config,input.selectedNodeDisplayIds),selected=selection.nodes;
  const styleInspection=inspectAuthoredStyles(view);
  const styles=styleInspection.status==='authored'?styleInspection.config:undefined;
  const targets=new Map<string,{layer:AuthoredLayer;isNew:boolean}>(),layerIds=new Set(config.layers.map(layer=>layer.id));
  // Reserve unresolved style references as well as live targets: assigning a
  // stale reference to a new object would silently attach someone else's style.
  for(const node of config.nodeDisplays)layerIds.add(node.layerId);
  for(const display of config.relationDisplays)layerIds.add(display.layerId);
  for(const scope of [styles?.node,styles?.edge]){
    for(const layer of scope?.layers??[])layerIds.add(layer.layerId);
    for(const rule of scope?.rules??[])if(rule.match.layerId)layerIds.add(rule.match.layerId);
  }
  for(const target of input.targets){
    if(!config.layers.some(item=>item.id===target.sourceLayerId)||targets.has(target.sourceLayerId))throw Error('unknown or duplicate source layer');
    if(target.newLayer!==undefined&&target.existingLayerId!==undefined||target.newLayer===undefined&&target.existingLayerId===undefined)
      throw Error('choose exactly one target layer');
    if(target.newLayer){
      const layer=target.newLayer;
      if(typeof layer.id!=='string'||!layer.id.trim()||typeof layer.name!=='string'||!layer.name.trim()||
        typeof layer.visible!=='boolean'||layerIds.has(layer.id))throw Error('invalid or duplicate target layer');
      layerIds.add(layer.id);targets.set(target.sourceLayerId,{layer:structuredClone(layer),isNew:true});
    }else{
      const layer=config.layers.find(item=>item.id===target.existingLayerId);
      if(!layer)throw Error('unknown target layer');
      targets.set(target.sourceLayerId,{layer:structuredClone(layer),isNew:false});
    }
  }
  if(new Set(selected.map(node=>node!.layerId)).size!==targets.size||selected.some(node=>!targets.has(node!.layerId)))
    throw Error('each selected source layer requires exactly one target');
  const used:Record<CopyIdKind,Set<string>>={
    'node-display':new Set([...config.nodeDisplays.map(item=>item.id),
      ...config.relationDisplays.flatMap(item=>item.branches.map(branch=>branch.nodeDisplayId)),
      ...(config.transitions??[]).flatMap(item=>[item.upperNodeDisplayId,item.lowerNodeDisplayId]),
      ...styles?.node?.displays?.map(item=>item.nodeDisplayId)??[]]),
    relation:new Set([...graph.relations.keys(),...config.relationDisplays.map(item=>item.relationId)]),
    'relation-display':new Set([...config.relationDisplays.map(item=>item.id),...styles?.edge?.displays?.map(item=>item.displayId)??[]]),
    branch:new Set([...config.relationDisplays.flatMap(item=>item.branches.map(branch=>branch.id)),
      ...styles?.edge?.displays?.flatMap(item=>(item.branches??[]).map(branch=>branch.branchId))??[]]),
    transition:new Set((config.transitions??[]).map(item=>item.id)),
    'node-style-rule':new Set(styles?.node?.rules?.map(item=>item.id)),
    'edge-style-rule':new Set(styles?.edge?.rules?.map(item=>item.id)),
  };
  const branchScopes=new Map<string,Set<string>>();
  const styleBranchScopes=new Map<string,Set<string>>((styles?.edge?.displays??[]).map(entry=>[entry.displayId,
    new Set((entry.branches??[]).map(branch=>branch.branchId))]));
  const nextId=(kind:CopyIdKind,original:string,displayId?:string)=>{
    let scoped:Set<string>|undefined;
    if(kind==='branch'&&displayId){
      scoped=branchScopes.get(displayId);
      if(!scoped){scoped=new Set(styleBranchScopes.get(displayId));branchScopes.set(displayId,scoped);}
    }
    const value=createId(kind,original,displayId?{displayId}:undefined);
    // Branch identity is display-scoped. A style entry may name a branch before the
    // copied display exists, so seed the display's scope with those style-only IDs;
    // branch IDs in other displays are a different identity scope.
    const occupied=kind==='branch'?scoped:used[kind];
    if(typeof value!=='string'||!value.trim()||occupied?.has(value))
      throw Error(`invalid or duplicate ${kind} ID`);
    used[kind].add(value);scoped?.add(value);return value;
  };
  const newNodes:AuthoredViewNodeDisplay[]=[],nodes:SelectedLayerCopyPreview['nodes']=[],nodeMap=new Map<string,string>();
  const conflicts:SelectedLayerCopyConflict[]=[];
  const normalizedLabel=(id:string)=>{
    const label=input.recordLabels?.[id];
    if(typeof label!=='string'||!label.trim())throw Error(`record name index is missing ${id}`);
    return label.trim().normalize('NFC');
  };
  for(const item of selected){
    const node=item!,target=targets.get(node.layerId)!;
    if(!graph.records.has(node.entityId))throw Error(`record ${node.entityId} is missing`);
    let reusedId:string|undefined;
    if(!target.isNew){
      const name=normalizedLabel(node.entityId),existing=[...config.nodeDisplays,...newNodes].filter(other=>other.layerId===target.layer.id);
      const duplicates=existing.filter(other=>other.entityId===node.entityId).map(other=>other.id);
      const namesakes=existing.filter(other=>other.entityId!==node.entityId&&normalizedLabel(other.entityId)===name).map(other=>other.id);
      const resolution=input.resolutions?.[node.id];
      if(resolution?.kind==='reuse-display'){
        const candidate=existing.find(other=>other.id===resolution.displayId);
        if(!candidate||!duplicates.includes(candidate.id)&&!namesakes.includes(candidate.id))throw Error('chosen target display is not a duplicate or namesake');
        if(candidate.entityId!==node.entityId)conflicts.push({kind:'identity-merge-not-supported',sourceDisplayId:node.id,targetDisplayId:candidate.id});
        else reusedId=candidate.id;
      }else if(resolution!==undefined&&resolution.kind!=='keep-both')throw Error('unknown copy resolution');
      if(!resolution){
        if(duplicates.length)conflicts.push({kind:'duplicate-target',sourceDisplayId:node.id,existingDisplayIds:duplicates});
        if(namesakes.length)conflicts.push({kind:'name-collision',sourceDisplayId:node.id,existingDisplayIds:namesakes});
      }
      if(!reusedId&&node.position&&Object.keys(node.position).some(key=>key!=='x'&&key!=='y'))
        conflicts.push({kind:'position-metadata-not-supported',sourceDisplayId:node.id});
    }else if(input.resolutions?.[node.id]!==undefined)throw Error('new target layers do not have conflicts to resolve');
    if(reusedId){
      nodeMap.set(node.id,reusedId);
      nodes.push({sourceDisplayId:node.id,newDisplayId:reusedId,recordId:node.entityId,targetLayerId:target.layer.id,reused:true});
      continue;
    }
    const id=nextId('node-display',node.id);nodeMap.set(node.id,id);
    const copy=structuredClone(node);
    if(target.isNew)newNodes.push({...copy,id,layerId:target.layer.id});
    else{const {position:_,...rest}=copy;newNodes.push({...rest,id,layerId:target.layer.id,fixed:false});}
    nodes.push({sourceDisplayId:node.id,newDisplayId:id,recordId:node.entityId,targetLayerId:target.layer.id});
  }
  const relations:SelectedLayerCopyPreview['relations']=[],excludedRelationDisplayIds:string[]=[];
  const relationDisplays:AuthoredRelationDisplay[]=[],graphOperations:EditOperation[]=[];
  const displayMap=new Map<string,string>(),branchMap=new Map<string,string>();
  const usesExistingLayer=[...targets.values()].some(target=>!target.isNew)||
    Object.values(input.relationTargetLayers??{}).some(id=>config.layers.some(layer=>layer.id===id));
  if(styleInspection.status==='occupied'||styles&&usesExistingLayer&&!supportsExistingLayerStyleCopy(styles))
    conflicts.push({kind:'style-copy-not-supported'});
  const inspectedRelationTargets=new Set<string>();
  for(const {display,scope} of selection.relations){
    const relation=graph.relations.get(display.relationId);
    if(!relation)throw Error(`relation ${display.relationId} is missing`);
    for(const branch of display.branches){
      const node=config.nodeDisplays.find(item=>item.id===branch.nodeDisplayId);
      if(!node||node.entityId!==branch.participantId)throw Error(`relation branch ${branch.id} has a mismatched participant`);
    }
    // A single appearance can carry several complete role sets, one per represented assertion.
    const represented=new Set(display.branches.map(branch=>branch.semanticId));
    const expected=[...represented].flatMap(semanticId=>{
      const roles=semanticId===undefined?relation.roles:relation.mailuoSemantics?.items.find(item=>item.id===semanticId)?.roles;
      if(!roles)throw Error('关系显示引用了无法识别的语义，请先核对关系。');
      return Object.entries(roles).flatMap(([role,ids])=>ids.map(id=>JSON.stringify([semanticId,role,id])));
    }).sort();
    const actual=display.branches.map(branch=>JSON.stringify([branch.semanticId,branch.role,branch.participantId])).sort();
    const complete=expected.length===actual.length&&expected.every((item,index)=>item===actual[index]);
    if(!complete||scope==='boundary'){excludedRelationDisplayIds.push(display.id);continue;}
    const branchTargetLayerIds=[...new Set(display.branches.map(branch=>nodes.find(node=>node.sourceDisplayId===branch.nodeDisplayId)!.targetLayerId))];
    // A relation display may belong to a layer different from every branch.
    // All existing and newly planned layers are valid explicit destinations.
    const targetLayerIds=[...new Set([...config.layers.map(layer=>layer.id),...[...targets.values()].filter(target=>target.isNew).map(target=>target.layer.id)])];
    const explicit=input.relationTargetLayers&&Object.hasOwn(input.relationTargetLayers,display.id)?input.relationTargetLayers[display.id]:undefined,originalTarget=targets.get(display.layerId)?.layer.id;
    if(explicit!==undefined){if(!targetLayerIds.includes(explicit))throw Error('relation target layer is unavailable');inspectedRelationTargets.add(display.id);}
    const relationTarget=explicit??originalTarget??(branchTargetLayerIds.length===1?branchTargetLayerIds[0]:undefined);
    if(!relationTarget){conflicts.push({kind:'relation-target-ambiguous',displayId:display.id,relationId:relation.id,targetLayerIds});continue;}
    const incomplete=relation.mailuoRelationCompletion?.format==='mailuo-relation-completion'&&
      relation.mailuoRelationCompletion.version===1&&relation.mailuoRelationCompletion.status==='incomplete';
    if(incomplete&&!options.allowIncompleteRelationCopy)
      conflicts.push({kind:'incomplete-relation-copy-not-supported',relationId:relation.id});
    // The records are shared. Preserve the canonical pair and assertion provenance,
    // allocating fresh IDs only for the new appearance, its branches and styles.
    const endpointKey=relationEndpointUniquenessKey(relation);
    const direct=endpointKey?.startsWith('["binary"')===true;
    const shared=direct||!!relation.mailuoSemantics;
    if(shared&&[...config.relationDisplays,...relationDisplays].some(other=>{
      if(other.layerId!==relationTarget)return false;
      const existing=graph.relations.get(other.relationId);
      return other.relationId===relation.id||!!(direct&&existing&&relationEndpointUniquenessKey(existing)===endpointKey);
    })){
      conflicts.push({kind:'relation-already-displayed',relationId:relation.id,layerId:relationTarget});
      continue;
    }
    const newRelationId=shared?relation.id:nextId('relation',relation.id),newDisplayId=nextId('relation-display',display.id);
    displayMap.set(display.id,newDisplayId);
    if(!shared){
      const {revision:_,...relationCopy}=structuredClone(relation);
      graphOperations.push(incomplete&&options.allowIncompleteRelationCopy
        ?{type:'relation.copy-incomplete',sourceId:relation.id,id:newRelationId,expectedRevision:relation.revision??0}
        :{type:'relation.upsert',value:{...relationCopy,id:newRelationId}});
    }
    relationDisplays.push({...structuredClone(display),id:newDisplayId,relationId:newRelationId,layerId:relationTarget,
      ...(!shared&&display.mailuoVisibleSemanticIds?{mailuoVisibleSemanticIds:[primarySemanticId({...relation,id:newRelationId})]}:{}),
      branches:display.branches.map(branch=>{
        const id=nextId('branch',branch.id,newDisplayId);branchMap.set(JSON.stringify([display.id,branch.id]),id);
        return {...structuredClone(branch),id,nodeDisplayId:nodeMap.get(branch.nodeDisplayId)!};
      })});
    relations.push({sourceDisplayId:display.id,sourceRelationId:relation.id,newRelationId,newDisplayId,...(shared?{shared:true as const}:{})});
    if(shared)continue;
    const citationIds=input.citations.filter(citation=>citation.target.kind==='relation'&&citation.target.id===relation.id).map(citation=>citation.id);
    if(citationIds.length)conflicts.push({kind:'citation-copy-not-supported',relationId:relation.id,citationIds});
  }
  if(input.relationTargetLayers&&Object.keys(input.relationTargetLayers).some(id=>!inspectedRelationTargets.has(id)))throw Error('relation target selection is not applicable');
  const transitions=selection.transitions.flatMap(({transition:route,scope})=>{
    if(scope==='boundary')return [];
    const upper=nodeMap.get(route.upperNodeDisplayId),lower=nodeMap.get(route.lowerNodeDisplayId);
    if(!upper||!lower)return [];
    const allNodes=[...config.nodeDisplays,...newNodes];
    const upperLayer=allNodes.find(node=>node.id===upper)!.layerId,lowerLayer=allNodes.find(node=>node.id===lower)!.layerId;
    if(upperLayer===lowerLayer){conflicts.push({kind:'transition-same-target',transitionId:route.id});return [];}
    return [{...structuredClone(route),id:nextId('transition',route.id),upperNodeDisplayId:upper,lowerNodeDisplayId:lower}];
  });
  const next=assignNewManualLayerPositions(config,{...config,layers:[...config.layers,...[...targets.values()].filter(target=>target.isNew).map(target=>target.layer)],nodeDisplays:preserveTopicSides(config.nodeDisplays,[...config.nodeDisplays,...retainTopicParents(newNodes,nodeMap,config.nodeDisplays)],config.layers),
    relationDisplays:[...config.relationDisplays,...relationDisplays],
    ...(config.transitions!==undefined||transitions.length?{transitions:[...config.transitions??[],...transitions]}:{})});
  for(const node of nodes)if(!node.reused){
    const placed=next.nodeDisplays.find(item=>item.id===node.newDisplayId);
    if(placed?.position&&newNodes.find(item=>item.id===node.newDisplayId)?.position===undefined)node.position=structuredClone(placed.position);
  }
  let nextStyles:AuthoredStylesConfig|undefined;
  if(styles){
    const node=styles.node,edge=styles.edge;
    const nodeLayers=node?.layers?.flatMap(layer=>{
      const target=targets.get(layer.layerId);return target?.isNew?[{...structuredClone(layer),layerId:target.layer.id}]:[];
    });
    const edgeLayers=edge?.layers?.flatMap(layer=>{
      const target=targets.get(layer.layerId);return target?.isNew?[{...structuredClone(layer),layerId:target.layer.id}]:[];
    });
    const nodeRules=node?.rules?.flatMap(rule=>{
      const target=rule.match.layerId?targets.get(rule.match.layerId):undefined;
      return target?.isNew?[rule,{...structuredClone(rule),id:nextId('node-style-rule',rule.id),match:{...structuredClone(rule.match),layerId:target.layer.id}}]:[rule];
    });
    const edgeRules=edge?.rules?.flatMap(rule=>{
      const target=rule.match.layerId?targets.get(rule.match.layerId):undefined;
      return target?.isNew?[rule,{...structuredClone(rule),id:nextId('edge-style-rule',rule.id),match:{...structuredClone(rule.match),layerId:target.layer.id}}]:[rule];
    });
    const nodeDisplays=node?.displays?.flatMap(display=>{
      const copied=nodes.find(item=>item.sourceDisplayId===display.nodeDisplayId&&!item.reused);
      return copied?[{...structuredClone(display),nodeDisplayId:copied.newDisplayId}]:[];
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
  const styleEffects:SelectedLayerCopyStyleEffects={existingTargetStyles:'unchanged',
    targets:[...targets].map(([sourceLayerId,target])=>({sourceLayerId,targetLayerId:target.layer.id,
      inheritance:target.isNew?'copied-source-layer-and-rules':'target-layer-and-rules'})),
    nodes:nodes.map(node=>({sourceDisplayId:node.sourceDisplayId,targetDisplayId:node.newDisplayId,
      explicitOverride:node.reused?'keep-target':styles?.node?.displays?.some(entry=>entry.nodeDisplayId===node.sourceDisplayId)?'copy-source':'none'})),
    relations:relations.map(relation=>{
      const entry=styles?.edge?.displays?.find(item=>item.displayId===relation.sourceDisplayId);
      return {sourceDisplayId:relation.sourceDisplayId,targetDisplayId:relation.newDisplayId,
        explicitOverride:entry?.style?'copy-source':'none',branchOverrides:(entry?.branches??[]).flatMap(branch=>{
          const mapped=branchMap.get(JSON.stringify([relation.sourceDisplayId,branch.branchId]));
          return mapped?[{sourceBranchId:branch.branchId,targetBranchId:mapped}]:[];
        })};
    })};
  const operations=conflicts.length?[]:[...graphOperations,{type:'view.edit' as const,viewId:view.id,operations:viewOperations}];
  const baseline=structuredClone({view:copyBaselineView(view),graph:graphBaseline(graph),citations:input.citations});
  return {nodes,relations,excludedRelationDisplayIds,conflicts,canCommit:!conflicts.length,styleEffects,operations,baseline};
}

function preserveLayerVisibility<T extends {type:string;key?:string;value?:unknown}>(operations:T[],view:ViewDefinition):T[]{
  const current=(view as unknown as {authoredDisplay?:{layers?:Array<Record<string,unknown>>}}).authoredDisplay?.layers??[];
  return operations.map(operation=>{
    if(operation.type!=='view.setting'||operation.key!==AUTHORED_DISPLAY_KEY)return operation;
    const value=operation.value as {layers?:Array<Record<string,unknown>>}|undefined;
    if(!value||!Array.isArray(value.layers))return operation;
    return {...operation,value:{...value,layers:value.layers.map(layer=>{
      const existing=current.find(item=>item.id===layer.id);
      return existing?{...layer,visible:existing.visible}:layer;
    })}};
  });
}

/** Stage an already-previewed copy only if graph, view and citations still match that preview. */
export function stageSelectedLayerCopy(current:WorkspaceEditor,currentView:ViewEditor,plan:SelectedLayerCopyPreview,citations:SelectedLayerCopyInput['citations'],
  options:{authoredLayerDepth?:'v3'}={}){
  if(!plan.canCommit||plan.conflicts.length||!plan.operations.length)throw Error('copy preview has unresolved conflicts');
  const beforeGraph=current.snapshot,beforeView=currentView.view;
  if(!sameValue(graphBaseline(beforeGraph),plan.baseline.graph)||!sameValue(copyBaselineView(beforeView),plan.baseline.view)||!sameValue(citations,plan.baseline.citations))
    throw Error('copy preview is stale: graph, view or citations changed');
  const editor=WorkspaceEditor.restoreSession(current.exportSession()),viewEditor=ViewEditor.restoreSession(currentView.exportSession());
  const graphOperations=plan.operations.filter((op):op is EditOperation=>op.type!=='view.edit');
  const viewOperations=plan.operations.filter((op):op is Extract<SelectedLayerCopyPreview['operations'][number],{type:'view.edit'}>=>op.type==='view.edit');
  if(viewOperations.length!==1||viewOperations[0]!.viewId!==beforeView.id)throw Error('copy plan has an invalid view');
  if(graphOperations.length)editor.transact(graphOperations);
  viewEditor.transact(preserveLayerVisibility(viewOperations[0]!.operations,beforeView),editor.snapshot,options);
  const historyEntry:CoordinatedLayerHistoryEntry|undefined=graphOperations.length?{
    beforeGraphRevision:beforeGraph.revision,afterGraphRevision:editor.snapshot.revision,viewId:beforeView.id,beforeView,afterView:viewEditor.view,
  }:undefined;
  return {editor,viewEditor,historyEntry};
}
