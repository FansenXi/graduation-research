import {projectEditFailureMessage} from './project-service';
import type {LiveContextPin} from './live-context-pin';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {parseResearchContextDocuments,type ContextProjectionState,type ContextView,type ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import {contextReferences,type Workspace,type WorkspaceViewEdit} from './workspace';
import type {Position} from '../../../packages/layout-engine/src/index.js';
import type {SourceEntity} from '../../../packages/core-model/src/index.js';
import type {ReferenceOption} from './ReferenceSelect';
import {isSubmitEnter} from './keyboard-submit';
import type {RestoreContextVersionOperation,ContextRestoreMappingGroup} from '../../../packages/workspace-commands/src/index.js';
import {describeFusionRecord} from '../../../packages/workspace-commands/src/index.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/index.js';
import {isContextRestoreConflict} from './context-restore-conflict';
import {changedInputPaths,type EntityInputChannel,type LiveInputReceipt} from './live-input-coordinator';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';

type Props={
  workspace:Workspace;
  document?:ResearchContextDocument;
  state?:ContextProjectionState;
  recordName:(id:string)=>string;
  sourceOptions:readonly ReferenceOption[];
  relationOptions:readonly ReferenceOption[];
  onChoose:(id:string)=>void;
  pendingContextId?:string;
  activeViewId?:string;
  onChooseView?:(id:string)=>void;
  onSave:(documents:ResearchContextDocument[])=>Promise<void>;
  onPreviewRestore?:(contextId:string,version:number)=>Promise<{operation:RestoreContextVersionOperation;mappingGroups:ContextRestoreMappingGroup[]}>;
  onRefreshRestore?:(contextId:string,version:number)=>Promise<{operation:RestoreContextVersionOperation;mappingGroups:ContextRestoreMappingGroup[]}>;
  onConfirmRestore?:(operation:RestoreContextVersionOperation)=>Promise<void>;
  onLive?:(document:ResearchContextDocument,groupId:string,input?:LiveInputReceipt<string>)=>Promise<void>;
  inputSession?:string;
  inputChannel?:EntityInputChannel;
  inputRevision?:number;
  onInputStateChange?:()=>void;
  onLivePin?:(pin:LiveContextPin,groupId:string,cancel:boolean,composing:boolean)=>Promise<void>;
  pinInputChannel?:EntityInputChannel;
  requestedPin?:{contextId:string;recordId:string;axis:'x'|'y';nonce:string};
  canUndo:boolean;
  canRedo:boolean;
  onHistory:(direction:'undo'|'redo')=>Promise<void>;
  onDraftChange:(dirty:boolean,target?:string,contentDirty?:boolean)=>void;
  onDraftInput:()=>void;
  onReplaceDraft:(dirty:boolean,action:()=>void,target?:string)=>void;
  onFocus:(id:string)=>void;
  onExplore:(id:string,activity:boolean)=>void;
  onExploreSection:(id:string)=>void;
  scopedSectionId?:string;
  selectedId:string;
  onFollowSectionRecord:(sectionId:string,recordId?:string)=>void;
  onReturnSection?:()=>void;
  onClearSection:()=>void;
  onReturnEntry?:()=>void;
  authoredLocations?:readonly {recordId:string;renderId:string;label:string}[];
  onLocateDisplay:(recordId:string,renderId:string)=>void;
  onViewChange:(edit:WorkspaceViewEdit)=>void|Promise<void>;
};

type ContextLayout={algorithm:string;positions:Record<string,Position>;fixed?:Record<string,Position>};
type LayoutSemanticPolicy={overviewTiers?:string[];granularityField?:string};

const sourceLevelLabels=new Map([
  ['bibliography','参考书目'],['catalogue_summary','目录摘要'],['transcription','史料抄录'],
]);

function SourceTitle({id,source}:{id:string;source?:SourceEntity}){
  const title=String(source?.title??id),url=source?.url??source?.uri;
  return typeof url==='string'&&/^https?:\/\//i.test(url)
    ?<a href={url} target="_blank" rel="noreferrer">{title}</a>:<span>{title}</span>;
}

export function ResearchContextPanel({workspace,document,state,recordName,sourceOptions,relationOptions,onChoose,pendingContextId,activeViewId,onChooseView,onSave,onPreviewRestore,onRefreshRestore,onConfirmRestore,onLive,onLivePin,pinInputChannel,requestedPin,inputSession,inputChannel,inputRevision,onInputStateChange,canUndo,canRedo,onHistory,onDraftChange,onDraftInput,onReplaceDraft,onFocus,onExplore,onExploreSection,scopedSectionId,selectedId,onFollowSectionRecord,onReturnSection,onClearSection,onReturnEntry,authoredLocations,onLocateDisplay,onViewChange}:Props){
  const [draft,setDraft]=useState<string>();
  const draftBaseline=useRef<string|undefined>(undefined);
  const draftOwner=useRef<{id:string;label:string}|undefined>(undefined);
  const editorClosed=useRef(false);
  const [error,setError]=useState('');
  const [restorePreview,setRestorePreview]=useState<{operation:RestoreContextVersionOperation;mappingGroups:ContextRestoreMappingGroup[]}>();
  const [restorePending,setRestorePending]=useState<{contextId:string;version:number}>();
  const [restoreConflict,setRestoreConflict]=useState(false);
  const [saving,setSaving]=useState(false);
  const saveInFlight=useRef(false);
  const [structured,setStructured]=useState<ResearchContextDocument>();
  const liveFocus=useRef<{id:string;composing:boolean;path?:string}|undefined>(undefined),liveCurrent=useRef<ResearchContextDocument|undefined>(undefined);
  const latestLiveInput=useRef<LiveInputReceipt<string>|undefined>(undefined);
  const [liveInvalid,setLiveInvalid]=useState(false),[jsonInvalid,setJsonInvalid]=useState(false);
  const documents=workspace.contexts??[];
  const snapshot=workspace.editor.snapshot;
  const [busy,setBusy]=useState(false);
  const [savedLayoutContext,setSavedLayoutContext]=useState<string>();
  const contextId=document?.context.id;
  const contextInputKey=(id:string,path:string)=>JSON.stringify([inputSession,id,path]);
  const contextPending=(id:string)=>inputSession&&inputChannel?[...inputChannel.keys()].filter(key=>{try{const [session,target]=JSON.parse(key);return session===inputSession&&target===id;}catch{return false;}}):[];
  const latestContextInput=(id:string)=>contextPending(id).flatMap(key=>{const input=inputChannel?.receipt(key);return input?[input]:[];}).sort((a,b)=>b.sequence-a.sequence)[0];
  const discardContextInputs=(id:string|undefined)=>{if(!id)return;if(inputChannel)for(const key of contextPending(id))inputChannel.delete(key);if(pinInputChannel)for(const key of pinInputChannel.keys())try{const [session,,owner]=JSON.parse(key);if(session===inputSession&&owner===id)pinInputChannel.delete(key);}catch{/* Unidentified drafts remain available. */}if(id===contextId)setPinInvalid(false);onInputStateChange?.();};
  const layoutScope=useRef<object|null>(null);
  useLayoutEffect(()=>{
    layoutScope.current={};
    return ()=>{layoutScope.current=null;};
  },[workspace,contextId]);
  const layouts=(workspace.view.contextLayouts??{}) as Record<string,ContextLayout>;
  const layout=contextId?layouts[contextId]:undefined;
  const members=document?.memberships.filter(member=>member.status!=='rejected'&&member.subject.kind!=='claim')??[];
  const activeView=document?.views.find(view=>view.id===activeViewId);
  const viewMembers=activeView?members.filter(member=>
    activeView.visibleSectionIds.includes(member.sectionId)&&
    (activeView.visibleMembershipIds?.includes(member.id)??true)):members;
  const visibleMembers=state?viewMembers.filter(member=>state.contextVisible&&state.visibleMembershipIds.includes(member.id)):viewMembers;
  const navigationSections=state?(state.contextVisible?state.sections:[]):(document?.sections??[])
    .filter(section=>!activeView||activeView.visibleSectionIds.includes(section.id))
    .sort((a,b)=>a.order-b.order).map(section=>({id:section.id,label:section.label,order:section.order,
      membershipIds:visibleMembers.filter(member=>member.sectionId===section.id).map(member=>member.id)}));
  const navigationVisible=!state||state.contextVisible;
  const selectedSections=new Set(visibleMembers.filter(member=>member.subject.id===selectedId).map(member=>member.sectionId));
  const sharedSections=scopedSectionId&&selectedSections.has(scopedSectionId)
    ?document?.sections.filter(section=>section.id!==scopedSectionId&&selectedSections.has(section.id))??[]:[];
  const relationLinks=[];
  if(document&&scopedSectionId&&selectedSections.has(scopedSectionId)){
    const seen=new Set<string>();
    for(const relation of snapshot.relations.values()){
      if(relation.fields.status==='rejected')continue;
      const ids=new Set(Object.values(relation.roles).flat());
      if(!ids.has(selectedId))continue;
      const type=workspace.editor.schema.getRelationType(relation.typeId);
      for(const member of visibleMembers){
        const recordId=member.subject.id;
        if(member.sectionId===scopedSectionId||recordId===selectedId||!ids.has(recordId))continue;
        const record=snapshot.records.get(recordId);
        const section=document.sections.find(section=>section.id===member.sectionId);
        if(!record||!section)continue;
        const key=JSON.stringify([relation.id,section.id,recordId]);
        if(seen.has(key))continue;
        seen.add(key);
        relationLinks.push({key,recordId,sectionId:section.id,
          label:(type?.label??'关联记录')+' → '+recordName(record.id)+' · '+section.label});
      }
    }
  }
  const [pinSelection,setPinSelection]=useState<{contextId:string;recordId:string}>();
  const [pinX,setPinX]=useState('');
  const [pinY,setPinY]=useState('');
  const pinFocus=useRef<{id:string;initial:string;axis:'x'|'y';composing?:boolean}|undefined>(undefined);
  const pinLayoutRef=useRef<HTMLDetailsElement>(null);
  const [pinInvalid,setPinInvalid]=useState(false);
  const semantic=workspace.view.semanticProjection as LayoutSemanticPolicy|undefined;
  const granularityField=semantic?.granularityField??workspace.presentation.fieldRoles.tier;
  const overviewTiers=semantic?.overviewTiers??['macro'];
  const layoutNodes=[...new Set(members.map(member=>member.subject.id))].filter(id=>{
    const record=snapshot.records.get(id);
    return record&&!overviewTiers.includes(String(record.fields[granularityField]));
  });
  const pinId=pinSelection&&pinSelection.contextId===contextId&&layoutNodes.includes(pinSelection.recordId)
    ?pinSelection.recordId:'';
  useEffect(()=>{if(!requestedPin||requestedPin.contextId!==contextId||!layoutNodes.includes(requestedPin.recordId))return;setPinSelection({contextId:requestedPin.contextId,recordId:requestedPin.recordId});if(pinLayoutRef.current)pinLayoutRef.current.open=true;},[requestedPin?.nonce,contextId]);
  const fixedPoint=layout?.fixed?.[pinId];
  const savedX=fixedPoint?.x,savedY=fixedPoint?.y;
  const pinDraft=!!pinId&&(pinX!==(savedX===undefined?'':String(savedX))||pinY!==(savedY===undefined?'':String(savedY)));
  const existingStructured=!!onLive&&!!structured&&documents.some(item=>item.context.id===structured.context.id);
  const existingJson=!!onLive&&draft!==undefined&&!!draftOwner.current&&documents.some(item=>item.context.id===draftOwner.current?.id);
  const pendingPin=!!inputSession&&!!contextId&&!!pinInputChannel&&[...pinInputChannel.keys()].some(key=>{try{const [session,,owner]=JSON.parse(key);return session===inputSession&&owner===contextId;}catch{return false;}});
  const hasContentDraft=!!draftOwner.current&&contextPending(draftOwner.current.id).length>0||(draft!==undefined&&(liveInvalid||(!existingJson||jsonInvalid)&&draft!==draftBaseline.current))||
    (!!structured&&(liveInvalid||!existingStructured&&JSON.stringify(structured,null,2)!==draftBaseline.current));
  const hasDraft=hasContentDraft||(onLivePin?pinInvalid||pendingPin:pinDraft);
  useEffect(()=>{
    if(!onLive||!document)return;
    if(editorClosed.current&&draft===undefined&&!structured)return;
    if(draftOwner.current?.id!==document.context.id){
      const pending=latestContextInput(document.context.id);draftOwner.current={id:document.context.id,label:document.context.label};draftBaseline.current=JSON.stringify(document,null,2);
      if(pending?.target.path[1]==='json'){setStructured(undefined);setDraft(pending.value);try{const parsed=JSON.parse(pending.value) as ResearchContextDocument;setJsonInvalid(parsed?.context?.id!==document.context.id);if(parsed?.context?.id===document.context.id)liveCurrent.current=parsed;}catch{setJsonInvalid(true);}setLiveInvalid(true);return;}
      if(pending){try{const parsed=JSON.parse(pending.value) as ResearchContextDocument;if(parsed?.context?.id===document.context.id){setDraft(undefined);setStructured(parsed);liveCurrent.current=parsed;setLiveInvalid(true);return;}}catch{/* Retain unparseable input in its original JSON editor. */}}
      if(draft!==undefined){setStructured(undefined);setDraft(JSON.stringify(document,null,2));setJsonInvalid(false);}else{setDraft(undefined);setStructured(structuredClone(document));}
      liveCurrent.current=structuredClone(document);setLiveInvalid(false);return;
    }
    if(draft!==undefined){if(existingJson&&!liveFocus.current&&!jsonInvalid&&!liveInvalid&&!contextPending(document.context.id).length){const value=JSON.stringify(document,null,2);draftBaseline.current=value;setDraft(value);}return;}
    if(draftOwner.current?.id!==document.context.id||!liveFocus.current&&!liveInvalid&&!contextPending(document.context.id).length){
      draftOwner.current={id:document.context.id,label:document.context.label};draftBaseline.current=JSON.stringify(document,null,2);
      setStructured(structuredClone(document));setLiveInvalid(false);
    }
  },[document?.context.id,document?.context.version]);
  useEffect(()=>{if(contextId&&!contextPending(contextId).length&&!jsonInvalid)setLiveInvalid(false);},[inputRevision,contextId,jsonInvalid]);
  function publishStructured(next:ResearchContextDocument,groupId:string,input?:LiveInputReceipt<string>){
    if(!onLive||!documents.some(item=>item.context.id===next.context.id))return;
    try{
      parseResearchContextDocuments(documents.map(item=>item.context.id===next.context.id?next:item),contextReferences(snapshot));
      setLiveInvalid(false);setError('');
      void onLive(next,groupId,input).then(()=>{if(input)inputChannel?.settle(input,'applied');}).catch(cause=>{if(!input||inputChannel?.settle(input,cause instanceof Error&&cause.name==='ProjectEditOutcomeError'?'unknown':'failed')){setLiveInvalid(true);setError(projectEditFailureMessage(cause,`专题输入尚未生效：${String(cause)}`));}}).finally(()=>onInputStateChange?.());
    }catch(cause){if(input)inputChannel?.settle(input,'failed');onInputStateChange?.();setLiveInvalid(true);setError(projectEditFailureMessage(cause,`专题输入尚未生效：${String(cause)}`));}
  }
  function updateStructured(next:ResearchContextDocument){
    const prior=liveCurrent.current??structured??document,groupId=liveFocus.current?.id??crypto.randomUUID();
    const path=liveFocus.current?.path??JSON.stringify(changedInputPaths(prior,next,sameValue));
    const input=existingStructured&&inputSession&&inputChannel?inputChannel.accept(contextInputKey(next.context.id,path),groupId,JSON.stringify(next),!!liveFocus.current?.composing,prior?JSON.stringify(prior):undefined):undefined;
    latestLiveInput.current=input;onInputStateChange?.();
    setStructured(next);liveCurrent.current=next;
    if(!liveFocus.current?.composing)publishStructured(next,groupId,input);
  }
  function updateJson(value:string){
    setDraft(value);if(!existingJson)return;
    const groupId=liveFocus.current?.id??crypto.randomUUID(),prior=liveCurrent.current??document,input=inputSession&&inputChannel&&draftOwner.current?inputChannel.accept(contextInputKey(draftOwner.current.id,'json'),groupId,value,!!liveFocus.current?.composing,prior?JSON.stringify(prior):undefined):undefined;
    latestLiveInput.current=input;onInputStateChange?.();
    try{
      const candidate=JSON.parse(value) as ResearchContextDocument;
      if(candidate.context?.id!==draftOwner.current?.id)throw Error('专题身份不能在此更改');
      parseResearchContextDocuments(documents.map(item=>item.context.id===candidate.context.id?candidate:item),contextReferences(snapshot));
      setJsonInvalid(false);setError('');liveCurrent.current=candidate;
      if(!liveFocus.current?.composing)publishStructured(candidate,groupId,input);
    }catch(cause){if(input)inputChannel?.settle(input,'failed');onInputStateChange?.();setJsonInvalid(true);setError(projectEditFailureMessage(cause,`专题输入尚未生效：${String(cause)}`));}
  }
  function currentDocument(){
    if(draft!==undefined)try{const parsed=JSON.parse(draft) as ResearchContextDocument;if(parsed.context?.id===document?.context.id)return parsed;}catch{/* Keep the last valid document when JSON is incomplete. */}
    return structured?.context.id===document?.context.id?structured:document;
  }
  useLayoutEffect(()=>{onDraftChange(hasDraft,draftOwner.current?.id??contextId,hasContentDraft);return ()=>onDraftChange(false);},[hasDraft,hasContentDraft,contextId,onDraftChange]);
  useEffect(()=>{
    const key=(axis:string)=>JSON.stringify([inputSession,workspace.view.id,contextId,pinId,axis]);
    const x=pinInputChannel?.get(key('x')),y=pinInputChannel?.get(key('y'));
    if(!pinFocus.current||pinFocus.current.axis!=='x'||x===undefined)setPinX(x===undefined?(savedX===undefined?'':String(savedX)):(JSON.parse(x) as {pin:LiveContextPin}).pin.rawX);
    if(!pinFocus.current||pinFocus.current.axis!=='y'||y===undefined)setPinY(y===undefined?(savedY===undefined?'':String(savedY)):(JSON.parse(y) as {pin:LiveContextPin}).pin.rawY);
  },[contextId,pinId,savedX,savedY,inputRevision,inputSession,workspace.view.id]);
  const hadPendingPin=useRef(false);
  useEffect(()=>{if(hadPendingPin.current&&!pendingPin){setPinInvalid(false);setError(previous=>/^(操作结果尚未确认|操作已提交|坐标尚未生效|请输入有效的坐标)/.test(previous)?'':previous);}hadPendingPin.current=pendingPin;},[pendingPin]);

  function updatePin(axis:'x'|'y',raw:string){
    const nextX=axis==='x'?raw:pinX,nextY=axis==='y'?raw:pinY;
    if(axis==='x')setPinX(raw);else setPinY(raw);
    if(!onLivePin||!document||!contextId||!pinId)return;
    const focus=pinFocus.current??{id:crypto.randomUUID(),initial:axis==='x'?pinX:pinY,axis};pinFocus.current=focus;
    const targetContext=contextId,x=Number(nextX),y=Number(nextY),valid=!!nextX.trim()&&!!nextY.trim()&&Number.isFinite(x)&&Number.isFinite(y);
    setPinInvalid(!valid);setError(valid?'':'请输入有效的坐标，当前输入尚未生效。');
    const unchanged=raw===focus.initial||focus.initial.trim()!==''&&Number.isFinite(Number(focus.initial))&&Number(raw)===Number(focus.initial);
    const key=JSON.stringify([inputSession,workspace.view.id,contextId,pinId,axis]);
    void onLivePin({viewId:workspace.view.id,contextId,recordId:pinId,axis,rawX:nextX,rawY:nextY,focusInitial:focus.initial},focus.id,unchanged,!!focus.composing)
      .catch(cause=>{if(pinInputChannel&&!pinInputChannel.has(key))return;onDraftChange(true,targetContext,false);setPinInvalid(true);setError(projectEditFailureMessage(cause,`坐标尚未生效：${String(cause)}`));});
  }

  function saveLayout(next:ContextLayout){
    if(!contextId)return;
    const currentLayouts=(workspace.view.contextLayouts??{}) as Record<string,ContextLayout>;
    if(JSON.stringify(currentLayouts[contextId])===JSON.stringify(next))return;
    return onViewChange({type:'view.setting',key:'contextLayouts',value:{...currentLayouts,[contextId]:next}});
  }
  async function applyLayout(action:()=>void|Promise<void>){
    const scope=layoutScope.current;
    setBusy(true);
    setError('');
    setSavedLayoutContext(undefined);
    try{
      await action();
      if(scope===layoutScope.current)setSavedLayoutContext(contextId);
    }catch(error){
      if(scope===layoutScope.current)setError(String(error));
    }
    finally{setBusy(false);}
  }
  async function arrange(fixed=layout?.fixed??{}){
    if(!document)return;
    const scope=layoutScope.current;
    const originalView=workspace.view;
    const {layeredLayout}=await import('../../../packages/layout-engine/src/local-layout.js');
    const nodes=layoutNodes;
    const ids=new Set(nodes);
    const edges=[...snapshot.relations.values()].flatMap(relation=>{
      const from=relation.roles.source?.[0],to=relation.roles.target?.[0];
      return from&&to&&ids.has(from)&&ids.has(to)?[{source:from,target:to}]:[];
    });
    const anchors=document.context.macroAnchorIds.map(id=>originalView.positions[id]).filter((point):point is Position=>!!point);
    const center=anchors.reduce((point,next)=>({x:point.x+next.x/anchors.length,y:point.y+next.y/anchors.length}),{x:0,y:0});
    const result=await layeredLayout.layout({nodes,edges,constraints:[
      {kind:'preference',position:center},
      ...Object.entries(fixed).filter(([id])=>ids.has(id)).map(([id,position])=>({kind:'fixed' as const,id,position})),
    ]});
    if(scope!==layoutScope.current)return;
    if(result.conflicts.length)throw Error(result.conflicts.join('；'));
    if(workspace.view!==originalView)throw Error('布局已变更，请重新生成');
    await saveLayout({algorithm:layeredLayout.id,positions:result.positions,fixed});
  }
  function pin(){
    const x=Number(pinX),y=Number(pinY);
    if(!pinId||!pinX.trim()||!pinY.trim()||!Number.isFinite(x)||!Number.isFinite(y)){setError('请选择记录并填写有效坐标');return;}
    const overlap=Object.entries(layout?.fixed??{}).find(([id,point])=>id!==pinId&&point.x===x&&point.y===y);
    if(overlap){
      setSavedLayoutContext(undefined);
      setError('此坐标已由另一条记录固定');
      return;
    }
    const point={x,y};
    const fixed={...layout?.fixed,[pinId]:point};
    if(layout?.algorithm==='elk-layered'){
      void applyLayout(()=>arrange(fixed));
      return;
    }
    void applyLayout(()=>saveLayout({algorithm:layout?.algorithm??'existing',positions:{...layout?.positions,[pinId]:point},fixed}));
  }
  function unpin(){
    if(!layout||!fixedPoint)return;
    const fixed={...layout.fixed};
    delete fixed[pinId];
    if(layout.algorithm==='elk-layered'){
      void applyLayout(()=>arrange(fixed));
      return;
    }
    const positions={...layout.positions};
    delete positions[pinId];
    void applyLayout(()=>saveLayout({algorithm:layout.algorithm,positions,fixed}));
  }

  function createDraft(){
    const id='context:'+crypto.randomUUID(), now=new Date().toISOString();
    const empty:ResearchContextDocument={
      format:'mailuo-research-context',formatVersion:'0.1',
      context:{id,typeId:'research.context',label:'新研究语境',focusRecordIds:[],activityRecordIds:[],claimIds:[],sourceIds:[],
        sectionIds:[],pathIds:[],anchorIds:[],viewIds:[],macroAnchorIds:[],status:'draft',author:'本地研究者',version:1,createdAt:now,updatedAt:now,revisionHistory:[]},
      sections:[],memberships:[],claims:[],anchors:[],paths:[],views:[],
    };
    setError('');setDraft(undefined);draftOwner.current={id:empty.context.id,label:'新专题'};draftBaseline.current=JSON.stringify(empty,null,2);setStructured(empty);
  }
  function addMember(sectionId:string,recordId:string){
    if(!structured||!recordId)return;
    const section=structured.sections.find(item=>item.id===sectionId);
    if(!section||structured.memberships.some(item=>item.sectionId===sectionId&&item.subject.id===recordId))return;
    const id='membership:'+crypto.randomUUID();
    const order=Math.max(-1,...structured.memberships.filter(item=>item.sectionId===sectionId).map(item=>item.order))+1;
    const kind=structured.context.activityRecordIds.includes(recordId)?'activity':'record';
    updateStructured({...structured,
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
    updateStructured({...structured,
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
    updateStructured({...structured,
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
    updateStructured({...structured,memberships:structured.memberships.map(member=>{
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
    updateStructured({...structured,context:{...structured.context,anchorIds:anchors.map(anchor=>anchor.id)},anchors});
  }
  function stepMember(resource:ResearchContextDocument,step:ResearchContextDocument['paths'][number]['steps'][number]){
    const available=visibleMembers.filter(member=>snapshot.records.has(member.subject.id));
    if(step.membershipId)return available.find(member=>member.id===step.membershipId);
    if(!step.sectionId)return;
    const section=resource.sections.find(item=>item.id===step.sectionId);
    const members=(section?.membershipIds??[]).map(id=>available.find(member=>member.id===id)).filter(member=>member!==undefined);
    return members.length===1?members[0]:undefined;
  }
  function stepIsVisible(step:ResearchContextDocument['paths'][number]['steps'][number]){
    if(!activeView)return true;
    if(step.membershipId&&activeView.visibleMembershipIds&&!activeView.visibleMembershipIds.includes(step.membershipId))return false;
    const sectionId=step.sectionId??document?.memberships.find(member=>member.id===step.membershipId)?.sectionId;
    return !sectionId||activeView.visibleSectionIds.includes(sectionId);
  }
  function describeStep(resource:ResearchContextDocument,step:ResearchContextDocument['paths'][number]['steps'][number]){
    const member=resource.memberships.find(item=>item.id===step.membershipId);
    const record=member&&snapshot.records.get(member.subject.id);
    const section=resource.sections.find(item=>item.id===step.sectionId);
    return [section?.label,record&&String(record.fields.name??record.id),step.note].filter(Boolean).join(' · ');
  }

  function updatePathSteps(pathId:string,steps:ResearchContextDocument['paths'][number]['steps']){
    if(!structured)return;
    updateStructured({...structured,paths:structured.paths.map(path=>path.id===pathId?{...path,steps}:path)});
  }
  function replaceViews(views:ContextView[]){
    if(!structured)return;
    updateStructured({...structured,views,context:{...structured.context,viewIds:views.map(view=>view.id)}});
  }
  function addView(){
    if(!structured)return;
    replaceViews([...structured.views,{
      id:'view:'+crypto.randomUUID(),contextId:structured.context.id,label:'新研究视角',level:'activity_view',
      visibleSectionIds:structured.sections.map(section=>section.id),
    }]);
  }
  function updateDraftView(viewId:string,change:Partial<Pick<ContextView,'label'|'visibleSectionIds'>>){
    if(!structured)return;
    replaceViews(structured.views.map(view=>view.id===viewId?{...view,...change}:view));
  }
  async function save(version?:ResearchContextDocument){
    if(saving||saveInFlight.current)return;
    saveInFlight.current=true;setSaving(true);
    try{
      const source=version??structured;
      const candidate=source?structuredClone(source):JSON.parse(draft??'') as ResearchContextDocument;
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
      onChoose(candidate.context.id);setDraft(undefined);setStructured(undefined);draftBaseline.current=undefined;draftOwner.current=undefined;setError('');
    }catch(e){
      const message=String(e),missing=version&&/references missing relation\s+([^\s]+)/.exec(message);
      setError(missing?`历史版本引用的关系 ${missing[1]} 已不存在，请先处理该关系，或取消恢复。`:message);
    }finally{saveInFlight.current=false;setSaving(false);}
  }
  async function restore(direction:'undo'|'redo'){
    if(saving)return;
    setSaving(true);
    try{
      await onHistory(direction);setError('');
    }catch(e){setError(String(e));}finally{setSaving(false);}
  }
  function restoreError(error:unknown){
    if(isContextRestoreConflict(error))setRestoreConflict(true);
    setError(error instanceof Error?error.message:String(error));
  }
  async function acceptRestorePreview(preview:{operation:RestoreContextVersionOperation;mappingGroups:ContextRestoreMappingGroup[]}){
    setRestoreConflict(false);
    if(preview.mappingGroups.length){setRestorePreview(preview);return;}
    if(!onConfirmRestore)throw Error('专题版本恢复不可用。');
    await onConfirmRestore(preview.operation);setRestorePending(undefined);setRestorePreview(undefined);
  }

  return <div className="form" onFocusCapture={event=>{const target=event.target as HTMLInputElement|HTMLTextAreaElement;if(target.tagName==='TEXTAREA'||target.tagName==='INPUT'&&!['checkbox','radio'].includes(target.type))liveFocus.current={id:crypto.randomUUID(),composing:false,path:target.dataset.contextInput};}}
    onBlurCapture={()=>{if(liveFocus.current)inputChannel?.close(liveFocus.current.id);liveFocus.current=undefined;}} onCompositionStartCapture={()=>{if(liveFocus.current)liveFocus.current.composing=true;}}
    onCompositionEndCapture={()=>{if(liveFocus.current){liveFocus.current.composing=false;const input=latestLiveInput.current;if(input?.target.path[1]==='json')try{const parsed=JSON.parse(input.value) as ResearchContextDocument;if(parsed.context?.id!==draftOwner.current?.id)return;liveCurrent.current=parsed;}catch{return;}if(liveCurrent.current&&!jsonInvalid)publishStructured(liveCurrent.current,input?.groupId??liveFocus.current.id,input);}}}
    onKeyDownCapture={event=>{const target=event.target;if(!target||!(target instanceof HTMLElement)||!target.closest('[data-context-draft]'))return;const multiline=target instanceof HTMLTextAreaElement;if(!(multiline||target instanceof HTMLInputElement&&['text','number'].includes(target.type))||!isSubmitEnter(event,!!liveFocus.current?.composing,multiline))return;
      const owner=draftOwner.current?.id,path=target.dataset.contextInput,input=owner&&path&&inputChannel?.receipt(contextInputKey(owner,path));
      if(input&&!jsonInvalid){try{const next=JSON.parse(input.value) as ResearchContextDocument;if(next.context?.id===owner){event.preventDefault();event.stopPropagation();publishStructured(next,input.groupId,input);return;}}catch{/* Invalid JSON remains editable. */}}
      if(!multiline&&(existingStructured||existingJson))return;event.preventDefault();event.stopPropagation();if(!existingStructured&&!existingJson&&(structured||draft!==undefined)&&!saving)void save();}}
    onChangeCapture={event=>{if(!(event.target as HTMLElement).matches('[data-context-navigation]'))onDraftInput();}} onClickCapture={event=>{if((event.target as HTMLElement).closest('button'))onDraftInput();}}>
    <label className="field">专题<select data-context-navigation aria-label="专题" value={pendingContextId??document?.context.id??''} disabled={busy} onChange={event=>{const id=event.target.value;onReplaceDraft(hasDraft,()=>{if(hasDraft)discardContextInputs(draftOwner.current?.id??contextId);onChoose(id);setDraft(undefined);setStructured(undefined);draftOwner.current=undefined;},draftOwner.current?.id);}}>
      <option value="">公共骨架</option>
      {documents.map(item=><option key={item.context.id} value={item.context.id}>{item.context.label}</option>)}
    </select></label>
    {draft===undefined&&!structured&&document&&document.views.length>0&&onChooseView&&
      <label className="field">研究视角<select data-context-navigation value={activeView?.id??''} onChange={event=>onChooseView(event.target.value)}>
        <option value="">全部研究单元</option>
        {document.views.map(view=><option key={view.id} value={view.id}>{view.label}</option>)}
      </select></label>}
    <button onClick={()=>onReplaceDraft(hasDraft,()=>{if(hasDraft)discardContextInputs(draftOwner.current?.id??contextId);createDraft();},draftOwner.current?.id)}>新建专题</button>{document&&<>
      <button onClick={()=>onReplaceDraft(hasDraft,()=>{editorClosed.current=false;const pending=latestContextInput(document.context.id);let current=currentDocument()??document;if(pending)try{const restored=JSON.parse(pending.value) as ResearchContextDocument;if(restored?.context?.id===document.context.id)current=restored;}catch{/* Incomplete JSON stays in the JSON editor. */}setDraft(undefined);draftOwner.current={id:current.context.id,label:current.context.label};draftBaseline.current=JSON.stringify(document,null,2);setStructured(structuredClone(current));liveCurrent.current=current;},draftOwner.current?.id)}>编辑专题</button>
      <button onClick={()=>onReplaceDraft(hasDraft,()=>{editorClosed.current=false;const current=currentDocument()??document,pending=latestContextInput(document.context.id);setStructured(undefined);draftOwner.current={id:current.context.id,label:current.context.label};const value=pending&&pending.target.path[1]==='json'?pending.value:JSON.stringify(current,null,2);draftBaseline.current=JSON.stringify(document,null,2);setDraft(value);},draftOwner.current?.id)}>编辑专题 JSON</button></>}
    <button disabled={hasDraft||saving||!canUndo} onClick={()=>void restore('undo')}>撤销上一步</button>
    <button disabled={hasDraft||saving||!canRedo} onClick={()=>void restore('redo')}>重做上一步</button>
    {(structured||draft!==undefined)&&draftOwner.current&&<p className="help">正在编辑：{draftOwner.current.label}</p>}
    {structured&&<fieldset data-context-draft>
      <legend>专题组织</legend>
      <label className="field">专题名称<input data-context-input="context.label" value={structured.context.label} onChange={event=>
        updateStructured({...structured,context:{...structured.context,label:event.target.value}})}/></label>
      <label className="field">专题范围<textarea data-context-input="context.description" value={structured.context.description??''} onChange={event=>
        updateStructured({...structured,context:{...structured.context,description:event.target.value}})}/></label>
      <label className="field">关联对象（可选）<select multiple value={structured.context.macroAnchorIds} onChange={event=>
        updateStructured({...structured,context:{...structured.context,macroAnchorIds:Array.from(event.target.selectedOptions,option=>option.value)}})}>
        {[...snapshot.records.values()].map(record=><option key={record.id} value={record.id}>{recordName(record.id)}</option>)}
      </select></label>
      <label className="field">专题来源<select multiple value={structured.context.sourceIds} onChange={event=>
        updateStructured({...structured,context:{...structured.context,sourceIds:Array.from(event.target.selectedOptions,option=>option.value)}})}>
        {sourceOptions.map(source=><option key={source.id} value={source.id}>{source.label}</option>)}
      </select></label>
      {structured.sections.map((section,index)=><div key={section.id}>
        <label className="field">研究单元 {index+1}<input data-context-input={JSON.stringify(['section',section.id,'label'])} value={section.label} onChange={event=>
          updateStructured({...structured,sections:structured.sections.map(item=>item.id===section.id?{...item,label:event.target.value}:item)})}/></label>
        <label className="field">研究单元 {index+1} 的成员<select value="" onChange={event=>addMember(section.id,event.target.value)}>
          <option value="">引用现有记录</option>
          {[...snapshot.records.values()].filter(record=>!structured.memberships.some(item=>item.sectionId===section.id&&item.subject.id===record.id))
            .map(record=><option key={record.id} value={record.id}>{recordName(record.id)}</option>)}
        </select></label>
        <label className="field">研究单元 {index+1} 的返回区域<select multiple
          value={structured.anchors.filter(anchor=>anchor.subject.kind==='section'&&anchor.subject.id===section.id&&anchor.basis==='view_navigation').map(anchor=>anchor.macroRecordId)}
          onChange={event=>updateSectionAnchors(section.id,Array.from(event.target.selectedOptions,option=>option.value))}>
          {[...new Set([
            ...structured.context.macroAnchorIds,
            ...structured.anchors.filter(anchor=>anchor.subject.kind==='section'&&anchor.subject.id===section.id&&anchor.basis==='view_navigation').map(anchor=>anchor.macroRecordId),
          ])].map(id=><option key={id} value={id}>{snapshot.records.has(id)?recordName(id):`找不到原记录：${id}`}</option>)}
        </select></label>
        <ul>{structured.memberships.filter(item=>item.sectionId===section.id).map(item=>
          <li key={item.id}><span>{recordName(item.subject.id)} · {item.role}</span>
            {item.subject.kind!=='claim'&&<label className="help">
              <input type="checkbox" aria-label={`作为研究活动 · ${recordName(item.subject.id)}`}
                checked={structured.context.activityRecordIds.includes(item.subject.id)||item.subject.kind==='activity'}
                onChange={event=>setContextActivity(item.subject.id,event.target.checked)}/>
              在活动尺度显示
            </label>}
            {structured.sections.length>1&&<label className="field">所属研究单元
              <select aria-label={`所属研究单元 · ${recordName(item.subject.id)}`}
                value={section.id} onChange={event=>moveMembership(item.id,event.target.value)}>
                {structured.sections.filter(target=>target.id===section.id||!structured.memberships.some(member=>
                  member.sectionId===target.id&&member.subject.kind===item.subject.kind&&member.subject.id===item.subject.id))
                  .map(target=><option key={target.id} value={target.id}>{target.label}</option>)}
              </select>
              {structured.episodes?.some(episode=>episode.membershipIds.includes(item.id))&&
                <small>移动后，此成员将离开原研究片段。</small>}
            </label>}
            <label className="field">关系引用 · {recordName(item.subject.id)}
              <select multiple aria-label={`关系引用 · ${recordName(item.subject.id)}`}
                value={item.provenance.filter(ref=>ref.kind==='relation'&&ref.id).map(ref=>ref.id!)}
                onChange={event=>editMembershipRelations(item.id,Array.from(event.target.selectedOptions,option=>option.value))}>
                {relationOptions.filter(option=>Object.values(snapshot.relations.get(option.id)?.roles??{}).some(ids=>ids.includes(item.subject.id))||
                  item.provenance.some(ref=>ref.kind==='relation'&&ref.id===option.id)).map(option=>
                    <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
          </li>)}</ul>
      </div>)}
      <button onClick={()=>{
        const id='section:'+crypto.randomUUID();
        const order=Math.max(-1,...structured.sections.map(section=>section.order))+1;
        updateStructured({...structured,context:{...structured.context,sectionIds:[...structured.context.sectionIds,id]},
          sections:[...structured.sections,{id,contextId:structured.context.id,label:'新研究单元',order,membershipIds:[]}]});
      }}>添加研究单元</button>
      <fieldset>
        <legend>研究视角</legend>
        {structured.views.map((view,index)=><fieldset key={view.id}>
          <legend>{view.label||'未命名视角'}</legend>
          <label className="field">视角名称 {index+1}
            <input value={view.label} onChange={event=>updateDraftView(view.id,{label:event.target.value})}/>
          </label>
          {structured.sections.map(section=><div key={section.id}>
            <label>
              <input type="checkbox" aria-label={`视角 ${index+1} · ${section.label}`}
                checked={view.visibleSectionIds.includes(section.id)}
                onChange={event=>updateDraftView(view.id,{
                  visibleSectionIds:structured.sections.filter(item=>item.id===section.id
                    ?event.target.checked:view.visibleSectionIds.includes(item.id)).map(item=>item.id),
                })}/>
              {section.label}
            </label>
          </div>)}
          <button onClick={()=>replaceViews(structured.views.filter(item=>item.id!==view.id))}>移除研究视角 {index+1}</button>
        </fieldset>)}
        <button onClick={addView}>添加研究视角</button>
      </fieldset>
      {structured.paths.map(path=><fieldset key={path.id}>
        <legend>{path.label}</legend>
        <label className="field">路径名称<input data-context-input={JSON.stringify(['path',path.id,'label'])} value={path.label} onChange={event=>
          updateStructured({...structured,paths:structured.paths.map(item=>item.id===path.id?{...item,label:event.target.value}:item)})}/></label>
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
        updateStructured({...structured,context:{...structured.context,pathIds:[...structured.context.pathIds,id]},
          paths:[...structured.paths,{id,contextId:structured.context.id,label:'新阅读路径',order,steps:[],
            provenance:[{kind:'editorial',note:'研究者在专题编辑器中创建。'}]}]});
      }}>添加阅读路径</button>
      <button onClick={()=>{setDraft(JSON.stringify(structured,null,2));setStructured(undefined);}}>编辑高级引用</button>
      {!existingStructured&&<button className="primary" disabled={saving} onClick={()=>void save()}>保存专题</button>}
      <button onClick={()=>onReplaceDraft(hasDraft,()=>{if(hasDraft)discardContextInputs(draftOwner.current?.id??contextId);editorClosed.current=true;setStructured(undefined);draftOwner.current=undefined;setError('');},draftOwner.current?.id)}>取消</button>
    </fieldset>}
    {draft!==undefined&&<><label className="field" data-context-draft>专题资源<textarea data-context-input="json" rows={20} spellCheck={false} value={draft} onChange={event=>updateJson(event.target.value)}/></label>
      {!existingJson&&<button className="primary" disabled={saving} onClick={()=>void save()}>保存专题</button>}<button onClick={()=>onReplaceDraft(hasDraft,()=>{if(hasDraft)discardContextInputs(draftOwner.current?.id??contextId);editorClosed.current=true;setDraft(undefined);setStructured(undefined);draftOwner.current=undefined;setError('');},draftOwner.current?.id)}>取消</button></>}
    {error&&<p role="alert">{error}</p>}
    {document&&<><p className="help">版本 {document.context.version} · {document.context.author}</p>
      {draft===undefined&&!structured&&<details><summary>专题版本</summary>
        {(workspace.contextVersions??[]).filter(item=>item.context.id===document.context.id&&item.context.version!==document.context.version)
          .sort((a,b)=>b.context.version-a.context.version).map(item=><div key={item.context.version}>
            <span>版本 {item.context.version} · {item.context.label}</span>{' '}
            <button disabled={saving} onClick={()=>{if(!onPreviewRestore){void save(item);return;}setRestorePending({contextId:item.context.id,version:item.context.version});setRestorePreview(undefined);setRestoreConflict(false);setSaving(true);setError('');
              void onPreviewRestore(item.context.id,item.context.version).then(acceptRestorePreview).catch(restoreError).finally(()=>setSaving(false));}}>恢复版本 {item.context.version} 为新版本</button>
          </div>)}
        {restoreConflict&&restorePending&&<div role="status"><p>刷新后会重新检查版本和改接内容。其他未生效的输入会保留，请先处理这些输入。</p>
          <button disabled={saving||!onRefreshRestore} onClick={()=>{if(!onRefreshRestore)return;setSaving(true);setError('');void onRefreshRestore(restorePending.contextId,restorePending.version).then(acceptRestorePreview).catch(restoreError).finally(()=>setSaving(false));}}>刷新并继续恢复</button>
          <button disabled={saving} onClick={()=>{setRestorePending(undefined);setRestorePreview(undefined);setRestoreConflict(false);setError('');}}>取消恢复</button>
        </div>}
        {restorePreview&&!restoreConflict&&<div role="status"><p>恢复版本 {restorePreview.operation.version} 为新版本</p>
          {restorePreview.mappingGroups.length?<><p>历史版本中的对象会按已记录的融合身份改接：</p><ul>{restorePreview.mappingGroups.map(group=>{
            const name=group.source.name.trim()||'未命名对象',same=restorePreview.mappingGroups.filter(item=>(item.source.name.trim()||'未命名对象')===name),ordinal=same.findIndex(item=>item.from===group.from)+1;
            const location=group.source.display,position=location.position?`（${location.position.x}, ${location.position.y}）`:'';
            const target=snapshot.records.get(group.to),targetInfo=target&&describeFusionRecord(target,workspace.editor.schema.getRecordType(target.typeId),workspace.presentation);
            const targetName=targetInfo?.name.trim()||'未命名对象';
            const peers=[...snapshot.records.values()].filter(item=>(describeFusionRecord(item,workspace.editor.schema.getRecordType(item.typeId),workspace.presentation).name.trim()||'未命名对象')===targetName);
            const targetOrdinal=peers.length>1?` ${peers.findIndex(item=>item.id===group.to)+1}`:'';
            const targetLocations=workspace.viewEditors.flatMap((editor,index)=>{
              const view=editor.view,inspected=inspectAuthoredDisplay(view);if(inspected.status!=='authored')return [];
              const viewName=typeof view.label==='string'&&view.label.trim()?view.label.trim():`视图 ${index+1}`;
              return inspected.config.nodeDisplays.filter(item=>item.entityId===group.to).map(item=>{
                const layer=inspected.config.layers.find(value=>value.id===item.layerId),point=item.position?`（${item.position.x}, ${item.position.y}）`:'';
                return `${viewName} · ${layer?.name||'未命名图层'}${point}`;
              });
            });
            return <li key={JSON.stringify([group.from,group.to])}>
              <p>「{name}」<span>（{group.source.typeLabel} · 融合前对象{same.length>1?` ${ordinal}`:''}）</span> → 「{targetName}」（{targetInfo?.typeLabel??'对象'} · 当前对象{targetOrdinal}）</p>
              <p>融合前显示：{location.viewName} · {location.layerName}{position}</p>
              <p>当前显示：{targetLocations.length?targetLocations.join('；'):'暂无显示'}</p>
              <p>受影响：</p><ul>{group.impacts.map(item=><li key={item.path}>{item.label}</li>)}</ul>
            </li>;
          })}</ul></>:<p>历史版本无需改接对象。</p>}
          <button disabled={saving||!onConfirmRestore} onClick={()=>{if(!onConfirmRestore)return;setSaving(true);void onConfirmRestore(restorePreview.operation).then(()=>{setRestorePreview(undefined);setRestorePending(undefined);setError('');}).catch(restoreError).finally(()=>setSaving(false));}}>确认恢复</button>
          <button disabled={saving} onClick={()=>{setRestorePreview(undefined);setRestorePending(undefined);setError('');}}>取消恢复</button>
        </div>}
      </details>}
      <details ref={pinLayoutRef}><summary>专题布局</summary>
        <button disabled={busy||!layoutNodes.length} onClick={()=>void applyLayout(()=>arrange())}>应用 ELK 局部分层布局</button>
        <button disabled={busy||!layout} onClick={()=>void applyLayout(()=>
          saveLayout({algorithm:'existing',positions:layout?.fixed??{},fixed:layout?.fixed??{}}))}>使用原布局</button>
        <button disabled={busy||saving||hasDraft||!canUndo} onClick={()=>void restore('undo')}>撤销上一步</button>
        <button disabled={busy||saving||hasDraft||!canRedo} onClick={()=>void restore('redo')}>重做上一步</button>
        <label className="field">固定位置记录<select value={pinId} disabled={busy||!onLivePin&&pinDraft} onChange={event=>{
          setError('');
          setPinSelection({contextId:document.context.id,recordId:event.target.value});
        }}>
          <option value="">选择细节记录</option>
          {layoutNodes.map(id=><option key={id} value={id}>{recordName(id)}{layout?.fixed?.[id]?'（已固定）':''}</option>)}
        </select></label>
        <label className="field">固定 X 坐标<input type="number" step="any" disabled={busy||!pinId} value={pinX} onFocus={()=>{pinFocus.current={id:crypto.randomUUID(),initial:pinX,axis:'x'};}} onBlur={()=>{pinFocus.current=undefined;}} onCompositionStart={()=>{if(pinFocus.current)pinFocus.current.composing=true;}} onCompositionEnd={event=>{if(pinFocus.current)pinFocus.current.composing=false;updatePin('x',event.currentTarget.value);}} onChange={e=>updatePin('x',e.target.value)}/></label>
        <label className="field">固定 Y 坐标<input type="number" step="any" disabled={busy||!pinId} value={pinY} onFocus={()=>{pinFocus.current={id:crypto.randomUUID(),initial:pinY,axis:'y'};}} onBlur={()=>{pinFocus.current=undefined;}} onCompositionStart={()=>{if(pinFocus.current)pinFocus.current.composing=true;}} onCompositionEnd={event=>{if(pinFocus.current)pinFocus.current.composing=false;updatePin('y',event.currentTarget.value);}} onChange={e=>updatePin('y',e.target.value)}/></label>
        {!onLivePin&&<button disabled={busy||!pinId} onClick={pin}>保存固定位置</button>}
        <button disabled={busy||!fixedPoint} onClick={unpin}>解除固定位置</button>
        <p className="help" role="status" aria-label="布局保存状态">{busy?'正在保存布局…':savedLayoutContext===contextId?'布局已保存':''}</p>
      </details>
      {navigationVisible&&[...document.paths].sort((a,b)=>a.order-b.order).map(path=>{
        const steps=path.steps.filter(stepIsVisible);
        if(activeView&&!steps.length)return null;
        return <details key={path.id}><summary>{path.label}</summary>
          <ol>{steps.map((step,index)=>{
            const member=stepMember(document,step);
            const title=describeStep(document,step);
            return <li key={index}>{member?<button onClick={()=>onExplore(member.subject.id,
              member.subject.kind==='activity'||document.context.activityRecordIds.includes(member.subject.id))}>{title}</button>:title}</li>;
          })}</ol>
        </details>;
      })}
      {document.context.coverageGaps?.map(gap=><p className="help" key={gap}>{gap}</p>)}
      {document.context.sourceIds.length>0&&<details className="context-sources">
        <summary>专题来源</summary>
        <ul>{[...new Set(document.context.sourceIds)].map(id=>{
          const source=snapshot.sources.get(id);
          const level=typeof source?.evidence_level==='string'?sourceLevelLabels.get(source.evidence_level)??source.evidence_level:undefined;
          return <li key={id}><SourceTitle id={id} source={source}/>
            {level&&<span className="source-level">{level}</span>}
            {typeof source?.note==='string'&&<p className="help">{source.note}</p>}
          </li>;
        })}</ul>
      </details>}
      {navigationVisible&&scopedSectionId&&<button onClick={onClearSection}>显示整个专题</button>}
      {navigationVisible&&onReturnSection&&<button onClick={onReturnSection}>返回上一研究单元</button>}
      {onReturnEntry&&<button onClick={onReturnEntry}>返回进入专题前</button>}
      {navigationVisible&&sharedSections.length>0&&<div aria-label="当前对象的其他研究单元">
        {sharedSections.map(section=><button key={section.id} onClick={()=>onFollowSectionRecord(section.id)}>也见于「{section.label}」</button>)}
      </div>}
      {navigationVisible&&relationLinks.length>0&&<div className="context-relation-links" aria-label="沿关系查看其他研究单元">
        {relationLinks.map(link=><button key={link.key} onClick={()=>onFollowSectionRecord(link.sectionId,link.recordId)}>{link.label}</button>)}
      </div>}
      {navigationSections.map(section=><section key={section.id}><h3>{section.label}</h3>
        <button aria-pressed={section.id===scopedSectionId} onClick={()=>onExploreSection(section.id)}>查看「{section.label}」</button>
        {section.id===scopedSectionId&&<><p>正在查看「{section.label}」。{authoredLocations?'画布保持当前显示，可选择下方成员定位。':''}</p>
          {document.sections.find(item=>item.id===section.id)?.description&&<p>{document.sections.find(item=>item.id===section.id)?.description}</p>}</>}
        {document.episodes?.filter(episode=>episode.sectionId===section.id).map(episode=><p className="help" key={episode.id}>{episode.question}</p>)}
        {!state&&section.id===scopedSectionId&&[...new Set(document.episodes?.filter(episode=>episode.sectionId===section.id).flatMap(episode=>episode.claimIds)??[])].map(id=>{
          const claim=document.claims.find(item=>item.id===id);return claim&&<div key={id}><p>{claim.statement}</p>
            {claim.evidence.note&&<p className="help">证据定位：{claim.evidence.note}</p>}
            {claim.evidence.sourceIds.map(sourceId=><p key={sourceId}><SourceTitle id={sourceId} source={snapshot.sources.get(sourceId)}/></p>)}</div>;
        })}
        {section.membershipIds.map(id=>{
          const member=document.memberships.find(item=>item.id===id);
          const record=member&&snapshot.records.get(member.subject.id);
          if(!record||!member)return null;
          if(authoredLocations){const locations=authoredLocations.filter(item=>item.recordId===record.id);
            return <div key={id}><span>{recordName(record.id)}</span>{locations.length?locations.map(item=><button key={item.renderId}
              onClick={()=>onLocateDisplay(record.id,item.renderId)}>定位：{item.label}</button>):<span>当前视图没有可定位的显示</span>}</div>;
          }
          return <button key={id} title={member.reason} aria-pressed={record.id===selectedId} onClick={()=>onFocus(record.id)}>{recordName(record.id)}</button>;
        })}
      </section>)}
      {navigationVisible&&state?.claims.map(claim=><section key={claim.id}><p>{claim.statement}</p><p className="help">{claim.reviewStatus}</p>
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
        {claim.evidence.sourceIds.map(id=><p key={id}><SourceTitle id={id} source={snapshot.sources.get(id)}/></p>)}</section>)}
    </>}
  </div>;
}
