import {useWritingPrompt} from './useWritingPrompt';
import {nodeDisplayRenderId} from './preview-reading';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {FormEvent,ReactNode} from 'react';
import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay} from '../../../packages/core-model/src/index.js';
import type {CanvasSelectionItem} from '../../../packages/view-engine/src/index.js';
import {topicChildren} from '../../../packages/view-engine/src/topic-hierarchy.js';
import type {TopicEdit} from '../../../packages/workspace-commands/src/topic-edit.js';
import type {TopicOutline} from '../../../packages/workspace-commands/src/topic-outline.js';
import {analyzeBranchCopy,copiedDisplayId,type BranchCopy} from '../../../packages/workspace-commands/src/branch-copy.js';
import type {BranchTransfer} from '../../../packages/workspace-commands/src/branch-transfer.js';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';
import {copyPortableBranch,forgetPortableBranch,readPortableBranch} from './branch-clipboard';
import {ProjectEditOutcomeError} from './project-service';
import {GuardedButton,useEditOwner} from './EditButton';
import type {EditActivity} from './edit-activity';
import {OutlineDialog} from './OutlineDialog';
import {TopicDraftInputs,useTopicDraftQueue} from './topic-draft-queue';
import type {TopicDraftQueue,TopicDraftSnapshot} from './topic-draft-queue';
import type {OutlineItem} from './outline-parser';
import './topic-tools.css';

type Mode=BranchCopy['mode'];
type CopyData=Pick<BranchCopy,'mode'|'displayIds'|'decisions'>;
type PartialLink=ReturnType<typeof analyzeBranchCopy>['partial'][number];
type TopicDialogState=({action:'child'|'sibling'|'parent';cutParentId?:string;target:AuthoredViewNodeDisplay;invalid?:boolean;completed?:boolean}|
  {action:'copy';data:CopyData;partial:PartialLink[]}) & {revision:number;scope:string};
type OutlineDialogState={action:'outline';target?:AuthoredViewNodeDisplay;layerId:string;revision:number;scope:string;invalid?:boolean};
type Dialog=TopicDialogState|OutlineDialogState;
export type TopicCommand=TopicEdit|TopicOutline|BranchCopy|BranchTransfer;
interface Props {
  activity:EditActivity;
  config?:AuthoredDisplayConfig;
  workspace?:Record<string,unknown>;
  scope?:string;
  session?:string;
  empty:boolean;
  layerId?:string;
  activeRevealId?:string;
  viewId?:string;
  revision:number;
  selection:readonly CanvasSelectionItem[];
  enabled:boolean;
  recordName:(id:string)=>string;
  recordMatchName?:(id:string)=>string;
  relationName:(id:string)=>string;
  roleName:(id:string,role:string)=>string;
  onNotice:(message:string)=>void;
  cutSourceId?:string;
  clearCut:()=>void;
  onCommit:(op:TopicCommand)=>Promise<number>;
  onCommitted:(op:TopicCommand,selectId:string)=>AuthoredViewNodeDisplay|undefined;
  onLocate:(node:AuthoredViewNodeDisplay)=>void;
  focusCanvas:()=>void;
  canFocusCanvas:()=>boolean;
  canvasFocusReady:boolean;
  recovery?:{
    busy:boolean;message:string;
    run:(fail:(text:string)=>void)=>Promise<{outcome:'committed'|'not-committed';revision:number;config?:AuthoredDisplayConfig;graphEmpty?:boolean}|undefined>;
  };
}

// Descendants belong to concrete occurrences. A second occurrence of the same
// record, or a neighbour linked by an ordinary relation, stays outside the set.
function topicSelection(config:AuthoredDisplayConfig,selection:readonly Pick<CanvasSelectionItem,'recordId'|'nodeDisplayId'>[]){
  const nodes=new Map(config.nodeDisplays.map(n=>[n.id,n])),children=topicChildren(config.nodeDisplays);
  const ids=new Set<string>();
  for(const item of selection){
    const node=item.nodeDisplayId?nodes.get(item.nodeDisplayId):undefined;
    if(!node||node.entityId!==item.recordId)return;
    ids.add(node.id);
  }
  for(const id of ids)for(const child of children.get(id)??[])ids.add(child);
  const target=selection.length===1?nodes.get(selection[0].nodeDisplayId!):undefined;
  return {ids,target,nodes};
}

function TopicDialog({dialog,nodes,ids,activity,error,props,cancel,submit,recover,returnFocus}:{
  dialog:TopicDialogState;nodes:Map<string,AuthoredViewNodeDisplay>;ids:Set<string>;activity:EditActivity;error:string;
  props:Props;recover:()=>void;cancel:()=>void;returnFocus:React.MutableRefObject<boolean>;submit:(name:string,choices:CopyData['decisions'])=>void;
}){
  const {recovery}=props;
  const owner=useEditOwner(activity);
  const busy=!!owner,saving=owner?.control===dialog;
  const ref=useRef<HTMLDialogElement>(null);
  const target=dialog.action==='copy'?undefined:dialog.target;
  const stale=!recovery&&!!target&&(dialog.revision!==props.revision||nodes.get(target.id)?.entityId!==target.entityId);
  const alert=stale?'原主题已变化，请返回画布重新选择。':error||recovery?.message;
  const [name,setName]=useState(dialog.action==='parent'?dialog.cutParentId??target?.mailuoParentDisplayId??'':'');
  const [choices,setChoices]=useState<CopyData['decisions']>({});
  const [composing,setComposing]=useState(false);
  useLayoutEffect(()=>{
    const el=ref.current!;
    returnFocus.current=false;
    el.showModal();
    el.querySelector<HTMLElement>('input[type=text],select')?.focus();
    return ()=>{const owned=el.contains(document.activeElement);el.close();if(owned&&returnFocus.current)props.focusCanvas();};
  },[]);
  const heading=dialog.action==='copy'?'多方关系中有未选节点':dialog.action==='parent'?'更改上级主题':
    dialog.action==='child'?'添加子主题':'添加同级主题';
  const ready=dialog.action==='copy'?dialog.partial.every(p=>Object.hasOwn(choices,p.relationId)):
    dialog.action==='parent'?name!==(target?.mailuoParentDisplayId??''):!!name.trim();
  function confirm(event:FormEvent){
    event.preventDefault();
    if(busy||composing||stale)return;
    if(recovery)recover();
    else if(ready){
      // The submit button becomes disabled while saving; keep focus inside
      // the dialog on its text field so the browser does not fall back to body.
      if(dialog.action==='child'||dialog.action==='sibling')ref.current?.querySelector<HTMLInputElement>('input[type=text]')?.focus();
      submit(name,choices);
    }
  }
  return <dialog ref={ref} className="topic-dialog" role="dialog" aria-labelledby="topic-heading"
    onCancel={event=>{event.preventDefault();if(!busy)cancel();}}>
    <form onSubmit={confirm}>
      <h2 id="topic-heading">{heading}</h2>
      {target&&!stale&&<strong>{props.recordName(target.entityId)}</strong>}
      {dialog.action==='copy'?dialog.partial.map(item=>{
        const missing=item.missing.map(({recordId,role})=>props.recordName(recordId)+'（'+props.roleName(item.relationId,role)+'）');
        const keepDisabled=dialog.data.mode==='duplicate'&&item.incomplete&&props.workspace?.formatVersion!=='0.5.3';
        return <fieldset key={item.relationId} disabled={busy||!!recovery}>
          <legend>{props.relationName(item.relationId)}</legend>
          <p>未选中　{missing.join('、')}</p>
          <div className="topic-choices">{(['keep','skip'] as const).map(value=>
            <label key={value}><input type="radio" name={'choice-'+item.relationId} value={value}
              disabled={value==='keep'&&keepDisabled} checked={choices[item.relationId]===value}
              onChange={()=>setChoices(previous=>({...previous,[item.relationId]:value}))}/>
              {value==='keep'?'保留选中部分':'跳过此关系'}</label>)}</div>
          {keepDisabled?<p>当前项目版本无法保存待补关系，可跳过或返回补选。</p>:
            dialog.data.mode==='reference'?<p>仅显示选中分支，仍引用原关系。</p>:
            item.incomplete&&<p>保留后，缺少必需角色的副本会标为“待补”。</p>}
        </fieldset>;
      }):dialog.action==='parent'?<select aria-label="上级主题" value={name} disabled={busy||stale||!!recovery} onChange={event=>setName(event.target.value)}>
        <option value="">无上级</option>
        {[...nodes.values()].filter(n=>n.layerId===target!.layerId&&!ids.has(n.id)).map(n=>
          <option key={n.id} value={n.id}>{props.recordName(n.entityId)}</option>)}
      </select>:<input type="text" aria-label="主题名称" placeholder="主题名称" value={name} readOnly={busy||stale||!!recovery}
        onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)}
        onKeyDown={e=>{if(e.key==='Enter'&&(e.repeat||e.nativeEvent.isComposing||e.keyCode===229))e.preventDefault();}}
        onChange={event=>setName(event.target.value)}/>}
      {alert&&<p role="alert">{alert}</p>}
      <footer><button type="button" disabled={busy} onClick={cancel}>{recovery||stale?'关闭':dialog.action==='copy'?'取消复制':'取消'}</button>
        {!stale&&<button className="primary" type="submit" disabled={busy||composing||(recovery?recovery.busy:!ready)}
          aria-busy={saving||undefined} data-edit-pending={saving||undefined}>
          {recovery?(saving?'正在核对…':'重新读取项目'):saving?'正在保存…':dialog.action==='copy'?'确认复制':dialog.action==='parent'?'确定':'添加'}</button>}</footer>
    </form>
  </dialog>;
}

function TopicNamingDialog({dialog,nodes,activity,error,props,cancel,submit,recover,returnFocus,clearError,queue,advance,finish}:{
  dialog:Extract<TopicDialogState,{target:AuthoredViewNodeDisplay}>;nodes:Map<string,AuthoredViewNodeDisplay>;activity:EditActivity;error:string;
  props:Props;cancel:()=>void;submit:(name:string,queue:TopicDraftQueue)=>void;recover:()=>void;returnFocus:React.MutableRefObject<boolean>;clearError:()=>void;queue:TopicDraftQueue;advance:(queue:TopicDraftQueue)=>void;finish:()=>void;
}){
  const ref=useRef<HTMLDialogElement>(null),started=useRef<string|undefined>(undefined),cleanupPaused=useRef<boolean|undefined>(undefined);
  const owner=useEditOwner(activity),busy=!!owner;
  const stale=!props.recovery&&(!!dialog.invalid||dialog.scope!==props.scope||dialog.revision!==props.revision||nodes.get(dialog.target.id)?.entityId!==dialog.target.entityId);
  const alert=stale?'原主题已变化，请保留内容并返回画布重新选择。':error||props.recovery?.message;
  useLayoutEffect(()=>{
    // React's development Strict Mode immediately replays the same effect.
    // A real unmount keeps the pause; the replay restores its prior state.
    if(cleanupPaused.current!==undefined){if(!cleanupPaused.current)queue.replace({...queue.current.current,paused:false});cleanupPaused.current=undefined;}
    const el=ref.current!,last=queue.current.current.items.at(-1);returnFocus.current=false;queue.focusNext.current=last?.id;
    el.showModal();el.querySelectorAll<HTMLInputElement>('[data-topic-queue] input').item(queue.current.current.items.length-1)?.focus();queue.focusNext.current=undefined;
    return ()=>{const owned=el.contains(document.activeElement),wasPaused=queue.current.current.paused;el.close();queue.composing.current=false;
      if(owned&&returnFocus.current)props.focusCanvas();else{cleanupPaused.current=wasPaused;queue.pause();}};
  },[]);
  useWritingPrompt(ref,props.viewId?nodeDisplayRenderId(props.viewId,dialog.target.id):undefined);
  const first=queue.state.items[0];
  useEffect(()=>{
    const current=queue.current.current,head=current.items[0];
    if(dialog.completed||!head?.submitted||head.id!==first?.id||head.name!==first?.name||current.paused||busy||stale||error||props.recovery||!props.enabled||started.current===head.id)return;
    started.current=head.id;submit(head.name,queue);
  },[first?.id,first?.name,first?.submitted,queue.state.paused,busy,stale,error,props.recovery,props.enabled,dialog.revision,dialog.completed]);
  useEffect(()=>{if(!busy&&error)started.current=undefined;},[busy,error]);
  useEffect(()=>{
    if(!dialog.completed)return;
    const current=queue.current.current;
    if(current.items.length>1){advance(queue);return;}
    if(!current.paused&&!busy&&!stale&&props.enabled&&props.canvasFocusReady&&props.canFocusCanvas())finish();
  },[dialog.completed,dialog.revision,queue.state.items.length,queue.state.paused,busy,stale,props.enabled,props.canvasFocusReady]);
  function confirm(event:FormEvent){
    event.preventDefault();if(busy||stale||queue.composing.current)return;
    if(props.recovery){recover();return;}
    clearError();started.current=undefined;
    const head=queue.current.current.items[0];if(head&&!head.submitted)queue.submit(head.id);else queue.resume();
  }
  function escape(){if(busy||queue.current.current.protected||queue.current.current.items.length>1)queue.pause();else cancel();}
  const quick=queue.state.items.length===1&&!queue.state.paused&&!alert&&!dialog.completed;
  return <dialog ref={ref} className="topic-dialog" data-quick={quick||undefined} role="dialog" aria-labelledby="topic-heading"
    onCancel={event=>{event.preventDefault();escape();}}>
    <form onSubmit={confirm}><h2 id="topic-heading">{dialog.action==='child'?'添加子主题':'添加同级主题'}</h2>
      {!stale&&<strong>{props.recordName(dialog.target.entityId)}</strong>}
      <TopicDraftInputs queue={queue} onEscape={escape} firstLabel="主题名称" firstBusy={busy||!!dialog.completed} firstLocked={stale||!!props.recovery} editableFirst={!!error&&!busy&&!props.recovery}/>
      {dialog.completed&&!queue.state.paused&&<p role="status">主题已添加，可继续输入下一条。</p>}
      {queue.state.paused&&!stale&&<p role="status">主题草稿已保留，继续保存前请核对内容。</p>}
      {alert&&<p role="alert">{alert}</p>}
      <footer><button type="button" disabled={busy} onClick={dialog.completed?finish:cancel}>{stale?'放弃未提交主题':dialog.completed?'完成':'取消'}</button>
        {!stale&&!dialog.completed&&<button className="primary" type="submit" disabled={busy||(props.recovery?props.recovery.busy:!first?.name.trim())}
          aria-busy={busy||undefined} data-edit-pending={busy||undefined}>{props.recovery?'重新读取项目':busy?'正在保存…':queue.state.paused?'继续保存':'添加'}</button>}</footer>
    </form>
  </dialog>;
}

export function useTopicTools(props:Props){
  const {scope,revision,viewId,config,workspace,selection,enabled}=props;
  const [clipboard,setClipboard]=useState<CopyData&{scope:string;revision:number}>();
  const [portable,setPortable]=useState(readPortableBranch);
  const [prompt,setPrompt]=useState<Dialog>();
  const draftQueue=useTopicDraftQueue();
  // A command locks only its own controls. Do not render the entire
  // workbench and enqueue the old scene while a save is in flight.
  const {activity}=props;
  const [error,setError]=useState('');
  const returnFocus=useRef(false);
  const interrupted=useRef<{dialog:Dialog;op:TopicCommand;selectId:string;queue?:TopicDraftQueue}|undefined>(undefined);
  const group=useMemo(()=>config&&selection.length?topicSelection(config,selection):undefined,[config,selection]);
  const target=group?.target;
  // Follow occurrences in this view, never shared record IDs. Keep the
  // root and immediate parent accessible without fitting the whole graph.
  const trail=useMemo(()=>{
    if(!group?.target)return [];
    const path:AuthoredViewNodeDisplay[]=[],seen=new Set([group.target.id]);
    let id=group.target.mailuoParentDisplayId;
    while(id&&!seen.has(id)){
      const node=group.nodes.get(id);
      if(!node||node.layerId!==group.target.layerId)break;
      seen.add(id);path.push(node);id=node.mailuoParentDisplayId;
    }
    return path.reverse();
  },[group]);
  const location=trail.length>0&&<nav aria-label="上级主题路径" className="topic-path">
    {(trail.length>2?[trail[0]!,trail[trail.length-1]!]:trail).map((node,i)=>{
      const name=props.recordName(node.entityId);
      return <span key={node.id}>
        {!!i&&<span aria-hidden="true">{trail.length>2?'› … ›':'›'}</span>}
        <GuardedButton type="button" blockedBy={activity} disabled={!enabled}
          title={'定位到「'+name+'」'} onClick={()=>{props.focusCanvas();props.onLocate(node);}}>{name}</GuardedButton>
      </span>;
    })}
  </nav>;
  const clip=clipboard&&clipboard.scope===scope&&clipboard.revision===revision?clipboard:undefined;
  const foreign=!clip&&props.session&&portable?.sourceSession!==props.session?portable:undefined;
  const dialog=prompt&&(prompt.scope===scope||prompt.action==='child'||prompt.action==='sibling')?prompt:undefined;
  const pasteControl=useMemo(()=>clip||foreign?{}:undefined,[clip,foreign,target,viewId]);
  const blankLayer=config?.layers.find(layer=>layer.id===props.layerId&&(layer.visible||layer.id===props.activeRevealId))??
    config?.layers.find(layer=>layer.visible);
  const rawView=props.empty&&Array.isArray(workspace?.views)?workspace.views.find(item=>
    !!item&&typeof item==='object'&&'id' in item&&item.id===viewId):undefined;
  const hasRawDisplay=!!rawView&&Object.hasOwn(rawView,'authoredDisplay');
  const canStartOutline=!!props.empty&&!!workspace&&Array.isArray(workspace.records)&&!workspace.records.length&&
    Array.isArray(workspace.relations)&&!workspace.relations.length&&(!hasRawDisplay||!!blankLayer);
  const existingNames=useMemo(()=>new Set(dialog?.action==='outline'&&Array.isArray(workspace?.records)?workspace.records.flatMap(record=>
    record&&typeof record==='object'&&typeof record.id==='string'?[(props.recordMatchName??props.recordName)(record.id).trim()]:[]):[]),
    [dialog?.action,workspace,props.recordMatchName,props.recordName]);
  function close(toCanvas=false){returnFocus.current=toCanvas;interrupted.current=undefined;setPrompt(undefined);setError('');}
  function committed(op:TopicCommand,selectId:string){
    if(dialog?.action==='parent'&&dialog.cutParentId)props.clearCut();
    return props.onCommitted(op,selectId);
  }
  async function recover(){
    if(!dialog||!props.recovery||props.recovery.busy)return;
    const release=activity.acquire(dialog);
    if(!release)return;
    try{
      const result=await props.recovery.run(setError);
      if(!result)return;
      const pending=interrupted.current;
      if(pending?.dialog!==dialog){setError('项目已更新，请返回画布重新选择。');return;}
      if(result.outcome==='committed'){
        const selected=committed(pending.op,pending.selectId),queue=pending.queue;
        if(queue&&queue.current.current.items.length>1&&dialog.action!=='copy'&&dialog.action!=='outline'){
          queue.shift();queue.pause();
          if(selected)setPrompt({...dialog,target:selected,action:queue.current.current.items[0]!.action,revision:result.revision});
          else{setPrompt({...dialog,invalid:true});setError('主题已保存，选择已变化。请核对保留的草稿。');}
        }else if(queue&&selected&&dialog.action!=='copy'&&dialog.action!=='outline')setPrompt({...dialog,target:selected,revision:result.revision,completed:true});
        else close(true);
        return;
      }
      // Keep the draft, never silently reapply it to a changed hierarchy.
      interrupted.current=undefined;
      if(dialog.action==='outline'){
        const next=dialog.target&&result.config?.nodeDisplays.find(n=>n.id===dialog.target!.id);
        if(sameValue(config,result.config)&&(dialog.target?next&&next.entityId===dialog.target.entityId&&
          next.layerId===dialog.target.layerId&&next.mailuoParentDisplayId===dialog.target.mailuoParentDisplayId:result.graphEmpty===true)){
          setPrompt({...dialog,...(next?{target:next}:{}),revision:result.revision});
          setError('操作未提交。请核对内容后再提交。');
        }else{
          setPrompt({...dialog,invalid:true});
          setError('项目已变化，请返回画布重新选择。');
        }
        return;
      }
      const next=dialog.action!=='copy'&&result.config?.nodeDisplays.find(n=>n.id===dialog.target.id);
      const op=pending.op;
      const parentId=op.type==='topic.edit'&&op.action==='parent'&&op.parentId;
      const parent=parentId&&result.config?.nodeDisplays.find(n=>n.id===parentId);
      if(dialog.action!=='copy'&&next&&next.entityId===dialog.target.entityId&&
        (!parentId||parent&&parent.layerId===next.layerId&&parent.entityId===group?.nodes.get(parentId)?.entityId)&&
        next.layerId===dialog.target.layerId&&next.mailuoParentDisplayId===dialog.target.mailuoParentDisplayId){
        setPrompt({...dialog,target:next,revision:result.revision});
        setError('操作未提交。请核对内容后再提交。');
      }
    }finally{release();}
  }
  function handoff(target:AuthoredViewNodeDisplay,nextRevision:number,nextScope:string,drafts:TopicDraftSnapshot){
    if(prompt||activity.pending()||scope!==nextScope||!drafts.items.length)return false;
    setError('');returnFocus.current=false;draftQueue.replace(drafts);
    setPrompt({action:drafts.items[0]!.action,target,revision:nextRevision,scope:nextScope});
    return true;
  }
  function open(action:'child'|'sibling'|'parent'){
    if(target&&scope&&enabled&&!activity.pending()){returnFocus.current=false;setError('');if(action!=='parent')draftQueue.replace({items:[{id:crypto.randomUUID(),action,name:'',submitted:false}],paused:false});setPrompt({action,target,revision,scope});}
  }
  function openOutline(place:'selection'|'empty'){
    if(!scope||!viewId||!enabled||activity.pending())return;
    if(place==='selection'&&target){
      setError('');setPrompt({action:'outline',target,layerId:target.layerId,revision,scope});
    }else if(place==='empty'&&canStartOutline){
      setError('');setPrompt({action:'outline',layerId:blankLayer?.id??'layer:'+crypto.randomUUID(),revision,scope});
    }
  }
  function clear(){
    setClipboard(undefined);setPortable(undefined);forgetPortableBranch();
  }
  function remember(data:CopyData){
    if(!scope||!workspace||!viewId)return;
    props.clearCut();
    clear();
    setClipboard({...data,scope,revision});close(true);
    // Without a dialog there is no unmount handler to return keyboard control.
    if(!dialog)props.focusCanvas();
    let message=(data.mode==='reference'?'已复制引用':'已复制副本')+' · '+data.displayIds.length+' 个节点';
    if(data.mode==='duplicate'&&props.session){
      const first=group?.nodes.get(data.displayIds[0]);
      try{
        setPortable(copyPortableBranch(workspace,viewId,props.session,data,first?props.recordName(first.entityId):''));
      }catch(error){
        message+=' · 仅当前图可粘贴。'+(error instanceof Error?error.message:'');
      }
    }
    props.onNotice(message);
  }
  function copy(mode:Mode){
    if(!scope||!workspace||!viewId||!group||!enabled||activity.pending())return;
    const data={displayIds:[...group.ids],mode,decisions:{}};
    try{
      const {partial}=analyzeBranchCopy(workspace,viewId,data.displayIds);
      if(!partial.length)return remember(data);
      setError('');setPrompt({action:'copy',data,partial,revision,scope});
    }catch(e){props.onNotice(e instanceof Error?e.message:String(e));}
  }
  async function commit(op:TopicCommand,selectId:string,queue?:TopicDraftQueue){
    if(!enabled)return;
    const release=activity.acquire(op.type==='topic.outline'?dialog:
      op.type!=='topic.edit'?pasteControl:op.action==='collapse'?target:dialog);
    if(!release)return;
    if(error)setError('');
    const pasteOwner=op.type==='branch.copy'||op.type==='branch.transfer'?document.activeElement:null;
    try{
      const nextRevision=await props.onCommit(op);
      const selected=committed(op,selectId);
      // Paste changes the selection while its button can stay mounted. Let F2,
      // Enter and Tab act on the new selection, unless focus has moved since.
      if(selected&&pasteOwner&&document.activeElement===pasteOwner)props.focusCanvas();
      // A paste or a newly created destination only adds occurrences and may
      // unfold ancestors. Keep exactly the IDs selected at copy time. Other
      // edits, undo and external revisions still invalidate the clipboard.
      if(clip&&(op.type==='branch.copy'||op.type==='topic.outline'||op.type==='topic.edit'&&(op.action==='child'||op.action==='sibling'))){
        setClipboard({...clip,revision:nextRevision});
      }
      if(queue&&queue.current.current.items.length>1&&dialog&&dialog.action!=='copy'&&dialog.action!=='outline'){
        queue.shift();
        if(selected)setPrompt({...dialog,target:selected,action:queue.current.current.items[0]!.action,revision:nextRevision});
        else{queue.pause();setPrompt({...dialog,invalid:true});setError('主题已保存，选择已变化。请核对保留的草稿。');}
      }else if(queue&&selected&&dialog&&dialog.action!=='copy'&&dialog.action!=='outline')setPrompt({...dialog,target:selected,revision:nextRevision,completed:true});
      else close(true);
    }catch(e){
      const text=e instanceof Error?e.message:String(e);
      if(queue)queue.pause();
      if(dialog){
        if(e instanceof ProjectEditOutcomeError&&e.originating)interrupted.current={dialog,op,selectId,queue};
        setError(text);
      }else props.onNotice(text);
    }finally{release();}
  }
  function submit(name:string,decisions:CopyData['decisions']){
    if(!dialog||dialog.action==='outline'||!viewId||props.recovery)return;
    if(dialog.revision!==revision||!enabled){setError('当前视图已变化，请返回画布重新选择。');return;}
    if(dialog.action==='copy'){
      if(!workspace)return;
      try{
        analyzeBranchCopy(workspace,viewId,dialog.data.displayIds,{mode:dialog.data.mode,decisions});
        remember({...dialog.data,decisions});
      }catch(e){setError(e instanceof Error?e.message:String(e));}
      return;
    }
    const displayId=dialog.target.id;
    if(dialog.action==='parent'){
      void commit({type:'topic.edit',viewId,displayId,action:'parent',parentId:name||null},displayId);
    }else{
      const nodeId='node-display:'+crypto.randomUUID();
      void commit({type:'topic.edit',viewId,displayId,action:dialog.action,name:name.trim(),
        recordId:'user:'+crypto.randomUUID(),nodeId,typeId:'record.default.'+crypto.randomUUID()},nodeId);
    }
  }
  function advanceCompleted(queue:TopicDraftQueue){
    if(!dialog||dialog.action==='copy'||dialog.action==='outline'||dialog.action==='parent'||!dialog.completed||queue.current.current.items.length<2)return;
    queue.shift();setPrompt({...dialog,action:queue.current.current.items[0]!.action,completed:false});
  }
  function submitNaming(name:string,queue:TopicDraftQueue){
    if(!dialog||dialog.action==='copy'||dialog.action==='outline'||dialog.action==='parent'||!viewId||props.recovery)return;
    if(dialog.revision!==revision||!enabled||dialog.invalid){setError('当前视图已变化，请保留草稿并重新选择。');queue.pause();return;}
    const nodeId='node-display:'+crypto.randomUUID();
    void commit({type:'topic.edit',viewId,displayId:dialog.target.id,action:dialog.action,name:name.trim(),
      recordId:'user:'+crypto.randomUUID(),nodeId,typeId:'record.default.'+crypto.randomUUID()},nodeId,queue);
  }
  function submitOutline(items:OutlineItem[]){
    if(!dialog||dialog.action!=='outline'||!viewId||props.recovery)return;
    if(dialog.invalid||dialog.revision!==revision||!enabled){setError('当前视图已变化，请返回画布重新选择。');return;}
    const seed=crypto.randomUUID(),width=String(items.length-1).length;
    const rows=items.map((item,index)=>{
      const order=String(index).padStart(width,'0');
      return {...item,recordId:`user:${seed}:${order}`,nodeId:`node-display:${seed}:${order}`};
    });
    if(!rows.length)return;
    void commit({type:'topic.outline',viewId,parentId:dialog.target?.id??null,layerId:dialog.layerId,
      typeId:'record.default.'+crypto.randomUUID(),items:rows},rows[0].nodeId);
  }
  function paste(){
    if(!viewId||!enabled||activity.pending())return;
    const seed=crypto.randomUUID();
    if(foreign){
      const targetLayerId=target?.layerId??props.layerId;
      const op:BranchTransfer={type:'branch.transfer',data:foreign.data,viewId,seed,
        ...(targetLayerId?{targetLayerId}:{}),...(target?{parentId:target.id}:{})};
      void commit(op,copiedDisplayId(seed,foreign.data.displayIds[0]));
      return;
    }
    if(!clip)return;
    const {mode,displayIds,decisions}=clip;
    const parentId=target&&!displayIds.includes(target.id)?target.id:undefined;
    void commit({type:'branch.copy',viewId,mode,displayIds,decisions,seed,...(parentId?{parentId}:{})},
      copiedDisplayId(seed,displayIds[0]));
  }
  // The empty canvas is intentionally inert, so it cannot own shortcuts.
  useLayoutEffect(()=>{
    if(!foreign||!props.empty||!enabled||dialog)return;
    function onPaste(event:globalThis.KeyboardEvent){
      if(!event.defaultPrevented&&!event.isComposing&&!event.repeat&&!event.shiftKey&&!event.altKey&&
         (event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='v'&&
         (event.target===document.body||event.target instanceof Element&&event.target.closest('.empty-workspace'))&&
         ![...document.querySelectorAll('[role="dialog"],dialog[open]')].some(el=>el.getClientRects().length)){
        event.preventDefault();paste();
      }
    }
    window.addEventListener('keydown',onPaste);
    return ()=>window.removeEventListener('keydown',onPaste);
  });
  const pasteLabel=clip?.mode==='reference'?'粘贴引用':'粘贴副本';
  const destination=target&&!clip?.displayIds.includes(target.id)?'到「'+props.recordName(target.entityId)+'」下':'';
  const layer=config?.layers.find(l=>l.id===props.layerId);
  const pasteAction=foreign?<span className="topic-transfer">
    <GuardedButton blockedBy={activity} type="button" control={pasteControl} className="topic-paste"
      aria-label="粘贴跨项目副本" title={foreign.title+' · '+foreign.data.displayIds.length+' 个节点（Ctrl / ⌘ + V）'}
      disabled={!enabled} onClick={paste}>
      粘贴副本「{foreign.title}」{destination||(!props.empty&&layer?'到「'+layer.name+'」':'')} · {foreign.data.displayIds.length}
    </GuardedButton>
    <GuardedButton type="button" blockedBy={activity} aria-label="清除跨项目副本" title="清除跨项目副本" onClick={clear}>×</GuardedButton>
  </span>:clip&&<GuardedButton blockedBy={activity} control={pasteControl} type="button" className="topic-paste" aria-label={pasteLabel} disabled={!enabled} onClick={paste}>
    {pasteLabel}{destination} · {clip.displayIds.length}</GuardedButton>;
  const parent=target?.mailuoParentDisplayId&&group?.nodes.get(target.mailuoParentDisplayId);
  function addActions(transition?:(run:()=>void)=>void,rename?:ReactNode){
    function add(action:'child'|'sibling'){
      if(transition)transition(()=>open(action));else open(action);
    }
    return target&&viewId&&<div className="topic-row">
      <GuardedButton blockedBy={activity} type="button" aria-label="添加子主题" disabled={!enabled} onClick={()=>add('child')}>子主题 <kbd>Tab</kbd></GuardedButton>
      <GuardedButton blockedBy={activity} type="button" aria-label="添加同级主题" disabled={!enabled} onClick={()=>add('sibling')}>同级主题 <kbd>↵</kbd></GuardedButton>
      {rename}
    </div>;
  }
  function structureActions(rename?:ReactNode){
    const editable=group&&viewId&&target;
    return <div className="topic-actions topic-structure">
      {editable?addActions(undefined,rename):<div className="topic-row">{rename}</div>}
      {editable&&<div className="topic-row">
        <GuardedButton blockedBy={activity} type="button" disabled={!enabled} onClick={()=>openOutline('selection')}>添加大纲</GuardedButton>
        {(parent||group.nodes.size>group.ids.size)&&<GuardedButton blockedBy={activity} type="button" disabled={!enabled} onClick={()=>open('parent')}
          aria-label={parent?'更改上级 · '+props.recordName(parent.entityId):'设置上级'} title={parent?'当前上级 · '+props.recordName(parent.entityId):undefined}>
          {parent?'更改上级':'设置上级'}</GuardedButton>}
        {group.ids.size>1&&<GuardedButton blockedBy={activity} control={target} type="button" disabled={!enabled}
          aria-label={target.mailuoCollapsed?'展开分支':'折叠分支'}
          onClick={()=>void commit({type:'topic.edit',viewId,action:'collapse',displayId:target.id,collapsed:!target.mailuoCollapsed},target.id)}>
          {target.mailuoCollapsed?'展开分支':'折叠分支'} · {group.ids.size-1}</GuardedButton>}
      </div>}
    </div>;
  }
  const tools=group&&viewId&&<div className="topic-actions">
    <div className="topic-row">
      <GuardedButton blockedBy={activity} type="button" aria-label="复制副本" disabled={!enabled} onClick={()=>copy('duplicate')}
        title="复制独立副本，可在本标签页切换项目后粘贴（Ctrl / ⌘ + C）">复制副本{group.ids.size>1?' · '+group.ids.size:''}</GuardedButton>
      <GuardedButton blockedBy={activity} type="button" aria-label="复制引用" disabled={!enabled} onClick={()=>copy('reference')}
        title="与原记录共享内容">复制引用{group.ids.size>1?' · '+group.ids.size:''}</GuardedButton>
    </div>
    {pasteAction}
  </div>;
  const emptyOutlineButton=canStartOutline&&viewId&&<GuardedButton blockedBy={activity} type="button" className="zoom-chip"
    disabled={!enabled} onClick={()=>openOutline('empty')}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h9M5 8h9M5 13h9M2 8h.2M2 13h.2"/></svg>
      从大纲建图</GuardedButton>;
  const outline=dialog?.action==='outline'?dialog:undefined;
  const currentTarget=outline?.target&&config?.nodeDisplays.find(node=>node.id===outline.target!.id);
  const outlineStale=!!outline&&!props.recovery&&(!!outline.invalid||outline.revision!==revision||
    (outline.target?!currentTarget||currentTarget.entityId!==outline.target.entityId||currentTarget.layerId!==outline.layerId||
      target?.id!==outline.target.id:!canStartOutline));
  // With a cut the selection is the proposed destination. The branch that
  // must be excluded from the parent list is still the original occurrence.
  const source=props.cutSourceId&&group?.nodes.get(props.cutSourceId);
  const branch=useMemo(()=>source&&config?topicSelection(config,[{recordId:source.entityId,
    nodeDisplayId:source.id}]):undefined,[source,config]);
  const moveUnder=source&&branch&&scope&&target&&source.layerId===target.layerId&&
    !branch.ids.has(target.id)&&source.mailuoParentDisplayId!==target.id?{
      name:props.recordName(target.entityId),
      open:()=>{setError('');setPrompt({action:'parent',target:source,cutParentId:target.id,revision,scope});}
    }:undefined;
  const excluded=dialog?.action==='parent'&&dialog.cutParentId?branch?.ids:group?.ids;
  // The canvas, menu and inspector all operate on this same branch and clipboard.
  const available=enabled&&!dialog;
  const actions={
    child:available&&target?()=>open('child'):undefined,
    sibling:available&&target?()=>open('sibling'):undefined,
    duplicate:available&&group?()=>copy('duplicate'):undefined,
    reference:available&&group?()=>copy('reference'):undefined,
    paste:available&&(clip||foreign)?paste:undefined,
  };
  return {tools,location,structureActions,addActions,pasteAction,emptyOutlineButton,actions,clear,moveUnder,handoff,
    copyCount:group?.ids.size??0,pasteLabel:foreign?'粘贴跨项目副本':clip?pasteLabel:'粘贴',
    // A peer can undo or remove the target. The author still owns the
    // text until they close the dialog, even with no selection left.
    prompt:outline?<OutlineDialog control={outline} {...{activity,error,recover,existingNames}} blocked={!enabled} stale={outlineStale}
      recovery={props.recovery} targetName={outline.target&&props.recordName(outline.target.entityId)} cancel={()=>close()}
      returnFocus={returnFocus} focusCanvas={props.focusCanvas}
      clearError={()=>setError('')} submit={submitOutline}/>:
      dialog&&(dialog.action==='child'||dialog.action==='sibling')?<TopicNamingDialog {...{dialog,props,activity,error,recover,returnFocus}} queue={draftQueue} nodes={group?.nodes??new Map()}
        cancel={()=>close()} clearError={()=>setError('')} submit={submitNaming} advance={advanceCompleted} finish={()=>close(true)}/>:
      dialog&&dialog.action!=='outline'&&(group||dialog.action!=='copy')&&<TopicDialog {...{dialog,props,submit,activity,error,recover}} nodes={group?.nodes??new Map()} ids={excluded??new Set()} returnFocus={returnFocus} cancel={()=>close()}/>};
}
