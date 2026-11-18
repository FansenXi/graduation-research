import {useState} from 'react';
import {parseResearchContextDocuments,type ContextProjectionState,type ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import {contextReferences,updateView,type Workspace} from './workspace';
import type {Position} from '../../../packages/layout-engine/src/index.js';

type Props={
  workspace:Workspace;
  document?:ResearchContextDocument;
  state?:ContextProjectionState;
  onChoose:(id:string)=>void;
  onSave:(documents:ResearchContextDocument[])=>void;
  onFocus:(id:string)=>void;
  onViewChange:()=>void;
};

type ContextLayout={algorithm:string;positions:Record<string,Position>;fixed:Record<string,Position>};

export function ResearchContextPanel({workspace,document,state,onChoose,onSave,onFocus,onViewChange}:Props){
  const [draft,setDraft]=useState('');
  const [error,setError]=useState('');
  const [past,setPast]=useState<ResearchContextDocument[][]>([]);
  const [future,setFuture]=useState<ResearchContextDocument[][]>([]);
  const documents=workspace.contexts??[];
  const snapshot=workspace.editor.snapshot;
  const [busy,setBusy]=useState(false);
  const layouts=(workspace.view.contextLayouts??{}) as Record<string,ContextLayout>;
  const layout=document?layouts[document.context.id]:undefined;
  const members=document?.memberships.filter(member=>member.status!=='rejected'&&member.subject.kind!=='claim')??[];
  const [pinId,setPinId]=useState('');
  const [pinX,setPinX]=useState('');
  const [pinY,setPinY]=useState('');

  function saveLayout(next:ContextLayout){
    if(!document)return;
    updateView(workspace,[{type:'view.setting',key:'contextLayouts',value:{...layouts,[document.context.id]:next}}]);
    onViewChange();
  }
  async function arrange(){
    if(!document)return;
    setBusy(true);setError('');
    try{
      const {layeredLayout}=await import('../../../packages/layout-engine/src/local-layout.js');
      const semantic=workspace.view.semanticProjection as {overviewTiers:string[];granularityField:string};
      const nodes=[...new Set(members.map(member=>member.subject.id))].filter(id=>
        !semantic.overviewTiers.includes(String(snapshot.records.get(id)?.fields[semantic.granularityField])));
      const ids=new Set(nodes);
      const edges=[...snapshot.relations.values()].flatMap(relation=>{
        const from=relation.roles.source?.[0],to=relation.roles.target?.[0];
        return from&&to&&ids.has(from)&&ids.has(to)?[{source:from,target:to}]:[];
      });
      const anchors=document.context.macroAnchorIds.map(id=>workspace.view.positions[id]).filter((point):point is Position=>!!point);
      const center=anchors.reduce((point,next)=>({x:point.x+next.x/anchors.length,y:point.y+next.y/anchors.length}),{x:0,y:0});
      const fixed=layout?.fixed??{};
      const result=await layeredLayout.layout({nodes,edges,constraints:[
        {kind:'preference',position:center},
        ...Object.entries(fixed).filter(([id])=>ids.has(id)).map(([id,position])=>({kind:'fixed' as const,id,position})),
      ]});
      if(result.conflicts.length)throw Error(result.conflicts.join('；'));
      saveLayout({algorithm:layeredLayout.id,positions:result.positions,fixed});
    }catch(e){setError(String(e));}finally{setBusy(false);}
  }
  function pin(){
    const x=Number(pinX),y=Number(pinY);
    if(!pinId||!pinX.trim()||!pinY.trim()||!Number.isFinite(x)||!Number.isFinite(y)){setError('请选择记录并填写有效坐标');return;}
    saveLayout({algorithm:layout?.algorithm??'authored',positions:{...layout?.positions,[pinId]:{x,y}},fixed:{...layout?.fixed,[pinId]:{x,y}}});
  }

  function createDraft(){
    const id='context:'+crypto.randomUUID(), now=new Date().toISOString();
    const empty:ResearchContextDocument={
      format:'mailuo-research-context',formatVersion:'0.1',
      context:{id,typeId:'research.context',label:'新研究语境',focusRecordIds:[],activityRecordIds:[],claimIds:[],sourceIds:[],
        sectionIds:[],pathIds:[],anchorIds:[],viewIds:[],macroAnchorIds:[],status:'draft',author:'本地研究者',version:1,createdAt:now,updatedAt:now,revisionHistory:[]},
      sections:[],memberships:[],claims:[],anchors:[],paths:[],views:[],
    };
    setError('');setDraft(JSON.stringify(empty,null,2));
  }
  function save(){
    try{
      const candidate=JSON.parse(draft) as ResearchContextDocument;
      const previous=documents.find(item=>item.context.id===candidate.context.id);
      const now=new Date().toISOString();
      const revision=(previous?.context.version??0)+1;
      Object.assign(candidate.context,{version:revision,updatedAt:now,createdAt:previous?.context.createdAt??now,
        revisionHistory:[...(previous?.context.revisionHistory??[]),{revision,author:candidate.context.author,at:now,summary:'编辑研究语境',ops:1}]});
      const next=previous?documents.map(item=>item===previous?candidate:item):[...documents,candidate];
      onSave(parseResearchContextDocuments(next,contextReferences(snapshot)));
      setPast([...past,documents]);setFuture([]);onChoose(candidate.context.id);setDraft('');setError('');
    }catch(e){setError(String(e));}
  }
  function restore(direction:'undo'|'redo'){
    const from=direction==='undo'?past:future;
    const target=from.at(-1);
    if(!target)return;
    try{
      onSave(parseResearchContextDocuments(target,contextReferences(snapshot)));
      if(direction==='undo'){setPast(from.slice(0,-1));setFuture([...future,documents]);}
      else{setFuture(from.slice(0,-1));setPast([...past,documents]);}
      if(!target.some(item=>item.context.id===document?.context.id))onChoose('');
      setDraft('');setError('');
    }catch(e){setError(String(e));}
  }

  return <div className="form">
    <label className="field">专题<select aria-label="专题" value={document?.context.id??''} onChange={event=>{onChoose(event.target.value);setDraft('');}}>
      <option value="">公共骨架</option>
      {documents.map(item=><option key={item.context.id} value={item.context.id}>{item.context.label}</option>)}
    </select></label>
    <button onClick={createDraft}>新建专题</button>{document&&<button onClick={()=>setDraft(JSON.stringify(document,null,2))}>编辑专题 JSON</button>}
    <button disabled={!past.length} onClick={()=>restore('undo')}>撤销专题编辑</button>
    <button disabled={!future.length} onClick={()=>restore('redo')}>重做专题编辑</button>
    {draft&&<><label className="field">专题资源<textarea rows={20} spellCheck={false} value={draft} onChange={event=>setDraft(event.target.value)}/></label>
      <button className="primary" onClick={save}>保存专题</button><button onClick={()=>{setDraft('');setError('');}}>取消</button></>}
    {error&&<p role="alert">{error}</p>}
    {document&&<><p className="help">版本 {document.context.version} · {document.context.author}</p>
      <details><summary>专题布局</summary>
        <button disabled={busy} onClick={arrange}>应用 ELK 局部分层布局</button>
        <button disabled={busy||!layout} onClick={()=>saveLayout({algorithm:'existing',positions:layout?.fixed??{},fixed:layout?.fixed??{}})}>使用原布局</button>
        <label className="field">固定位置记录<select value={pinId} onChange={e=>setPinId(e.target.value)}>
          <option value="">选择细节记录</option>
          {[...new Set(members.map(member=>member.subject.id))].map(id=><option key={id} value={id}>{String(snapshot.records.get(id)?.fields.name??id)}</option>)}
        </select></label>
        <label className="field">X<input type="number" value={pinX} onChange={e=>setPinX(e.target.value)}/></label>
        <label className="field">Y<input type="number" value={pinY} onChange={e=>setPinY(e.target.value)}/></label>
        <button disabled={busy} onClick={pin}>保存固定位置</button>
      </details>
      {document.context.coverageGaps?.map(gap=><p className="help" key={gap}>{gap}</p>)}
      {state?.sections.map(section=><section key={section.id}><h3>{section.label}</h3>
        {document.episodes?.filter(episode=>episode.sectionId===section.id).map(episode=><p className="help" key={episode.id}>{episode.question}</p>)}
        {section.membershipIds.map(id=>{
          const member=document.memberships.find(item=>item.id===id);
          const record=member&&snapshot.records.get(member.subject.id);
          return record&&<button key={id} title={member.reason} onClick={()=>onFocus(record.id)}>{String(record.fields.name??record.id)}</button>;
        })}
      </section>)}
      {state?.claims.map(claim=><section key={claim.id}><p>{claim.statement}</p><p className="help">{claim.reviewStatus}</p>
        {claim.evidence.sourceIds.map(id=>{
          const source=snapshot.sources.get(id), url=source?.url??source?.uri;
          return typeof url==='string'&&/^https?:\/\//i.test(url)?<p key={id}><a href={url} target="_blank" rel="noreferrer">{String(source?.title??id)}</a></p>:<p key={id}>{String(source?.title??id)}</p>;
        })}</section>)}
    </>}
  </div>;
}
