import {useLayoutEffect,useRef} from 'react';
import type {GraphSnapshot,RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import type {ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import type {AuthoredReadingRoute} from '../../../packages/view-engine/src/authored-reading-routes.js';
import {CitationEvidence,type CitationEvidenceSnapshot} from './CitationEvidence';
import {SemanticDetails} from './RelationDetails';
import type {PresentationConfig} from './presentation';
import './reading-connection.css';

interface ReadingConnectionProps {
  route:AuthoredReadingRoute;
  originId:string;
  origin:string;
  destination:string;
  snapshot:GraphSnapshot;
  types:RelationTypeDefinition[];
  contexts:ResearchContextDocument[];
  presentation:PresentationConfig;
  citations?:CitationEvidenceSnapshot;
  citationError?:boolean;
  roleName:(relationId:string,role:string)=>string;
  recordName:(id:string)=>string;
  sourceName:(id:string)=>string;
  onBack:()=>void;
  onTravel:()=>void;
  onFocus:(id:string)=>void;
}

/**
 * The authored transition is the only travel action. Evidence describes
 * co-participation, including all roles of a multi-party relation. It does
 * not imply a causal direction or a separate path to every participant.
 */
export function ReadingConnection({route,originId,origin,destination,snapshot,types,contexts,presentation,
  citations,citationError,roleName,recordName,sourceName,onBack,onTravel,onFocus}:ReadingConnectionProps){
  const panel=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const dock=panel.current?.closest('.properties-dock');
    if(dock)dock.scrollTop=0;
    panel.current?.focus({preventScroll:true});
  },[originId,route.node.id,route.direction]);

  const targetId=route.node.entityId;
  // Two displays of one record can form a route too. All of that record's
  // relations would pass a naïve "contains both endpoints" check in this case.
  const relations=originId===targetId?[]:[...new Set(route.evidence?.map(item=>item.relationId))].flatMap(id=>{
    const relation=snapshot.relations.get(id);
    if(!relation)return [];
    const participants=Object.values(relation.roles).flat();
    return participants.includes(originId)&&participants.includes(targetId)?[relation]:[];
  });
  const allCitations=[...citations?.citations.values()??[]];
  function inspectParticipant(id:string){
    if(id===originId)onBack();
    else if(id===targetId)onTravel();
    else onFocus(id);
  }
  return <section className="reading-connection" aria-label="阅读路线" tabIndex={-1} ref={panel}
    onKeyDown={event=>{
      if(event.key!=='Escape'||event.nativeEvent.isComposing)return;
      event.stopPropagation();onBack();
    }}>
    <button type="button" className="reading-connection__back" aria-label="返回记录" aria-description={origin} title={origin} onClick={onBack}>
      <span aria-hidden="true">←</span><span>{origin}</span>
    </button>
    <button type="button" className="reading-connection__target" aria-label={`前往 ${route.layer.name} · ${destination}`}
      aria-description={route.direction==='enter'?'深入':'上溯'} onClick={onTravel}>
      <span><span aria-hidden="true">{route.direction==='enter'?'↓':'↑'}</span> {route.layer.name}</span>
      <strong>{destination}</strong>
      <span aria-hidden="true">›</span>
    </button>
    {originId===targetId?<p className="reading-connection__empty">同一记录的另一处显示</p>:
      !relations.length&&<p className="reading-connection__empty">未收录两者的共同关系</p>}
    {relations.map(relation=>{
      const references=allCitations.flatMap(c=>c.target.kind==='relation'&&c.target.id===relation.id?
        [{sourceId:c.locator.sourceId,semanticId:'semanticId' in c.target&&typeof c.target.semanticId==='string'?c.target.semanticId:undefined}]:[]);
      return <article className="reading-connection__relation" key={relation.id}>
        <SemanticDetails relation={relation} type={types.find(type=>type.id===relation.typeId)}
          snapshot={snapshot} contexts={contexts} presentation={presentation} types={types}
          citations={references} recordName={recordName} sourceName={sourceName}
          roleName={role=>roleName(relation.id,role)} onFocus={inspectParticipant}/>
        {citations&&references.length>0&&<CitationEvidence relation={relation} snapshot={citations} sourceTitle={sourceName}/>}
      </article>;
    })}
    {citationError&&relations.length>0&&<p role="status">当前工作区的引文资源无法读取</p>}
  </section>;
}
