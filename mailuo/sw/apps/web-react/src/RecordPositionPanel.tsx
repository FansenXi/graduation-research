import {ProjectEditOutcomeError,projectEditFailureMessage} from './project-service';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {WorkspaceViewEdit} from './workspace';
import type {LiveInputReceipt,PositionInputChannel} from './live-input-coordinator';
import {isSubmitEnter} from './keyboard-submit';

interface RecordPositionPanelProps {
  recordId:string;
  name:string;
  position?:{x:number;y:number};
  canUndo:boolean;
  canRedo:boolean;
  historyBlocked?:boolean;
  onDraftChange?:(dirty:boolean)=>void;
  onDraftInput?:()=>void;
  onLivePosition?:(position:{x:number;y:number},groupId:string,cancel:boolean,axis:'x'|'y',input?:LiveInputReceipt<string>)=>Promise<void>;
  draftCache?:PositionInputChannel;
  draftKey?:string;
  outcomePending?:boolean;
  inputRevision?:number;
  onEdit:(edit:WorkspaceViewEdit)=>Promise<void>;
  allowUnfix?:boolean;
}

/** The form holds an unsaved draft for one record in one authored view. */
export function RecordPositionPanel({recordId,name,position,canUndo,canRedo,historyBlocked,onDraftChange,onDraftInput,onLivePosition,draftCache,draftKey,outcomePending,inputRevision,onEdit,allowUnfix=true}:RecordPositionPanelProps){
  const storedX=draftKey?draftCache?.getAxis(draftKey,'x'):undefined,storedY=draftKey?draftCache?.getAxis(draftKey,'y'):undefined;
  const [x,setX]=useState(storedX??position?.x.toString()??'');
  const [y,setY]=useState(storedY??position?.y.toString()??'');
  const focus=useRef<{id:string;axis:'x'|'y';initial:string}|undefined>(undefined);
  useEffect(()=>()=>{if(focus.current)draftCache?.close(focus.current.id);},[draftCache]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(storedX!==undefined||storedY!==undefined?'坐标输入尚未生效，请按回车或继续修改以应用。':'');
  const [outcomeError,setOutcomeError]=useState(false);
  useEffect(()=>{if(!outcomePending&&outcomeError){setOutcomeError(false);setError(draftKey&&draftCache?.has(draftKey)?'坐标输入尚未生效，请按回车或继续修改以应用。':'');}},[outcomePending,outcomeError,draftKey,draftCache]);
  const positionX=position?.x,positionY=position?.y;
  const dirty=!!(onLivePosition&&draftKey&&draftCache?.has(draftKey))||!onLivePosition&&(x!==(positionX?.toString()??'')||y!==(positionY?.toString()??''));
  useLayoutEffect(()=>{onDraftChange?.(dirty);return ()=>onDraftChange?.(false);},[dirty,onDraftChange]);
  useEffect(()=>{
    if(!onLivePosition&&dirty)return;
    const pendingX=draftKey?draftCache?.getAxis(draftKey,'x'):undefined,pendingY=draftKey?draftCache?.getAxis(draftKey,'y'):undefined;
    if(pendingX!==undefined)setX(pendingX);else if(focus.current?.axis!=='x')setX(positionX?.toString()??'');
    if(pendingY!==undefined)setY(pendingY);else if(focus.current?.axis!=='y')setY(positionY?.toString()??'');
  },[positionX,positionY,inputRevision,draftKey,draftCache,onLivePosition,dirty]);

  async function submit(edit:WorkspaceViewEdit){
    setBusy(true);
    setError('');
    try{
      await onEdit(edit);
      if(typeof edit!=='string'&&edit.type==='position.set'){setX(String(edit.x));setY(String(edit.y));}
      if(typeof edit!=='string'&&edit.type==='position.remove'){setX('');setY('');}
    }catch(failure){
      setError(failure instanceof Error?failure.message:String(failure));
    }finally{
      setBusy(false);
    }
  }

  function fixPosition(){
    const coordinates={x:Number(x),y:Number(y)};
    if(!x.trim()||!y.trim()||!Number.isFinite(coordinates.x)||!Number.isFinite(coordinates.y)){
      setError('请输入有效的横坐标和纵坐标。');
      return;
    }
    void submit({type:'position.set',id:recordId,...coordinates});
  }

  function input(axis:'x'|'y',raw:string,retry?:LiveInputReceipt<string>){
    onDraftInput?.();const nextX=axis==='x'?raw:x,nextY=axis==='y'?raw:y;
    if(axis==='x')setX(raw);else setY(raw);
    if(!onLivePosition)return;
    const group=retry?{id:retry.groupId,axis,initial:axis==='x'?x:y}:focus.current??{id:crypto.randomUUID(),axis,initial:axis==='x'?x:y};if(!retry)focus.current=group;
    const ticket=retry??(draftKey?draftCache?.accept(draftKey,axis,group.id,{x:nextX,y:nextY}):undefined);
    const initial=ticket?draftCache?.captureBaseline(ticket,axis==='x'?(positionX?.toString()??group.initial):(positionY?.toString()??group.initial)):group.initial;
    if(!nextX.trim()||!nextY.trim()||!Number.isFinite(Number(nextX))||!Number.isFinite(Number(nextY))){
      if(ticket)draftCache?.settleIncomplete(ticket);setError('请输入有效的坐标，当前输入尚未生效。');return;
    }
    if(ticket)draftCache?.preparePublish(ticket);setError('');void onLivePosition({x:Number(nextX),y:Number(nextY)},group.id,raw===initial,axis,ticket).then(()=>{if(ticket)draftCache?.settle(ticket,'applied');}).catch(cause=>{if(!ticket||draftCache?.settle(ticket,cause instanceof ProjectEditOutcomeError?'unknown':'failed')){setOutcomeError(cause instanceof ProjectEditOutcomeError);setError(projectEditFailureMessage(cause,`坐标尚未生效：${String(cause)}`));}});
  }

  return <fieldset className="record-position-panel" disabled={busy}>
    <legend>当前视图中的位置</legend>
    <p className="record-position-summary">{name} · {position?'已固定':'自动布局'}</p>
    <div className="record-position-coordinates">
      <label className="field">横坐标<input type="number" step="any" value={x} onFocus={()=>{focus.current={id:crypto.randomUUID(),axis:'x',initial:positionX?.toString()??x};}} onBlur={()=>{if(focus.current)draftCache?.close(focus.current.id);focus.current=undefined;}} onKeyDown={event=>{const ticket=draftKey&&draftCache?.receipt(draftKey,'x');if(ticket&&isSubmitEnter(event)){event.preventDefault();event.stopPropagation();input('x',event.currentTarget.value,ticket);}}} onChange={event=>input('x',event.target.value)}/></label>
      <label className="field">纵坐标<input type="number" step="any" value={y} onFocus={()=>{focus.current={id:crypto.randomUUID(),axis:'y',initial:positionY?.toString()??y};}} onBlur={()=>{if(focus.current)draftCache?.close(focus.current.id);focus.current=undefined;}} onKeyDown={event=>{const ticket=draftKey&&draftCache?.receipt(draftKey,'y');if(ticket&&isSubmitEnter(event)){event.preventDefault();event.stopPropagation();input('y',event.currentTarget.value,ticket);}}} onChange={event=>input('y',event.target.value)}/></label>
    </div>
    <div className="record-position-actions">
      {!onLivePosition&&<button type="button" className="zoom-chip" onClick={fixPosition}>固定位置</button>}
      {allowUnfix&&<button type="button" className="zoom-chip" disabled={!position} onClick={()=>void submit({type:'position.remove',id:recordId})}>解除固定</button>}
      <button type="button" className="zoom-chip" disabled={dirty||historyBlocked||!canUndo} onClick={()=>void submit('undo')}>撤销上一步</button>
      <button type="button" className="zoom-chip" disabled={dirty||historyBlocked||!canRedo} onClick={()=>void submit('redo')}>重做上一步</button>
    </div>
    {busy&&<p role="status" className="help">正在保存布局</p>}
    {error&&<p className="record-position-error" role="alert">{error}</p>}
  </fieldset>;
}
