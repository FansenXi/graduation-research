import {preserveTopicSides} from '../../view-engine/src/topic-sides.js';
import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,DomainSchema,RecordEntity,RelationEntity,ViewDefinition} from '../../core-model/src/index.js';
import type {CitationEntity,SourceVersionEntity} from '../../citation-engine/src/index.js';
import {declaredSourceIds,sourceReferenceIssues} from '../../core-model/src/source-references.js';
import {readFieldSources} from '../../core-model/src/field-sources.js';
import {assignNewManualLayerPositions,authoredLayerLayoutMode} from '../../view-engine/src/authored-layer-layout.js';
import {checkAuthoredDisplay,inspectAuthoredDisplay} from '../../view-engine/src/authored-display.js';
import {inspectAuthoredStyles} from '../../view-engine/src/authored-styles.js';
import {createInitialAuthoredLayer} from '../../view-engine/src/initial-authored-layer.js';
import {retainTopicParents} from '../../view-engine/src/topic-integrity.js';
import {applyBranchCopy,analyzeBranchCopy,copiedDisplayId,copyIdentity} from './branch-copy.js';
import {rewriteDeclaredInstanceFields} from './identity-mapping.js';
import {indexWorkspaceIdentityOccurrences} from './deletion-opaque-references.js';
import {sameValue} from './value-equality.js';
import {workspaceStartingViews} from './structural-view-plan.js';

type Json=Record<string,any>;
const LAYER='transfer:layer',VIEW='transfer:view';
const object=(x:unknown):x is Json=>!!x&&typeof x==='object'&&!Array.isArray(x);
const id=(x:unknown):x is string=>typeof x==='string'&&!!x.trim();
const clone=<T>(x:T):T=>structuredClone(x);
function keys(value:unknown,allowed:string[],label:string):asserts value is Json{
  if(!object(value)||Object.keys(value).some(k=>!allowed.includes(k)))throw Error(`${label}含有无法安全复制的扩展数据。`);
}
function withNoOpaqueIdentity(value:unknown,ids:Set<string>):boolean{
  if(typeof value==='string')return ids.has(value);
  if(Array.isArray(value))return value.some(x=>withNoOpaqueIdentity(x,ids));
  return object(value)&&Object.entries(value).some(([k,v])=>ids.has(k)||withNoOpaqueIdentity(v,ids));
}
function assertSupportedRows(w:Json){
  for(const r of w.records){
    keys(r,['id','typeId','schemaVersion','fields','revision','mailuoFieldSources','mailuoNote'],'记录');
    if(Object.hasOwn(r,'mailuoNote')&&typeof r.mailuoNote!=='string')throw Error('记录笔记含有无法安全复制的扩展数据。');
  }
  for(const r of w.relations){
    keys(r,['id','typeId','schemaVersion','fields','roles','revision','mailuoRelationCompletion','mailuoSemantics'],'关系');
    if(r.mailuoSemantics){
      keys(r.mailuoSemantics,['format','version','items','sourceRelationIds','fusionSeed'],'关系语义');
      for(const item of r.mailuoSemantics.items)keys(item,['id','relationTypeId','schemaVersion','roles','fields','sourceIds','completion'],'关系语义');
    }
  }
  const config=w.views[0].authoredDisplay;
  for(const n of config.nodeDisplays){keys(n,['id','entityId','layerId','position','fixed','mailuoParentDisplayId','mailuoCollapsed','mailuoTopicSide'],'节点显示');
    if(n.position)keys(n.position,['x','y'],'节点位置');}
  for(const d of config.relationDisplays){keys(d,['id','relationId','layerId','branches','mailuoVisibleSemanticIds'],'关系显示');
    for(const b of d.branches)keys(b,['id','role','participantId','nodeDisplayId','semanticId'],'关系分支');}
}

function assertOpaqueFields(fields:Record<string,unknown>,type:{fields?:readonly {id:string;dataType:string}[]},ids:Set<string>){
  for(const [name,value] of Object.entries(fields)){const field=type.fields?.find(f=>f.id===name);
    if((!field||['array','object'].includes(field.dataType))&&withNoOpaqueIdentity(value,ids))throw Error('字段包含无法安全迁移的对象引用。');}
}

function assertStyle(style:unknown,kind:'node'|'edge'){
  keys(style,kind==='node'?['shape','fill','stroke','labels']:['line','widthPx','color','lightness','opacity','name','direction','roleLabels'],'样式');
  if(kind==='edge'&&object(style.widthPx))keys(style.widthPx,['fieldId','domain','rangePx','fallback'],'线宽样式');
  if(kind==='edge'&&object(style.direction))keys(style.direction,['fromRole','toRole'],'线条方向');
  if(kind==='node'&&style.labels!==undefined){
    keys(style.labels,['overview','detail','selected'],'节点标签');
    for(const spec of Object.values(style.labels)){keys(spec,['fields','separator','fallback'],'节点标签');
      if(!Array.isArray(spec.fields))throw Error('节点标签格式无效。');
      for(const field of spec.fields)keys(field,['fieldId','fallback'],'节点标签字段');}
  }
}

/** Only the copied selection and its required types, sources and citation resources are retained. */
export interface BranchTransferData {format:'mailuo-branch-transfer';version:1;workspace:Record<string,unknown>;displayIds:string[];}
export interface BranchTransfer {
  type:'branch.transfer';data:BranchTransferData;seed:string;viewId:string;targetLayerId?:string;parentId?:string|null;
}

/** Validate and collect precisely the selected graph's declared references. */
function dependencies(w:Json){
  const schema=w.schema as DomainSchema,recordTypes=new Map(schema.recordTypes.map(t=>[t.id,t])),relationTypes=new Map(schema.relationTypes.map(t=>[t.id,t]));
  const recordIds=new Set<string>(w.records.map((r:RecordEntity)=>r.id)),sources=new Map<string,unknown>(w.sources.map((s:Json)=>[s.id,s]));
  const usedSources=new Set<string>(),versions=new Set<string>();
  const identityMaps={records:new Map([...recordIds].map(v=>[v,v])),sources:new Map([...sources.keys()].map(v=>[v,v]))};
  function fields(values:Record<string,unknown>,definitions:any[],owner:string){
    for(const issue of sourceReferenceIssues(values,definitions,sources))throw Error(`${owner}：${issue}`);
    for(const source of declaredSourceIds(values,definitions))usedSources.add(source);
    // This also rejects a typed reference to a record outside the selection.
    rewriteDeclaredInstanceFields(values,definitions,identityMaps,{owner});
  }
  for(const record of w.records as RecordEntity[]){
    const type=recordTypes.get(record.typeId);if(!type)throw Error(`缺少记录类型 ${record.typeId}`);
    fields(record.fields,type.fields,record.id);
    if(record.mailuoFieldSources!==undefined){const links=readFieldSources(record.mailuoFieldSources,type.fields);if(!links)throw Error('字段文献关联无法复制。');
      for(const entry of links.fields)for(const source of entry.sourceIds){if(!sources.has(source))throw Error(`找不到来源 ${source}`);usedSources.add(source);}}
  }
  for(const relation of w.relations as RelationEntity[]){
    const type=relationTypes.get(relation.typeId);if(!type)throw Error(`缺少关系类型 ${relation.typeId}`);
    fields(relation.fields,type.fields??[],relation.id);
    for(const ids of Object.values(relation.roles))for(const v of ids)if(!recordIds.has(v))throw Error('关系引用了选区外的记录。');
    for(const semantic of relation.mailuoSemantics?.items??[]){
      const st=relationTypes.get(semantic.relationTypeId);if(!st)throw Error(`缺少关系类型 ${semantic.relationTypeId}`);
      fields(semantic.fields,st.fields??[],relation.id);
      for(const source of semantic.sourceIds??[]){if(!sources.has(source))throw Error(`找不到来源 ${source}`);usedSources.add(source);}
      for(const ids of Object.values(semantic.roles))for(const v of ids)if(!recordIds.has(v))throw Error('关系语义引用了选区外的记录。');
    }
  }
  for(const c of w.citations as CitationEntity[]){
    keys(c,['id','target','locator','originalLocator','history','status'],'引文');
    keys(c.target,['kind','id','semanticId'],'引文目标');
    for(const loc of [c.locator,...c.originalLocator?[c.originalLocator]:[],...c.history??[]]){
      keys(loc,['sourceId','versionId','pageId','range','excerpt'],'引文位置');
      if(loc.range)keys(loc.range,['start','end'],'引文范围');
      usedSources.add(loc.sourceId);versions.add(JSON.stringify([loc.sourceId,loc.versionId]));
    }
  }
  return {usedSources,versions};
}

export function prepareBranchTransfer(workspace:Record<string,unknown>,viewId:string,displayIds:readonly string[],decisions:Record<string,'keep'|'skip'>):BranchTransferData{
  const w=workspace as Json;
  const view=(w.views as ViewDefinition[]).find(v=>v.id===viewId),config=view?.authoredDisplay;
  if(!view||!checkAuthoredDisplay(config))throw Error('复制来源视图已不存在。');
  if(!Array.isArray(displayIds)||!displayIds.length||displayIds.some(value=>!id(value))||new Set(displayIds).size!==displayIds.length)throw Error('请选择不同的节点。');
  const selectedIds=new Set(displayIds);
  const selected=config.nodeDisplays.filter(n=>selectedIds.has(n.id));
  if(new Set(selected.map(n=>n.layerId)).size!==1)throw Error('跨项目复制请先选择同一图层的节点。');
  const styles=inspectAuthoredStyles(view);
  if(styles.status==='occupied')throw Error('来源视图的样式格式无法跨项目复制。');
  if(styles.status==='authored'){
    keys(styles.config,['format','version','node','edge'],'来源样式');
    for(const scope of [styles.config.node,styles.config.edge]){
    if(scope)keys(scope,['defaults','layers','rules','displays'],'来源样式');
    if(scope?.defaults||scope?.layers?.some(s=>s.layerId===selected[0]!.layerId)||scope?.rules?.length)
      throw Error('来源图层含继承样式，暂无法安全跨项目复制。');
    }
  }
  if(!globalThis.crypto?.randomUUID)throw Error('无法生成复制标识，请重试。');
  const seed='transfer-'+globalThis.crypto.randomUUID();
  // Construct a temporary working set before invoking the ordinary branch
  // copier. Large unrelated rows and project resources are never cloned or
  // traversed by its collision scan. The compact result below discards this set.
  const selectedRecords=new Set(selected.map(n=>n.entityId));
  const relevantLines=config.relationDisplays.filter(d=>d.branches.some(b=>selectedIds.has(b.nodeDisplayId)));
  const relevantRelations=new Set(relevantLines.map(d=>d.relationId)),oldIds=new Set<string>();
  const sourceRecords=w.records.filter((r:RecordEntity)=>{oldIds.add(r.id);return selectedRecords.has(r.id);});
  const sourceRelations=w.relations.filter((r:RelationEntity)=>{oldIds.add(r.id);
    for(const item of r.mailuoSemantics?.items??[])oldIds.add(item.id);
    for(const alias of r.mailuoSemantics?.sourceRelationIds??[])oldIds.add(alias);
    return relevantRelations.has(r.id);});
  for(const source of w.sources)oldIds.add(source.id);
  oldIds.add(viewId);
  for(const layer of config.layers)oldIds.add(layer.id);
  for(const node of config.nodeDisplays)oldIds.add(node.id);
  for(const line of config.relationDisplays)oldIds.add(line.id);
  for(const transition of config.transitions??[])oldIds.add(transition.id);
  const sourceCitations=(w.citations??[]).filter((c:CitationEntity)=>c.target.kind==='record'?selectedRecords.has(c.target.id):relevantRelations.has(c.target.id));
  const temporary:Json={format:'mailuo-workspace',formatVersion:w.formatVersion,schema:w.schema,records:sourceRecords,relations:sourceRelations,
    sources:[],citations:sourceCitations,views:[{id:viewId,positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
      layers:config.layers.filter(l=>l.id===selected[0]!.layerId),nodeDisplays:retainTopicParents([...selected]),relationDisplays:relevantLines},
      ...(styles.status==='authored'?{authoredStyles:styles.config}:{})}]};
  analyzeBranchCopy(temporary,viewId,displayIds,{mode:'duplicate',decisions});
  const copied=applyBranchCopy(temporary,{type:'branch.copy',viewId,displayIds:[...displayIds],mode:'duplicate',decisions,seed,parentId:null}) as Json;
  const sourceConfig=(copied.views as ViewDefinition[]).find(v=>v.id===viewId)!.authoredDisplay as AuthoredDisplayConfig;
  const originals=new Map(displayIds.map(old=>[copiedDisplayId(seed,old),old]));
  const nodes=sourceConfig.nodeDisplays.filter(n=>originals.has(n.id)).map(n=>({...clone(n),id:originals.get(n.id)!,layerId:LAYER,
    ...(n.mailuoParentDisplayId?{mailuoParentDisplayId:originals.get(n.mailuoParentDisplayId)!}:{})}));
  const lines=sourceConfig.relationDisplays.slice(relevantLines.length).map(d=>({...clone(d),layerId:LAYER,
    branches:d.branches.map(b=>({...clone(b),nodeDisplayId:originals.get(b.nodeDisplayId)!}))}));
  const records=(copied.records as RecordEntity[]).slice(sourceRecords.length),relations=(copied.relations as RelationEntity[]).slice(sourceRelations.length);
  const copiedCitations=(copied.citations??[]).slice(sourceCitations.length) as CitationEntity[];
  const nodeStyle=styles.status==='authored'?styles.config.node?.displays?.filter(e=>selectedIds.has(e.nodeDisplayId)).map(clone):undefined;
  const copiedStyle=inspectAuthoredStyles((copied.views as ViewDefinition[]).find(v=>v.id===viewId)!);
  const newLineIds=new Set(lines.map(l=>l.id));
  const edgeStyle=copiedStyle.status==='authored'?copiedStyle.config.edge?.displays?.filter(e=>newLineIds.has(e.displayId)).map(clone):undefined;
  const relationTypeIds=new Set(relations.flatMap(r=>[r.typeId,...r.mailuoSemantics?.items.map(s=>s.relationTypeId)??[]]));
  const recordTypeIds=new Set(records.map(r=>r.typeId));
  const relationTypes=(w.schema as DomainSchema).relationTypes.filter(t=>relationTypeIds.has(t.id));
  for(const type of relationTypes)for(const role of Object.values(type.roles))for(const allowed of role.allowedTypes??[])recordTypeIds.add(allowed);
  const recordTypes=(w.schema as DomainSchema).recordTypes.filter(t=>recordTypeIds.has(t.id));
  const bundle:Json={format:'mailuo-workspace',formatVersion:'0.5.3',id:'branch-transfer',exchange:{format:'mailuo-exchange',version:1},
    schema:{recordTypes:clone(recordTypes),relationTypes:clone(relationTypes)},records:clone(records),relations:clone(relations),
    sources:w.sources,sourceVersions:[],citations:clone(copiedCitations),views:[{id:VIEW,positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
      layers:[{id:LAYER,name:'图层0',visible:true}],nodeDisplays:nodes,relationDisplays:lines},
      ...((nodeStyle?.length||edgeStyle?.length)?{authoredStyles:{format:'mailuo-authored-styles',version:1,
        ...(nodeStyle?.length?{node:{displays:nodeStyle}}:{}),...(edgeStyle?.length?{edge:{displays:edgeStyle}}:{})}}:{})}]};
  assertSupportedRows(bundle);
  const {usedSources,versions}=dependencies(bundle);
  bundle.sources=bundle.sources.filter((s:Json)=>usedSources.has(s.id)).map(clone);
  if(bundle.sources.length!==usedSources.size)throw Error('复制内容引用的来源已不存在。');
  bundle.sourceVersions=(w.sourceVersions??[]).filter((v:SourceVersionEntity)=>versions.has(JSON.stringify([v.sourceId,v.versionId]))).map(clone);
  if(bundle.sourceVersions.length!==versions.size)throw Error('复制内容引用的来源版本已不存在。');
  // Unknown payloads that happen to identify an object in the source graph cannot
  // be remapped safely; reject them rather than preserving a stale live link.
  for(const source of bundle.sources){const {id:_,...rest}=source;if(withNoOpaqueIdentity(rest,oldIds))throw Error('来源包含无法安全迁移的对象引用。');}
  for(const version of bundle.sourceVersions){const {sourceId:_,versionId:__,...rest}=version;if(withNoOpaqueIdentity(rest,oldIds))throw Error('来源版本包含无法安全迁移的对象引用。');}
  for(const type of [...recordTypes,...relationTypes])if(withNoOpaqueIdentity(type,oldIds))throw Error('类型定义包含无法安全迁移的对象引用。');
  const recordTypeMap=new Map(recordTypes.map(t=>[t.id,t])),relationTypeMap=new Map(relationTypes.map(t=>[t.id,t]));
  for(const row of [...bundle.records,...bundle.relations]){
    const type=(row.roles?relationTypeMap:recordTypeMap).get(row.typeId)!;
    assertOpaqueFields(row.fields,type,oldIds);
    for(const semantic of row.mailuoSemantics?.items??[])assertOpaqueFields(semantic.fields,relationTypeMap.get(semantic.relationTypeId)!,oldIds);
  }
  return {format:'mailuo-branch-transfer',version:1,workspace:bundle,displayIds:[...displayIds]};
}

/** A command is a JSON boundary: reject extra rows or unrelated resources even if
 * the caller fabricated the payload instead of using prepareBranchTransfer. */
function assertBundleScope(bundle:Json,displayIds:readonly string[]){
  const view=bundle.views[0],config=view.authoredDisplay;
  keys(view,['id','positions','authoredDisplay','authoredStyles'],'复制视图');
  if(!object(view.positions)||Object.keys(view.positions).length)throw Error('复制数据包含选区外的视图位置。');
  keys(config,['format','version','layers','nodeDisplays','relationDisplays'],'复制图层');
  keys(config.layers[0],['id','name','visible'],'复制图层');
  keys(bundle.schema,['recordTypes','relationTypes'],'复制类型');
  const records=new Set(config.nodeDisplays.map((n:Json)=>n.entityId));
  const relations=new Set(config.relationDisplays.map((d:Json)=>d.relationId));
  const nodes=new Set(displayIds);
  if(bundle.records.length!==records.size||bundle.records.some((r:Json)=>!records.has(r.id))||
    bundle.relations.length!==relations.size||bundle.relations.some((r:Json)=>!relations.has(r.id))||
    config.relationDisplays.some((d:Json)=>d.branches.some((b:Json)=>!nodes.has(b.nodeDisplayId))))
    throw Error('复制数据包含选区外的记录或关系。');
  for(const citation of bundle.citations)if(!(citation.target.kind==='record'?records:relations).has(citation.target.id))
    throw Error('复制数据包含选区外的引文。');
  const {usedSources,versions}=dependencies(bundle);
  const localIds=new Set<string>([...bundle.records,...bundle.relations,...bundle.sources].map((row:Json)=>row.id));
  localIds.add(VIEW);localIds.add(LAYER);
  for(const node of config.nodeDisplays)localIds.add(node.id);
  for(const line of config.relationDisplays)localIds.add(line.id);
  for(const relation of bundle.relations as RelationEntity[]){
    for(const item of relation.mailuoSemantics?.items??[])localIds.add(item.id);
    for(const alias of relation.mailuoSemantics?.sourceRelationIds??[])localIds.add(alias);
  }
  for(const source of bundle.sources){const {id:_,...rest}=source;if(withNoOpaqueIdentity(rest,localIds))throw Error('来源包含无法安全迁移的对象引用。');}
  for(const version of bundle.sourceVersions){const {sourceId:_,versionId:__,...rest}=version;if(withNoOpaqueIdentity(rest,localIds))throw Error('来源版本包含无法安全迁移的对象引用。');}
  for(const type of [...bundle.schema.recordTypes,...bundle.schema.relationTypes])if(withNoOpaqueIdentity(type,localIds))throw Error('类型定义包含无法安全迁移的对象引用。');
  const recordTypeMap=new Map<string,Json>(bundle.schema.recordTypes.map((t:Json)=>[t.id,t]));
  const relationTypeMap=new Map<string,Json>(bundle.schema.relationTypes.map((t:Json)=>[t.id,t]));
  for(const row of [...bundle.records,...bundle.relations]){
    const type=(row.roles?relationTypeMap:recordTypeMap).get(row.typeId)!;
    assertOpaqueFields(row.fields,type,localIds);
    for(const semantic of row.mailuoSemantics?.items??[])assertOpaqueFields(semantic.fields,relationTypeMap.get(semantic.relationTypeId)!,localIds);
  }
  if(bundle.sources.length!==usedSources.size||bundle.sources.some((s:Json)=>!usedSources.has(s.id))||
    bundle.sourceVersions.length!==versions.size||bundle.sourceVersions.some((v:Json)=>!versions.has(JSON.stringify([v.sourceId,v.versionId]))))
    throw Error('复制数据包含选区外的来源资源。');
  const usedRelationTypes=new Set(bundle.relations.flatMap((r:RelationEntity)=>[r.typeId,...r.mailuoSemantics?.items.map(i=>i.relationTypeId)??[]]));
  const usedRecordTypes=new Set(bundle.records.map((r:RecordEntity)=>r.typeId));
  for(const t of bundle.schema.relationTypes)for(const role of Object.values(t.roles) as {allowedTypes?:string[]}[])for(const allowed of role.allowedTypes??[])usedRecordTypes.add(allowed);
  if(bundle.schema.recordTypes.length!==usedRecordTypes.size||bundle.schema.recordTypes.some((t:Json)=>!usedRecordTypes.has(t.id))||
    bundle.schema.relationTypes.length!==usedRelationTypes.size||bundle.schema.relationTypes.some((t:Json)=>!usedRelationTypes.has(t.id)))
    throw Error('复制数据包含选区外的类型。');
  if(view.authoredStyles!==undefined){
    const linesById=new Map<string,Json>(config.relationDisplays.map((d:Json)=>[d.id,d]));
    keys(view.authoredStyles,['format','version','node','edge'],'复制样式');
    for(const kind of ['node','edge'])if(view.authoredStyles[kind]!==undefined){
      const scope=view.authoredStyles[kind];keys(scope,['displays'],'复制样式');
      if(!Array.isArray(scope.displays))throw Error('复制样式无效。');
      for(const entry of scope.displays){
        if(kind==='node'){keys(entry,['nodeDisplayId','style'],'节点样式');if(!nodes.has(entry.nodeDisplayId))throw Error('复制样式指向选区外的节点。');assertStyle(entry.style,'node');}
        else {keys(entry,['displayId','style','branches'],'关系样式');const line=linesById.get(entry.displayId),branchIds=new Set((line?.branches??[]).map((b:Json)=>b.id));
          if(!line||entry.branches?.some((b:Json)=>!branchIds.has(b.branchId)))throw Error('复制样式指向选区外的关系。');
          if(entry.style!==undefined)assertStyle(entry.style,'edge');
          for(const branch of entry.branches??[]){keys(branch,['branchId','style'],'关系分支样式');assertStyle(branch.style,'edge');}}
      }
    }
  }
}

/** The caller validates the compact source and the complete destination around this operation. */
export function applyBranchTransfer(workspace:Record<string,unknown>,op:BranchTransfer):Record<string,unknown>{
  keys(op,['type','data','seed','viewId','targetLayerId','parentId'],'跨项目粘贴命令');
  if(op.type!=='branch.transfer'||!id(op.seed)||!id(op.viewId)||op.targetLayerId!==undefined&&!id(op.targetLayerId)||
    op.parentId!==undefined&&op.parentId!==null&&!id(op.parentId))throw Error('跨项目粘贴命令无效。');
  keys(op.data,['format','version','workspace','displayIds'],'跨项目复制数据');
  const data=op.data,bundle=data.workspace as Json;
  if(data.format!=='mailuo-branch-transfer'||data.version!==1||!object(bundle)||!Array.isArray(data.displayIds)||!data.displayIds.length||
    data.displayIds.some(v=>!id(v))||new Set(data.displayIds).size!==data.displayIds.length)throw Error('跨项目复制数据无效。');
  keys(bundle,['format','formatVersion','id','exchange','schema','records','relations','sources','sourceVersions','citations','views'],'跨项目内容');
  if(bundle.format!=='mailuo-workspace'||bundle.formatVersion!=='0.5.3'||bundle.id!=='branch-transfer'||
    !Array.isArray(bundle.views)||bundle.views.length!==1||bundle.views[0]?.id!==VIEW)throw Error('跨项目复制数据无效。');
  const selectedIds=new Set(data.displayIds);
  const sourceView=bundle.views[0] as ViewDefinition,sourceConfig=sourceView.authoredDisplay;
  if(!checkAuthoredDisplay(sourceConfig)||sourceConfig.layers.length!==1||sourceConfig.layers[0]?.id!==LAYER||
    sourceConfig.nodeDisplays.length!==data.displayIds.length||sourceConfig.nodeDisplays.some(n=>!selectedIds.has(n.id)||n.layerId!==LAYER)||
    sourceConfig.relationDisplays.some(d=>d.layerId!==LAYER)||sourceConfig.transitions?.length)throw Error('跨项目复制数据包含选区以外的内容。');
  assertSupportedRows(bundle);assertBundleScope(bundle,data.displayIds);
  const after=applyBranchCopy(bundle,{type:'branch.copy',viewId:VIEW,displayIds:data.displayIds,mode:'duplicate',decisions:{},seed:op.seed,parentId:null}) as Json;
  const resultView=(after.views as ViewDefinition[])[0]!,resultConfig=resultView.authoredDisplay as AuthoredDisplayConfig;
  const newNodes=resultConfig.nodeDisplays.slice(sourceConfig.nodeDisplays.length).map(clone);
  const newLines=resultConfig.relationDisplays.slice(sourceConfig.relationDisplays.length).map(clone);
  const newRecords=(after.records as RecordEntity[]).slice(bundle.records.length),newRelations=(after.relations as RelationEntity[]).slice(bundle.relations.length);
  const newCitations=(after.citations??[]).slice(bundle.citations.length) as CitationEntity[];
  const target=workspace as Json,views=workspaceStartingViews(target.views as ViewDefinition[]),view=views.find(v=>v.id===op.viewId);
  if(!view)throw Error('粘贴目标视图已不存在。');
  let inspection=inspectAuthoredDisplay(view),config:AuthoredDisplayConfig;
  const index=indexWorkspaceIdentityOccurrences(workspace),allocated=new Set<string>();
  function reserve(domain:'record'|'relation'|'source'|'citation'|'layer'|'node-display'|'relation-display'|'branch',value:string,displayId?:string){
    const global=['record','relation','source','citation'].includes(domain),key=JSON.stringify([domain,value,displayId??null]);
    if(allocated.has(key)||index.has(value,{domain,viewId:global?undefined:op.viewId,displayId}))throw Error('粘贴标识已被使用，请重新粘贴。');
    allocated.add(key);
  }
  let layerId=op.targetLayerId;
  if(inspection.status==='absent'){
    if(layerId||target.records.length||target.relations.length)throw Error('当前视图没有可粘贴的图层。');
    layerId=copyIdentity('layer',op.seed,'initial');reserve('layer',layerId);
    config=createInitialAuthoredLayer(view,{records:new Map(),relations:new Map()},{nodes:[],edges:[]},()=>layerId!);
  }else if(inspection.status==='authored'){
    config=inspection.config;if(!layerId||!config.layers.some(l=>l.id===layerId))throw Error('请选择当前编辑图层。');
  }else throw Error('目标视图的图层格式无法粘贴。');
  const nodesById=new Map(config.nodeDisplays.map(n=>[n.id,n]));
  const parent=op.parentId==null?undefined:nodesById.get(op.parentId);
  if(op.parentId!=null&&(!parent||parent.layerId!==layerId))throw Error('目标父主题不在当前图层。');
  for(const r of newRecords)reserve('record',r.id);
  for(const r of newRelations){reserve('relation',r.id);for(const alias of r.mailuoSemantics?.sourceRelationIds??[])if(alias!==r.id)reserve('relation',alias);}
  for(const n of newNodes){reserve('node-display',n.id);n.layerId=layerId!;if(!n.mailuoParentDisplayId&&parent)n.mailuoParentDisplayId=parent.id;}
  for(const d of newLines){reserve('relation-display',d.id);d.layerId=layerId!;for(const b of d.branches)reserve('branch',b.id,d.id);}
  for(const c of newCitations)reserve('citation',c.id);
  const schema=clone(target.schema) as DomainSchema;
  function mergeTypes(source:DomainSchema['recordTypes'],destination:DomainSchema['recordTypes']){
    const byId=new Map(destination.map(type=>[type.id,type]));
    for(const type of source){const existing=byId.get(type.id);if(existing&&!sameValue(existing,type))throw Error(`目标项目中的类型 ${type.id} 与来源不同，无法粘贴。`);if(!existing){const value=clone(type);destination.push(value);byId.set(value.id,value);}}
  }
  mergeTypes(bundle.schema.recordTypes,schema.recordTypes);mergeTypes(bundle.schema.relationTypes,schema.relationTypes);
  const sourceIds=new Map<string,string>();
  for(const s of bundle.sources){const next=copyIdentity('source',op.seed,s.id);reserve('source',next);sourceIds.set(s.id,next);}
  const recordIds=new Map(newRecords.map(r=>[r.id,r.id]));
  const recordTypeMap=new Map(schema.recordTypes.map(t=>[t.id,t])),relationTypeMap=new Map(schema.relationTypes.map(t=>[t.id,t]));
  const maps={records:recordIds,sources:sourceIds};
  function mapFields(fields:Record<string,unknown>,type:any,owner:string){return rewriteDeclaredInstanceFields(fields,type.fields??[],maps,{owner});}
  for(const r of newRecords){const type=recordTypeMap.get(r.typeId)!;r.fields=mapFields(r.fields,type,r.id);
    if(r.mailuoFieldSources){const links=readFieldSources(r.mailuoFieldSources,type.fields);if(!links)throw Error('字段文献关联无法复制。');
      for(const e of links.fields)e.sourceIds=e.sourceIds.map(s=>sourceIds.get(s)!);r.mailuoFieldSources=links;}}
  for(const r of newRelations){const type=relationTypeMap.get(r.typeId)!;r.fields=mapFields(r.fields,type,r.id);
    for(const s of r.mailuoSemantics?.items??[]){s.fields=mapFields(s.fields,relationTypeMap.get(s.relationTypeId)!,r.id);if(s.sourceIds)s.sourceIds=s.sourceIds.map(v=>sourceIds.get(v)!);}}
  for(const c of newCitations)for(const loc of [c.locator,...c.originalLocator?[c.originalLocator]:[],...c.history??[]])loc.sourceId=sourceIds.get(loc.sourceId)!;
  const newSources=bundle.sources.map((s:Json)=>({...clone(s),id:sourceIds.get(s.id)!}));
  const newVersions=bundle.sourceVersions.map((v:SourceVersionEntity)=>({...clone(v),sourceId:sourceIds.get(v.sourceId)!}));
  const oldLayerNodes=config.nodeDisplays.filter(n=>n.layerId===layerId),layer=config.layers.find(l=>l.id===layerId)!;
  if(authoredLayerLayoutMode(layer,oldLayerNodes)==='manual'){
    const bottom=oldLayerNodes.reduce((y,n)=>Math.max(y,n.position?.y??-Infinity),-Infinity),top=newNodes.reduce((y,n)=>Math.min(y,n.position?.y??Infinity),Infinity);
    if(Number.isFinite(bottom)&&Number.isFinite(top))for(const n of newNodes)if(n.position)n.position.y=bottom+96+n.position.y-top;
  }
  const open=new Set<string>();let ancestor=parent;
  while(ancestor&&!open.has(ancestor.id)){open.add(ancestor.id);ancestor=ancestor.mailuoParentDisplayId?nodesById.get(ancestor.mailuoParentDisplayId):undefined;}
  const existing=config.nodeDisplays.map(n=>{if(!n.mailuoCollapsed||!open.has(n.id))return n;const {mailuoCollapsed:_,...expanded}=n;return expanded;});
  let next:AuthoredDisplayConfig={...config,nodeDisplays:preserveTopicSides(config.nodeDisplays,[...existing,...newNodes],config.layers),relationDisplays:[...config.relationDisplays,...newLines]};
  if(newNodes.some(n=>!n.position)&&layer.mailuoLayoutMode==='manual')next=assignNewManualLayerPositions(config,next);
  const sourceStyles=inspectAuthoredStyles(resultView),targetStyles=inspectAuthoredStyles(view);
  const nodeIds=new Set(newNodes.map(n=>n.id)),lineIds=new Set(newLines.map(d=>d.id));
  const nodeStyles=sourceStyles.status==='authored'?sourceStyles.config.node?.displays?.filter(s=>nodeIds.has(s.nodeDisplayId))??[]:[];
  const edgeStyles=sourceStyles.status==='authored'?sourceStyles.config.edge?.displays?.filter(s=>lineIds.has(s.displayId))??[]:[];
  let authoredStyles:unknown;
  if(nodeStyles.length||edgeStyles.length){
    if(targetStyles.status==='occupied')throw Error('目标视图样式格式无法粘贴。');
    const styles:Json=targetStyles.status==='authored'?clone(targetStyles.config):{format:'mailuo-authored-styles',version:1};
    if(nodeStyles.length)styles.node={...styles.node,displays:[...styles.node?.displays??[],...nodeStyles]};
    if(edgeStyles.length)styles.edge={...styles.edge,displays:[...styles.edge?.displays??[],...edgeStyles]};
    authoredStyles=styles;
  }
  const changed={...view,authoredDisplay:next,...(authoredStyles?{authoredStyles}:{})};
  return {...workspace,schema,records:[...target.records,...newRecords],relations:[...target.relations,...newRelations],sources:[...target.sources,...newSources],
    ...(newVersions.length?{sourceVersions:[...target.sourceVersions??[],...newVersions]}:{}),
    ...(newCitations.length?{citations:[...target.citations??[],...newCitations]}:{}),views:views.map(v=>v===view?changed:v)};
}
