import {completeSemanticBindings} from '../../view-engine/src/semantic-display.js';
import {preserveTopicSides} from '../../view-engine/src/topic-sides.js';
import type {AuthoredDisplayConfig,AuthoredRelationDisplay,AuthoredViewNodeDisplay,DomainSchema,
  RecordEntity,RelationEntity,ViewDefinition} from '../../core-model/src/index.js';
import type {CitationEntity} from '../../citation-engine/src/index.js';
import {checkAuthoredDisplay,introducedAuthoredDisplayIssues} from '../../view-engine/src/authored-display.js';
import {inspectAuthoredStyles} from '../../view-engine/src/authored-styles.js';
import {assignNewManualLayerPositions,authoredLayerLayoutMode} from '../../view-engine/src/authored-layer-layout.js';
import {indexWorkspaceIdentityOccurrences} from './deletion-opaque-references.js';
import {mayContainIdentity} from './identity-reservations.js';
import {duplicateRelations,remapRecordFields,selectedRelations,type RelationBinding} from './branch-relations.js';

export interface BranchCopy {
  type:'branch.copy';
  viewId:string;
  displayIds:string[];
  mode:'duplicate'|'reference';
  seed:string;
  decisions:Record<string,'keep'|'skip'>;
  parentId?:string|null;
}

const validId=(id:unknown):id is string=>typeof id==='string'&&id.trim().length>0;
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
// The seed names one paste transaction. Bound the source component so
// repeatedly copying a copy cannot grow identities or semantic aliases.
// This suffix selects a candidate only. Never rely on its uniqueness.
export function copyIdentity(kind:string,seed:string,id:string){
  let a=0x811c9dc5,b=0x811c9dc5;
  for(let i=0;i<id.length;i++){
    a=Math.imul(a^id.charCodeAt(i),16777619);
    b=Math.imul(b^id.charCodeAt(id.length-1-i),16777619);
  }
  return `copy:${kind}:${seed.length}:${seed}:${(a>>>0).toString(36)}-${(b>>>0).toString(36)}`;
}
export function copiedDisplayId(seed:string,id:string):string{return copyIdentity('node-display',seed,id);}

function selection(workspace:Record<string,unknown>,viewId:string,displayIds:readonly string[]){
  if(workspace.format!=='mailuo-workspace'||!['0.5.1','0.5.2','0.5.3'].includes(String(workspace.formatVersion)))
    throw Error('不支持的工作区版本。');
  if(!validId(viewId)||!Array.isArray(displayIds)||!displayIds.length||displayIds.some(id=>!validId(id))||
    new Set(displayIds).size!==displayIds.length)throw Error('请选择当前视图中不同的节点。');
  const views=workspace.views as ViewDefinition[],view=views.find(v=>v.id===viewId),config=view?.authoredDisplay;
  if(!view||!checkAuthoredDisplay(config))throw Error('复制来源视图已不存在。');
  const selected=new Set(displayIds),nodes=config.nodeDisplays.filter(n=>selected.has(n.id));
  if(nodes.length!==displayIds.length)throw Error('所选节点已变化，请重新选择。');
  const schema=workspace.schema as DomainSchema,types=new Map(schema.relationTypes.map(t=>[t.id,t]));
  const relations=workspace.relations as RelationEntity[];
  const groups=selectedRelations(config,relations,selected,types);
  const partial=groups.flatMap(({relation,missing,incomplete})=>missing.length?[{relationId:relation.id,missing,incomplete}]:[]);
  return {views,view,config,nodes,schema,types,relations,groups,partial};
}

type BranchChoice=Pick<BranchCopy,'mode'|'decisions'>;

/** Existing cross-layer lines may still be read, but a paste cannot create
 * invalid bindings. Only check appearances that will actually be inserted.
 * Before a choice this excludes every unresolved multiparty relation. */
function checkedGroups({nodes,groups,partial}:ReturnType<typeof selection>,version:unknown,choice?:BranchChoice){
  if(choice){
    const {mode,decisions}=choice;
    if(!['duplicate','reference'].includes(mode)||!object(decisions)||Object.keys(decisions).length!==partial.length||
      partial.some(({relationId:id})=>!Object.hasOwn(decisions,id)||!['keep','skip'].includes(decisions[id])))
      throw Error('请逐条选择保留选中部分或跳过关系。');
  }
  const kept=groups.filter(g=>!g.missing.length||choice?.decisions[g.relation.id]==='keep');
  const layers=new Map(nodes.map(n=>[n.id,n.layerId]));
  for(const group of kept){
    if(group.incomplete&&choice?.mode==='duplicate'&&version!=='0.5.3')
      throw Error('当前项目格式不能保存待补关系，请补选参与者、跳过该关系或复制引用。');
    for(const display of group.displays)if(display.branches.some(b=>layers.get(b.nodeDisplayId)!==display.layerId))
      throw Error(group.missing.length?'选中部分含旧版跨层连线，请跳过这条关系或按图层分开复制。':
        '所选关系含旧版跨层连线，无法在原图层复制，请按图层分开选择。');
  }
  return kept;
}

/** Read-only preview. Decisions are always recomputed and checked again at paste. */
export function analyzeBranchCopy(workspace:Record<string,unknown>,viewId:string,displayIds:readonly string[],choice?:BranchChoice){
  const source=selection(workspace,viewId,displayIds);
  checkedGroups(source,workspace.formatVersion,choice);
  return {partial:source.partial,complete:source.groups.length-source.partial.length};
}

function pastedNodes(config:AuthoredDisplayConfig,nodes:AuthoredViewNodeDisplay[],ids:Map<string,string>,
  records:Map<string,string>,parentId:string|null|undefined){
  const parent=parentId==null?undefined:config.nodeDisplays.find(n=>n.id===parentId);
  if(parentId!=null&&!parent)throw Error('粘贴目标已不存在。');
  const copies=nodes.map(node=>{
    const copy=structuredClone(node);
    copy.id=ids.get(node.id)!;
    copy.entityId=records.get(node.entityId)!;
    const prior=node.mailuoParentDisplayId,inner=prior&&ids.get(prior);
    if(inner)copy.mailuoParentDisplayId=inner;
    else if(parent){
      if(parent.layerId!==node.layerId)throw Error('父主题和子主题必须在同一图层，请改为粘贴到原位置旁。');
      copy.mailuoParentDisplayId=parent.id;
    }else if(parentId===null)delete copy.mailuoParentDisplayId;
    return copy;
  });
  const parents=new Set(copies.map(n=>n.mailuoParentDisplayId));
  for(const copy of copies)if(copy.mailuoCollapsed&&!parents.has(copy.id))delete copy.mailuoCollapsed;
  // Keep a manual arrangement intact. Translate the entire selection below
  // the occupied area, without changing the existing nodes or their mode.
  for(const layer of config.layers){
    const pasted=copies.filter(n=>n.layerId===layer.id);
    if(!pasted.length)continue;
    const originals=config.nodeDisplays.filter(n=>n.layerId===layer.id);
    if(authoredLayerLayoutMode(layer,originals)!=='manual')continue;
    const bottom=originals.reduce((y,n)=>Math.max(y,n.position?.y??-Infinity),-Infinity);
    const top=pasted.reduce((y,n)=>Math.min(y,n.position?.y??Infinity),Infinity);
    for(const item of pasted)if(item.position){
      item.position.y=bottom+96+(item.position.y-top);
      if(!Number.isFinite(item.position.y)||item.position.y<=bottom)throw Error('当前图层没有可用的粘贴位置。');
    }
  }
  return copies;
}

function copyStyles(view:ViewDefinition,nodes:Map<string,string>,lines:Map<string,string>,branches:Map<string,Map<string,string>>){
  const styles=inspectAuthoredStyles(view);
  if(styles.status!=='authored')return {};
  const {node,edge}=styles.config;
  if(node?.displays)node.displays=[...node.displays,...node.displays.flatMap(entry=>{
    const id=nodes.get(entry.nodeDisplayId);
    return id?[{...structuredClone(entry),nodeDisplayId:id}]:[];
  })];
  if(edge?.displays)edge.displays=[...edge.displays,...edge.displays.flatMap(entry=>{
    const id=lines.get(entry.displayId);
    if(!id)return [];
    const copy=structuredClone(entry);
    copy.displayId=id;
    if(copy.branches)copy.branches=copy.branches.flatMap(branch=>{
      const branchId=branches.get(entry.displayId)?.get(branch.branchId);
      return branchId?[{...branch,branchId}]:[];
    });
    return [copy];
  })];
  return {authoredStyles:styles.config};
}

function copiedSemanticId(id:unknown,binding:RelationBinding){
  const next=typeof id==='string'&&binding.semanticIds.get(id);
  if(!next)throw Error('连线或引文引用的语义已不存在。');
  return next;
}
function remapSemantic(target:{id:string;semanticId?:unknown},binding:RelationBinding){
  if(target.semanticId!==undefined)target.semanticId=copiedSemanticId(target.semanticId,binding);
  else if(binding.defaultSemantic)target.semanticId=binding.defaultSemantic;
}

/** Execute on a validated workspace inside the ordinary history transaction.
 * No graph data or text supplied by the caller is trusted as a paste payload. */
export function applyBranchCopy(workspace:Record<string,unknown>,op:BranchCopy):Record<string,unknown>{
  const keys=['type','viewId','displayIds','mode','seed','decisions'];
  if(!object(op)||op.type!=='branch.copy'||keys.some(k=>!Object.hasOwn(op,k))||
    Object.keys(op).some(k=>k!=='parentId'&&!keys.includes(k))||
    !validId(op.seed)||!['duplicate','reference'].includes(op.mode)||!object(op.decisions)||
    (Object.hasOwn(op,'parentId')&&op.parentId!==null&&!validId(op.parentId)))throw Error('复制命令格式无效。');
  const {viewId,displayIds,mode,seed,parentId}=op;
  const source=selection(workspace,viewId,displayIds);
  const {views,view,config,nodes,schema,types,relations}=source;
  const kept=checkedGroups(source,workspace.formatVersion,op);
  // All generated IDs contain the same seed marker, including identities
  // embedded in relation-prefixed references or opaque object keys.
  const marker=`:${seed.length}:${seed}:`;
  const index=mayContainIdentity(workspace,text=>text.includes(marker))?indexWorkspaceIdentityOccurrences(workspace):undefined;
  const allocated=new Set<string>();
  function allocate(domain:'node-display'|'record'|'relation'|'relation-display'|'transition'|'citation'|'branch',source:string,displayId?:string){
    const id=copyIdentity(domain,seed,source);
    const global=domain==='record'||domain==='relation'||domain==='citation';
    const key=displayId?JSON.stringify([displayId,id]):id;
    if(allocated.has(key)||index?.has(id,{domain,viewId:global?undefined:viewId,displayId}))
      throw Error('粘贴标识已被使用，请重新粘贴。');
    allocated.add(key);
    return id;
  }
  const duplicate=mode==='duplicate',nodeIds=new Map<string,string>(),recordIds=new Map<string,string>();
  for(const n of nodes){
    nodeIds.set(n.id,allocate('node-display',n.id));
    if(!recordIds.has(n.entityId))recordIds.set(n.entityId,duplicate?allocate('record',n.entityId):n.entityId);
  }
  const records=workspace.records as RecordEntity[],recordTypes=new Map(schema.recordTypes.map(t=>[t.id,t]));
  const originals=records.filter(r=>recordIds.has(r.id));
  if(originals.length!==recordIds.size)throw Error('所选节点的记录已不存在。');
  if(duplicate&&originals.some(record=>Object.hasOwn(record,'mailuoNote')&&typeof record.mailuoNote!=='string'))
    throw Error('记录笔记含有无法安全复制的扩展数据。');
  const newRecords=duplicate?originals.map(record=>{
    const copy=structuredClone(record);
    copy.id=recordIds.get(record.id)!;
    copy.revision=1;
    remapRecordFields(copy.fields,recordTypes.get(copy.typeId)?.fields??[],recordIds);
    return copy;
  }):[];
  const result=duplicate?duplicateRelations(kept,recordIds,types,id=>allocate('relation',id)):undefined;
  const copiedRelations=new Map(result?.copies.map(item=>[item.id,item]));
  const lineIds=new Map<string,string>(),branchIds=new Map<string,Map<string,string>>();
  const newLines:AuthoredRelationDisplay[]=kept.flatMap(group=>group.displays.map(source=>{
    const line=structuredClone(source),binding=result?.bindings.get(source.relationId);
    line.id=allocate('relation-display',source.id);
    if(binding){
      line.relationId=binding.id;
      if(line.mailuoVisibleSemanticIds)
        line.mailuoVisibleSemanticIds=line.mailuoVisibleSemanticIds.map(id=>copiedSemanticId(id,binding));
    }
    lineIds.set(source.id,line.id);
    const ids=new Map<string,string>();
    branchIds.set(source.id,ids);
    for(const b of line.branches){
      const previous=b.id;
      b.id=allocate('branch',previous,line.id);
      ids.set(previous,b.id);
      b.nodeDisplayId=nodeIds.get(b.nodeDisplayId)!;
      b.participantId=recordIds.get(b.participantId)!;
      if(binding)remapSemantic(b,binding);
    }
    const relation=copiedRelations.get(line.relationId);
    return relation?completeSemanticBindings(line,relation):line;
  }));
  const inserted=pastedNodes(config,nodes,nodeIds,recordIds,parentId);
  const byId=new Map(config.nodeDisplays.map(node=>[node.id,node])),open=new Set<string>();
  for(const node of inserted){
    let parent=node.mailuoParentDisplayId;
    while(parent&&byId.has(parent)&&!open.has(parent)){
      open.add(parent);parent=byId.get(parent)!.mailuoParentDisplayId;
    }
  }
  const existing=config.nodeDisplays.map(node=>{
    if(!node.mailuoCollapsed||!open.has(node.id))return node;
    const {mailuoCollapsed,...expanded}=node;
    return expanded;
  });
  let next:AuthoredDisplayConfig={...config,nodeDisplays:preserveTopicSides(config.nodeDisplays,[...existing,...inserted],config.layers),relationDisplays:[...config.relationDisplays,...newLines]};
  if(config.transitions){
    const internal=config.transitions.flatMap(t=>{
      const upper=nodeIds.get(t.upperNodeDisplayId),lower=nodeIds.get(t.lowerNodeDisplayId);
      return upper&&lower?[{...structuredClone(t),id:allocate('transition',t.id),upperNodeDisplayId:upper,lowerNodeDisplayId:lower}]:[];
    });
    next.transitions=[...config.transitions,...internal];
  }
  if(inserted.some(n=>!n.position&&config.layers.some(l=>l.id===n.layerId&&l.mailuoLayoutMode==='manual')))
    next=assignNewManualLayerPositions(config,next);
  const nextRecords=duplicate?[...records,...newRecords]:records;
  const nextRelations=result?[...relations,...result.copies]:relations;
  const issues=introducedAuthoredDisplayIssues(config,next,{records:new Map(nextRecords.map(r=>[r.id,r])),
    relations:new Map(nextRelations.map(r=>[r.id,r]))});
  if(issues.length)throw Error('复制后连线与节点不一致，请检查所选分支。');
  const changed={...view,authoredDisplay:next,...copyStyles(view,nodeIds,lineIds,branchIds)};
  const output={...workspace,records:nextRecords,relations:nextRelations,views:views.map(v=>v===view?changed:v)};
  if(result&&Array.isArray(workspace.citations)){
    const citations=workspace.citations as CitationEntity[];
    const added=citations.flatMap(c=>{
      const binding=c.target.kind==='relation'?result.bindings.get(c.target.id):undefined;
      const id=c.target.kind==='record'?recordIds.get(c.target.id):binding?.id;
      if(!id)return [];
      const copy=structuredClone(c);
      copy.id=allocate('citation',c.id);copy.target.id=id;
      if(binding)remapSemantic(copy.target,binding);
      return [copy];
    });
    return {...output,citations:[...citations,...added]};
  }
  return output;
}
