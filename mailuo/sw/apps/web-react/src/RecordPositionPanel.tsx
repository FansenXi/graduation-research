import {projectEditFailureMessage} from './project-service';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {WorkspaceViewEdit} from './workspace';

interface RecordPositionPanelProps {
  recordId:string;
  name:string;
  position?:{x:number;y:number};
  canUndo:boolean;
  canRedo:boolean;
  historyBlocked?:boolean;
  onDraftChange?:(dirty:boolean)=>void;
  onDraftInput?:()=>void;
  onLivePosition?:(position:{x:number;y:number},groupId:string,cancel:boolean)=>Promise<void>;
  draftCache?:Map<string,{x:string;y:string}>;
  draftKey?:string;
  onEdit:(edit:WorkspaceViewEdit)=>Promise<void>;
}

/** The form holds an unsaved draft for one record in one authored view. */
export function RecordPositionPanel({recordId,name,position,canUndo,canRedo,historyBlocked,onDraftChange,onDraftInput,onLivePosition,draftCache,draftKey,onEdit}:RecordPositionPanelProps){
  const stored=draftKey?draftCache?.get(draftKey):undefined;
  const [x,setX]=useState(stored?.x??position?.x.toString()??'');
  const [y,setY]=useState(stored?.y??position?.y.toString()??'');
  const focus=useRef<{id:string;axis:'x'|'y';initial:string}|undefined>(undefined);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(stored?'请输入有效的坐标，当前输入尚未生效。':'');
  const positionX=position?.x,positionY=position?.y;
  const dirty=!onLivePosition&&(x!==(positionX?.toString()??'')||y!==(positionY?.toString()??''));
  useLayoutEffect(()=>{onDraftChange?.(dirty);return ()=>onDraftChange?.(false);},[dirty,onDraftChange]);
  useEffect(()=>{
    if(dirty||onLivePosition&&(focus.current||draftKey&&draftCache?.has(draftKey)))return;
    setX(positionX?.toString()??'');
    setY(positionY?.toString()??'');
  },[positionX,positionY]);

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

  function input(axis:'x'|'y',raw:string){
    onDraftInput?.();const nextX=axis==='x'?raw:x,nextY=axis==='y'?raw:y;
    if(axis==='x')setX(raw);else setY(raw);
    if(!onLivePosition)return;
    const group=focus.current??{id:crypto.randomUUID(),axis,initial:axis==='x'?x:y};focus.current=group;
    if(!nextX.trim()||!nextY.trim()||!Number.isFinite(Number(nextX))||!Number.isFinite(Number(nextY))){
      if(draftKey)draftCache?.set(draftKey,{x:nextX,y:nextY});setError('请输入有效的坐标，当前输入尚未生效。');return;
    }
    if(draftKey)draftCache?.delete(draftKey);setError('');void onLivePosition({x:Number(nextX),y:Number(nextY)},group.id,raw===group.initial).catch(cause=>{if(draftKey)draftCache?.set(draftKey,{x:nextX,y:nextY});setError(projectEditFailureMessage(cause,`坐标尚未生效：${String(cause)}`));});
  }

  return <fieldset className="record-position-panel" disabled={busy}>
    <legend>当前视图中的位置</legend>
    <p className="record-position-summary">{name} · {position?'已固定':'自动布局'}</p>
    <div className="record-position-coordinates">
      <label className="field">横坐标<input type="number" step="any" value={x} onFocus={()=>{focus.current={id:crypto.randomUUID(),axis:'x',initial:x};}} onBlur={()=>{focus.current=undefined;}} onChange={event=>input('x',event.target.value)}/></label>
      <label className="field">纵坐标<input type="number" step="any" value={y} onFocus={()=>{focus.current={id:crypto.randomUUID(),axis:'y',initial:y};}} onBlur={()=>{focus.current=undefined;}} onChange={event=>input('y',event.target.value)}/></label>
    </div>
    <div className="record-position-actions">
      {!onLivePosition&&<button type="button" className="zoom-chip" onClick={fixPosition}>固定位置</button>}
      <button type="button" className="zoom-chip" disabled={!position} onClick={()=>void submit({type:'position.remove',id:recordId})}>解除固定</button>
      <button type="button" className="zoom-chip" disabled={dirty||historyBlocked||!canUndo} onClick={()=>void submit('undo')}>撤销上一步</button>
      <button type="button" className="zoom-chip" disabled={dirty||historyBlocked||!canRedo} onClick={()=>void submit('redo')}>重做上一步</button>
    </div>
    {busy&&<p role="status" className="help">正在保存布局</p>}
    {error&&<p className="record-position-error" role="alert">{error}</p>}
  </fieldset>;
}
