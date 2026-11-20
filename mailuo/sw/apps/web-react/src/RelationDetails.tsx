import type {GraphSnapshot,RelationEntity,RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import type {ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import type {PresentationConfig} from './presentation';

const commonLabels:Record<string,string>={
  associated_with:'参与活动',documented_by:'文献记载',corresponded_with:'通信',
  proof_uses:'援引',derives:'推出',supports:'支持',addresses:'致信对象',
};
const statusLabels:Record<string,string>={
  source_claim:'据来源提出',candidate:'待核验',inference:'研究推断',contested:'存在争议',verified:'已核验',
};

function describeType(relation:RelationEntity,type:RelationTypeDefinition|undefined){
  const key=relation.typeId.split('.').at(-1)?.replaceAll('-','_')??relation.typeId;
  if(type?.label&&type.label!==key&&type.label.replaceAll('-','_')!==key)return type.label;
  return commonLabels[key]??type?.label??relation.typeId;
}

export function collectRelationEvidence(relation:RelationEntity,type:RelationTypeDefinition|undefined,contexts:readonly ResearchContextDocument[]){
  const sourceIds=new Set<string>();
  const locators=new Set<string>();
  function cite(id:unknown){if(typeof id==='string'&&id)sourceIds.add(id);}
  const storedSources=relation.fields.source_ids;
  if(Array.isArray(storedSources))storedSources.forEach(cite);
  for(const field of type?.fields??[])if(field.dataType==='source-reference')cite(relation.fields[field.id]);
  const evidence=relation.fields.evidence;
  if(Array.isArray(evidence))for(const item of evidence){
    if(!item||typeof item!=='object')continue;
    cite(item.sourceId);
    if(typeof item.locator==='string'&&item.locator)locators.add(item.locator);
  }
  for(const document of contexts)for(const claim of document.claims){
    if(!claim.evidence.relationIds.includes(relation.id))continue;
    claim.evidence.sourceIds.forEach(cite);
    if(claim.evidence.note)locators.add(claim.evidence.note);
  }
  return {sourceIds,locators};
}

export function RelationDetails({relation,type,snapshot,contexts,presentation,recordName,sourceName,roleName,onFocus,onEdit}:{
  relation:RelationEntity;type?:RelationTypeDefinition;snapshot:GraphSnapshot;
  contexts:ResearchContextDocument[];presentation:PresentationConfig;
  recordName:(id:string)=>string;sourceName:(id:string)=>string;roleName?:(role:string)=>string;onFocus:(id:string)=>void;onEdit?:()=>void;
}){
  const label=describeType(relation,type);
  const roles=Object.entries(relation.roles);
  function nameOfRole(role:string){
    if(roleName)return roleName(role);
    const label=type?.roles[role]?.label;
    return typeof label==='string'&&label.trim()?label:role==='source'?'起点':role==='target'?'终点':role;
  }
  const status=relation.fields[presentation.evidencePolicy.relationStatusField];
  const {sourceIds,locators}=collectRelationEvidence(relation,type,contexts);
  const description=relation.fields.description;
  const additionalFields=(type?.fields??[]).flatMap(field=>{
    const value=relation.fields[field.id];
    if(['description','evidence',presentation.evidencePolicy.relationStatusField].includes(field.id)||field.dataType==='source-reference')return [];
    if(field.dataType==='record-reference'&&typeof value==='string'&&value)return [{id:field.id,label:field.label??field.id,value:recordName(value)}];
    if(typeof value==='number'||typeof value==='boolean'||typeof value==='string'&&value.trim()){
      return [{id:field.id,label:field.label??field.id,value:typeof value==='boolean'?value?'是':'否':String(value)}];
    }
    return [];
  });
  return <section className="form relation-details" aria-label="选中关系">
    <h2>{label}</h2>
    <dl className="relation-participants">
      {roles.map(([role,ids])=><div key={role}><dt>{nameOfRole(role)}</dt>
        <dd>{ids.map(id=><button key={id} onClick={()=>onFocus(id)}>{recordName(id)}</button>)}</dd></div>)}
    </dl>
    {typeof description==='string'&&description&&<p>{description}</p>}
    {typeof status==='string'&&status&&<p className="help">审核状态 · {presentation.evidencePolicy.statusLabels[status]??statusLabels[status]??status}</p>}
    {!!additionalFields.length&&<dl className="relation-field-values">{additionalFields.map(field=><div key={field.id}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>}
    <h3>来源与定位</h3>
    {!sourceIds.size&&<p className="help">这条关系暂无来源引用。</p>}
    {!!sourceIds.size&&<ul>{[...sourceIds].map(id=>{
      const source=snapshot.sources.get(id);
      const url=source?.url??source?.uri;
      return <li key={id}>{typeof url==='string'&&/^https?:\/\//i.test(url)
        ?<a href={url} target="_blank" rel="noreferrer">{sourceName(id)}</a>
        :sourceName(id)}
        {typeof source?.archive_id==='string'&&<div className="help">{source.archive_id}</div>}
        {typeof source?.note==='string'&&<div className="help">{source.note}</div>}
      </li>;
    })}</ul>}
    {[...locators].map(locator=><p key={locator} className="help" aria-label="关系证据定位">{locator}</p>)}
    {onEdit&&<button className="zoom-chip" onClick={onEdit}>编辑该关系</button>}
  </section>;
}
