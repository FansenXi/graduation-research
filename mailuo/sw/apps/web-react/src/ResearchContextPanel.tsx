import {useState} from 'react';
import {parseResearchContextDocuments,type ContextProjectionState,type ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import {contextReferences,updateView,type Workspace} from './workspace';
import type {Position} from '../../../packages/layout-engine/src/index.js';

type Props={
  workspace:Workspace;
  document?:ResearchContextDocument;
  state?:ContextProjectionState;
  onChoose:(id:string)=>void;
  onSave:(documents:ResearchContextDocument[])=>Promise<void>;
  onFocus:(id:string)=>void;
  onExplore:(id:string,activity:boolean)=>void;
  onExploreSection:(id:string)=>void;
  scopedSectionId?:string;
  selectedId:string;
  onFollowSectionRecord:(sectionId:string,recordId?:string)=>void;
  onReturnSection?:()=>void;
  onClearSection:()=>void;
  onViewChange:()=>void;
};

type ContextLayout={algorithm:string;positions:Record<string,Position>;fixed:Record<string,Position>};

export function ResearchContextPanel({workspace,document,state,onChoose,onSave,onFocus,onExplore,onExploreSection,scopedSectionId,selectedId,onFollowSectionRecord,onReturnSection,onClearSection,onViewChange}:Props){
  const [draft,setDraft]=useState('');
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const [structured,setStructured]=useState<ResearchContextDocument>();
  const [past,setPast]=useState<ResearchContextDocument[][]>([]);
  const [future,setFuture]=useState<ResearchContextDocument[][]>([]);
  const documents=workspace.contexts??[];
  const snapshot=workspace.editor.snapshot;
  const [busy,setBusy]=useState(false);
  const layouts=(workspace.view.contextLayouts??{}) as Record<string,ContextLayout>;
  const layout=document?layouts[document.context.id]:undefined;
  const members=document?.memberships.filter(member=>member.status!=='rejected'&&member.subject.kind!=='claim')??[];
  const selectedSections=new Set(members.filter(member=>member.subject.id===selectedId).map(member=>member.sectionId));
  const sharedSections=scopedSectionId&&selectedSections.has(scopedSectionId)
    ?document?.sections.filter(section=>section.id!==scopedSectionId&&selectedSections.has(section.id))??[]:[];
  const relationLinks=[];
  const legacyRelationLabels:Record<string,string>={'history.rel.associated_with':'参与活动','history.rel.documented_by':'文献记载'};
  if(document&&scopedSectionId&&selectedSections.has(scopedSectionId)){
    const seen=new Set<string>();
    for(const relation of snapshot.relations.values()){
      if(relation.fields.status==='rejected')continue;
      const ids=new Set(Object.values(relation.roles).flat());
      if(!ids.has(selectedId))continue;
      const type=workspace.editor.schema.getRelationType(relation.typeId);
      for(const member of members){
        const recordId=member.subject.id;
        if(member.sectionId===scopedSectionId||recordId===selectedId||!ids.has(recordId))continue;
        const record=snapshot.records.get(recordId);
        const section=document.sections.find(section=>section.id===member.sectionId);
        if(!record||!section)continue;
        const key=JSON.stringify([relation.id,section.id,recordId]);
        if(seen.has(key))continue;
        seen.add(key);
        relationLinks.push({key,recordId,sectionId:section.id,
          label:(type?.label??legacyRelationLabels[relation.typeId]??'关联记录')+' → '+String(record.fields.name??record.id)+' · '+section.label});
      }
    }
  }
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
    setError('');setDraft('');setStructured(empty);
  }
  function addMember(sectionId:string,recordId:string){
    if(!structured||!recordId)return;
    const section=structured.sections.find(item=>item.id===sectionId);
    if(!section||structured.memberships.some(item=>item.sectionId===sectionId&&item.subject.id===recordId))return;
    const id='membership:'+crypto.randomUUID();
    const order=Math.max(-1,...structured.memberships.filter(item=>item.sectionId===sectionId).map(item=>item.order))+1;
    const kind=structured.context.activityRecordIds.includes(recordId)?'activity':'record';
    setStructured({...structured,
      sections:structured.sections.map(item=>item.id===sectionId?{...item,membershipIds:[...item.membershipIds,id]}:item),
      memberships:[...structured.memberships,{
        id,contextId:structured.context.id,sectionId,subject:{kind,id:recordId},role:'专题成员',
        reason:'研究者添加，待核查在研究单元中的作用。',order,status:'proposed',provenance:[{kind:'editorial',note:'研究者在专题编辑器中添加。'}],
        addedBy:structured.context.author,addedAt:new Date().toISOString(),
      }],
    });
  }
  function setContextActivity(recordId:string,enabled:boolean){
    if(!structured||!snapshot.records.has(recordId))return;
    const activityRecordIds=new Set(structured.context.activityRecordIds);
    if(enabled)activityRecordIds.add(recordId);
    else activityRecordIds.delete(recordId);
    setStructured({...structured,
      context:{...structured.context,activityRecordIds:[...activityRecordIds]},
      memberships:structured.memberships.map(member=>member.subject.kind!=='claim'&&member.subject.id===recordId
        ?{...member,subject:{id:recordId,kind:enabled?'activity':'record'}}:member),
    });
  }
  function moveMembership(membershipId:string,sectionId:string){
    if(!structured)return;
    const member=structured.memberships.find(item=>item.id===membershipId);
    if(!member||member.sectionId===sectionId||!structured.sections.some(section=>section.id===sectionId))return;
    const order=Math.max(-1,...structured.memberships.filter(item=>item.sectionId===sectionId).map(item=>item.order))+1;
    setStructured({...structured,
      memberships:structured.memberships.map(item=>item.id===membershipId?{...item,sectionId,order}:item),
      sections:structured.sections.map(section=>{
        if(section.id===member.sectionId)return {...section,membershipIds:section.membershipIds.filter(id=>id!==membershipId)};
        if(section.id===sectionId)return {...section,membershipIds:[...section.membershipIds,membershipId]};
        return section;
      }),
      episodes:structured.episodes?.map(episode=>episode.membershipIds.includes(membershipId)
        ?{...episode,membershipIds:episode.membershipIds.filter(id=>id!==membershipId)}:episode),
      paths:structured.paths.map(path=>({...path,steps:path.steps.map(step=>
        step.membershipId===membershipId&&step.sectionId===member.sectionId?{...step,sectionId}:step)})),
    });
  }
  function editMembershipRelations(membershipId:string,relationIds:string[]){
    if(!structured)return;
    setStructured({...structured,memberships:structured.memberships.map(member=>{
      if(member.id!==membershipId)return member;
      const provenance=member.provenance.filter(ref=>ref.kind!=='relation'||!ref.id||relationIds.includes(ref.id));
      for(const id of relationIds)if(!provenance.some(ref=>ref.kind==='relation'&&ref.id===id)){
        provenance.push({kind:'relation',id});
      }
      if(!provenance.length)provenance.push({kind:'editorial',note:'研究者在专题编辑器中调整。'});
      return {...member,provenance};
    })});
  }
  function updateSectionAnchors(sectionId:string,macroIds:string[]){
    if(!structured)return;
    const isEditable=(anchor:ResearchContextDocument['anchors'][number])=>
      anchor.subject.kind==='section'&&anchor.subject.id===sectionId&&anchor.basis==='view_navigation';
    const retained=structured.anchors.filter(anchor=>!isEditable(anchor)||macroIds.includes(anchor.macroRecordId));
    const added=macroIds.filter(id=>!retained.some(anchor=>isEditable(anchor)&&anchor.macroRecordId===id))
      .map(macroRecordId=>({
        id:'anchor:'+crypto.randomUUID(),contextId:structured.context.id,subject:{kind:'section' as const,id:sectionId},
        macroRecordId,basis:'view_navigation' as const,status:'draft' as const,weight:1,
        provenance:[{kind:'editorial' as const,note:'研究者在专题编辑器中设置导航关联。'}],
      }));
    const anchors=[...retained,...added];
    setStructured({...structured,context:{...structured.context,anchorIds:anchors.map(anchor=>anchor.id)},anchors});
  }
  function stepMember(resource:ResearchContextDocument,step:ResearchContextDocument['paths'][number]['steps'][number]){
    const available=resource.memberships.filter(member=>member.status!=='rejected'&&member.subject.kind!=='claim'&&snapshot.records.has(member.subject.id));
    if(step.membershipId)return available.find(member=>member.id===step.membershipId);
    if(!step.sectionId)return;
    const section=resource.sections.find(item=>item.id===step.sectionId);
    const members=(section?.membershipIds??[]).map(id=>available.find(member=>member.id===id)).filter(member=>member!==undefined);
    return members.find(member=>member.subject.kind==='activity'||resource.context.activityRecordIds.includes(member.subject.id))??members[0];
  }
  function describeStep(resource:ResearchContextDocument,step:ResearchContextDocument['paths'][number]['steps'][number]){
    const member=resource.memberships.find(item=>item.id===step.membershipId);
    const record=member&&snapshot.records.get(member.subject.id);
    const section=resource.sections.find(item=>item.id===step.sectionId);
    return [section?.label,record&&String(record.fields.name??record.id),step.note].filter(Boolean).join(' · ');
  }

  function updatePathSteps(pathId:string,steps:ResearchContextDocument['paths'][number]['steps']){
    if(!structured)return;
    setStructured({...structured,paths:structured.paths.map(path=>path.id===pathId?{...path,steps}:path)});
  }
  async function save(version?:ResearchContextDocument){
    if(saving)return;
    setSaving(true);
    try{
      const source=version??structured;
      const candidate=source?structuredClone(source):JSON.parse(draft) as ResearchContextDocument;
      const previous=documents.find(item=>item.context.id===candidate.context.id);
      const now=new Date().toISOString();
      const savedVersions=(workspace.contextVersions??[]).filter(item=>item.context.id===candidate.context.id);
      const revision=Math.max(previous?.context.version??0,...savedVersions.map(item=>item.context.version))+1;
      const priorRevision=[previous,...savedVersions].filter(item=>item!==undefined)
        .sort((a,b)=>b.context.version-a.context.version)[0];
      Object.assign(candidate.context,{version:revision,updatedAt:now,createdAt:previous?.context.createdAt??now,
        revisionHistory:[...(priorRevision?.context.revisionHistory??[]),{revision,author:candidate.context.author,at:now,summary:version?'从版本 '+version.context.version+' 恢复':'编辑研究语境',ops:1}]});
      const next=previous?documents.map(item=>item===previous?candidate:item):[...documents,candidate];
      await onSave(parseResearchContextDocuments(next,contextReferences(snapshot)));
      setPast([...past,documents]);setFuture([]);onChoose(candidate.context.id);setDraft('');setStructured(undefined);setError('');
    }catch(e){setError(String(e));}finally{setSaving(false);}
  }
  async function restore(direction:'undo'|'redo'){
    if(saving)return;
    const from=direction==='undo'?past:future;
    const target=from.at(-1);
    if(!target)return;
    setSaving(true);
    try{
      await onSave(parseResearchContextDocuments(target,contextReferences(snapshot)));
      if(direction==='undo'){setPast(from.slice(0,-1));setFuture([...future,documents]);}
      else{setFuture(from.slice(0,-1));setPast([...past,documents]);}
      if(!target.some(item=>item.context.id===document?.context.id))onChoose('');
      setDraft('');setStructured(undefined);setError('');
    }catch(e){setError(String(e));}finally{setSaving(false);}
  }

  return <div className="form">
    <label className="field">专题<select aria-label="专题" value={document?.context.id??''} onChange={event=>{onChoose(event.target.value);setDraft('');setStructured(undefined);}}>
      <option value="">公共骨架</option>
      {documents.map(item=><option key={item.context.id} value={item.context.id}>{item.context.label}</option>)}
    </select></label>
    <button onClick={createDraft}>新建专题</button>{document&&<>
      <button onClick={()=>{setDraft('');setStructured(structuredClone(document));}}>编辑专题</button>
      <button onClick={()=>{setStructured(undefined);setDraft(JSON.stringify(document,null,2));}}>编辑专题 JSON</button></>}
    <button disabled={!past.length} onClick={()=>restore('undo')}>撤销专题编辑</button>
    <button disabled={!future.length} onClick={()=>restore('redo')}>重做专题编辑</button>
    {structured&&<fieldset>
      <legend>专题组织</legend>
      <label className="field">专题名称<input value={structured.context.label} onChange={event=>
        setStructured({...structured,context:{...structured.context,label:event.target.value}})}/></label>
      <label className="field">专题范围<textarea value={structured.context.description??''} onChange={event=>
        setStructured({...structured,context:{...structured.context,description:event.target.value}})}/></label>
      <label className="field">宏观锚点（至少两项）<select multiple value={structured.context.macroAnchorIds} onChange={event=>
        setStructured({...structured,context:{...structured.context,macroAnchorIds:Array.from(event.target.selectedOptions,option=>option.value)}})}>
        {[...snapshot.records.values()].filter(record=>{
          const policy=workspace.view.semanticProjection as {overviewTiers?:string[];granularityField?:string}|undefined;
          return structured.context.macroAnchorIds.includes(record.id)||
            policy?.overviewTiers?.includes(String(record.fields[policy.granularityField??'']));
        }).map(record=><option key={record.id} value={record.id}>{String(record.fields.name??record.id)}</option>)}
      </select></label>
      <label className="field">专题来源<select multiple value={structured.context.sourceIds} onChange={event=>
        setStructured({...structured,context:{...structured.context,sourceIds:Array.from(event.target.selectedOptions,option=>option.value)}})}>
        {[...snapshot.sources.values()].map(source=><option key={source.id} value={source.id}>{String(source.title??source.id)}</option>)}
      </select></label>
      {structured.sections.map((section,index)=><div key={section.id}>
        <label className="field">研究单元 {index+1}<input value={section.label} onChange={event=>
          setStructured({...structured,sections:structured.sections.map(item=>item.id===section.id?{...item,label:event.target.value}:item)})}/></label>
        <label className="field">研究单元 {index+1} 的成员<select value="" onChange={event=>addMember(section.id,event.target.value)}>
          <option value="">引用现有记录</option>
          {[...snapshot.records.values()].filter(record=>!structured.memberships.some(item=>item.sectionId===section.id&&item.subject.id===record.id))
            .map(record=><option key={record.id} value={record.id}>{String(record.fields.name??record.id)}</option>)}
        </select></label>
        <label className="field">研究单元 {index+1} 的返回区域<select multiple
          value={structured.anchors.filter(anchor=>anchor.subject.kind==='section'&&anchor.subject.id===section.id&&anchor.basis==='view_navigation').map(anchor=>anchor.macroRecordId)}
          onChange={event=>updateSectionAnchors(section.id,Array.from(event.target.selectedOptions,option=>option.value))}>
          {structured.context.macroAnchorIds.map(id=><option key={id} value={id}>{String(snapshot.records.get(id)?.fields.name??id)}</option>)}
        </select></label>
        <ul>{structured.memberships.filter(item=>item.sectionId===section.id).map(item=>
          <li key={item.id}><span>{String(snapshot.records.get(item.subject.id)?.fields.name??item.subject.id)} · {item.role}</span>
            {item.subject.kind!=='claim'&&<label className="help">
              <input type="checkbox" aria-label={`作为研究活动 · ${String(snapshot.records.get(item.subject.id)?.fields.name??item.subject.id)}`}
                checked={structured.context.activityRecordIds.includes(item.subject.id)||item.subject.kind==='activity'}
                onChange={event=>setContextActivity(item.subject.id,event.target.checked)}/>
              在活动尺度显示
            </label>}
            {structured.sections.length>1&&<label className="field">所属研究单元
              <select aria-label={`所属研究单元 · ${String(snapshot.records.get(item.subject.id)?.fields.name??item.subject.id)}`}
                value={section.id} onChange={event=>moveMembership(item.id,event.target.value)}>
                {structured.sections.filter(target=>target.id===section.id||!structured.memberships.some(member=>
                  member.sectionId===target.id&&member.subject.kind===item.subject.kind&&member.subject.id===item.subject.id))
                  .map(target=><option key={target.id} value={target.id}>{target.label}</option>)}
              </select>
              {structured.episodes?.some(episode=>episode.membershipIds.includes(item.id))&&
                <small>移动后，此成员将离开原研究片段。</small>}
            </label>}
            <label className="field">关系引用 · {String(snapshot.records.get(item.subject.id)?.fields.name??item.subject.id)}
              <select multiple aria-label={`关系引用 · ${String(snapshot.records.get(item.subject.id)?.fields.name??item.subject.id)}`}
                value={item.provenance.filter(ref=>ref.kind==='relation'&&ref.id).map(ref=>ref.id!)}
                onChange={event=>editMembershipRelations(item.id,Array.from(event.target.selectedOptions,option=>option.value))}>
                {[...snapshot.relations.values()].filter(relation=>
                  Object.values(relation.roles).some(ids=>ids.includes(item.subject.id))||
                  item.provenance.some(ref=>ref.kind==='relation'&&ref.id===relation.id)).map(relation=>
                    <option key={relation.id} value={relation.id}>{String(relation.fields.description??relation.typeId)} · {relation.id}</option>)}
              </select>
            </label>
          </li>)}</ul>
      </div>)}
      <button onClick={()=>{
        const id='section:'+crypto.randomUUID();
        const order=Math.max(-1,...structured.sections.map(section=>section.order))+1;
        setStructured({...structured,context:{...structured.context,sectionIds:[...structured.context.sectionIds,id]},
          sections:[...structured.sections,{id,contextId:structured.context.id,label:'新研究单元',order,membershipIds:[]}]});
      }}>添加研究单元</button>
      {structured.paths.map(path=><fieldset key={path.id}>
        <legend>{path.label}</legend>
        <label className="field">路径名称<input value={path.label} onChange={event=>
          setStructured({...structured,paths:structured.paths.map(item=>item.id===path.id?{...item,label:event.target.value}:item)})}/></label>
        <ol>{path.steps.map((step,index)=><li key={index}>
          {describeStep(structured,step)}
          <button aria-label={`上移阅读步骤 ${index+1}`} disabled={index===0} onClick={()=>{
            const steps=[...path.steps];
            [steps[index-1],steps[index]]=[steps[index]!,steps[index-1]!];
            updatePathSteps(path.id,steps);
          }}>上移</button>
          <button aria-label={`移除阅读步骤 ${index+1}`} onClick={()=>
            updatePathSteps(path.id,path.steps.filter((_,stepIndex)=>stepIndex!==index))}>移除</button>
        </li>)}</ol>
        <label className="field">添加阅读单元<select value="" onChange={event=>{
          if(event.target.value)updatePathSteps(path.id,[...path.steps,{sectionId:event.target.value}]);
        }}>
          <option value="">选择研究单元</option>
          {structured.sections.map(section=><option key={section.id} value={section.id}>{section.label}</option>)}
        </select></label>
      </fieldset>)}
      <button onClick={()=>{
        const id='path:'+crypto.randomUUID();
        const order=Math.max(-1,...structured.paths.map(path=>path.order))+1;
        setStructured({...structured,context:{...structured.context,pathIds:[...structured.context.pathIds,id]},
          paths:[...structured.paths,{id,contextId:structured.context.id,label:'新阅读路径',order,steps:[],
            provenance:[{kind:'editorial',note:'研究者在专题编辑器中创建。'}]}]});
      }}>添加阅读路径</button>
      <button onClick={()=>{setDraft(JSON.stringify(structured,null,2));setStructured(undefined);}}>编辑高级引用</button>
      <button className="primary" disabled={saving} onClick={()=>void save()}>保存专题</button>
      <button onClick={()=>{setStructured(undefined);setError('');}}>取消</button>
    </fieldset>}
    {draft&&<><label className="field">专题资源<textarea rows={20} spellCheck={false} value={draft} onChange={event=>setDraft(event.target.value)}/></label>
      <button className="primary" disabled={saving} onClick={()=>void save()}>保存专题</button><button onClick={()=>{setDraft('');setStructured(undefined);setError('');}}>取消</button></>}
    {error&&<p role="alert">{error}</p>}
    {document&&<><p className="help">版本 {document.context.version} · {document.context.author}</p>
      {!draft&&!structured&&<details><summary>专题版本</summary>
        {(workspace.contextVersions??[]).filter(item=>item.context.id===document.context.id&&item.context.version!==document.context.version)
          .sort((a,b)=>b.context.version-a.context.version).map(item=><div key={item.context.version}>
            <span>版本 {item.context.version} · {item.context.label}</span>{' '}
            <button disabled={saving} onClick={()=>void save(item)}>恢复版本 {item.context.version} 为新版本</button>
          </div>)}
      </details>}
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
      {[...document.paths].sort((a,b)=>a.order-b.order).map(path=><details key={path.id}><summary>{path.label}</summary>
        <ol>{path.steps.map((step,index)=>{
          const member=stepMember(document,step);
          const title=describeStep(document,step);
          return <li key={index}>{member?<button onClick={()=>onExplore(member.subject.id,
            member.subject.kind==='activity'||document.context.activityRecordIds.includes(member.subject.id))}>{title}</button>:title}</li>;
        })}</ol>
      </details>)}
      {document.context.coverageGaps?.map(gap=><p className="help" key={gap}>{gap}</p>)}
      {scopedSectionId&&<button onClick={onClearSection}>显示整个专题</button>}
      {onReturnSection&&<button onClick={onReturnSection}>返回上一研究单元</button>}
      {sharedSections.length>0&&<div aria-label="当前对象的其他研究单元">
        {sharedSections.map(section=><button key={section.id} onClick={()=>onFollowSectionRecord(section.id)}>也见于「{section.label}」</button>)}
      </div>}
      {relationLinks.length>0&&<div className="context-relation-links" aria-label="沿关系查看其他研究单元">
        {relationLinks.map(link=><button key={link.key} onClick={()=>onFollowSectionRecord(link.sectionId,link.recordId)}>{link.label}</button>)}
      </div>}
      {state?.sections.map(section=><section key={section.id}><h3>{section.label}</h3>
        <button aria-pressed={section.id===scopedSectionId} onClick={()=>onExploreSection(section.id)}>查看「{section.label}」</button>
        {document.episodes?.filter(episode=>episode.sectionId===section.id).map(episode=><p className="help" key={episode.id}>{episode.question}</p>)}
        {section.membershipIds.map(id=>{
          const member=document.memberships.find(item=>item.id===id);
          const record=member&&snapshot.records.get(member.subject.id);
          return record&&<button key={id} title={member.reason} aria-pressed={record.id===selectedId} onClick={()=>onFocus(record.id)}>{String(record.fields.name??record.id)}</button>;
        })}
      </section>)}
      {state?.claims.map(claim=><section key={claim.id}><p>{claim.statement}</p><p className="help">{claim.reviewStatus}</p>
        {claim.evidence.note&&<p className="help" aria-label="证据定位">{claim.evidence.note}</p>}
        {claim.evidence.relationIds.length>0&&<details>
          <summary>关联关系</summary>
          <ul>{claim.evidence.relationIds.map(id=>{
            const relation=snapshot.relations.get(id);
            if(!relation)return null;
            const type=workspace.editor.schema.getRelationType(relation.typeId);
            return <li key={id}>
              <span>{type?.label??relation.typeId}</span>
              <dl>{Object.entries(relation.roles).map(([role,ids])=><div key={role}>
                <dt>{role}</dt><dd>{ids.map(recordId=>String(snapshot.records.get(recordId)?.fields.name??recordId)).join('、')}</dd>
              </div>)}</dl>
            </li>;
          })}</ul>
        </details>}
        {claim.evidence.sourceIds.map(id=>{
          const source=snapshot.sources.get(id), url=source?.url??source?.uri;
          return typeof url==='string'&&/^https?:\/\//i.test(url)?<p key={id}><a href={url} target="_blank" rel="noreferrer">{String(source?.title??id)}</a></p>:<p key={id}>{String(source?.title??id)}</p>;
        })}</section>)}
    </>}
  </div>;
}
