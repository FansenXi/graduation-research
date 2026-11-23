import {useEffect,useLayoutEffect,useState} from 'react';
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
  onEdit:(edit:WorkspaceViewEdit)=>Promise<void>;
}

/** The form holds an unsaved draft for one record in one authored view. */
export function RecordPositionPanel({recordId,name,position,canUndo,canRedo,historyBlocked,onDraftChange,onDraftInput,onEdit}:RecordPositionPanelProps){
  const [x,setX]=useState(position?.x.toString()??'');
  const [y,setY]=useState(position?.y.toString()??'');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const positionX=position?.x,positionY=position?.y;
  const dirty=x!==(positionX?.toString()??'')||y!==(positionY?.toString()??'');
  useLayoutEffect(()=>{onDraftChange?.(dirty);return ()=>onDraftChange?.(false);},[dirty,onDraftChange]);
  useEffect(()=>{
    if(dirty)return;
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

  return <fieldset className="record-position-panel" disabled={busy}>
    <legend>当前视图中的位置</legend>
    <p className="record-position-summary">{name} · {position?'已固定':'自动布局'}</p>
    <div className="record-position-coordinates">
      <label className="field">横坐标<input type="number" step="any" value={x} onChange={event=>{onDraftInput?.();setX(event.target.value);}}/></label>
      <label className="field">纵坐标<input type="number" step="any" value={y} onChange={event=>{onDraftInput?.();setY(event.target.value);}}/></label>
    </div>
    <div className="record-position-actions">
      <button type="button" className="zoom-chip" onClick={fixPosition}>固定位置</button>
      <button type="button" className="zoom-chip" disabled={!position} onClick={()=>void submit({type:'position.remove',id:recordId})}>解除固定</button>
      <button type="button" className="zoom-chip" disabled={dirty||historyBlocked||!canUndo} onClick={()=>void submit('undo')}>撤销上一步</button>
      <button type="button" className="zoom-chip" disabled={dirty||historyBlocked||!canRedo} onClick={()=>void submit('redo')}>重做上一步</button>
    </div>
    {busy&&<p role="status" className="help">正在保存布局</p>}
    {error&&<p className="record-position-error" role="alert">{error}</p>}
  </fieldset>;
}
