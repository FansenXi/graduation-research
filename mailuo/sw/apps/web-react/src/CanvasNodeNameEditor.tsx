import {useEffect,useRef,useState} from 'react';
import type {FormEvent,KeyboardEvent} from 'react';
import './CanvasNodeNameEditor.css';

export interface CanvasNodeNameEditorProps {
  /** CSS-pixel position relative to the positioned canvas host. */
  anchor:{x:number;y:number};
  /** The host stages and persists the creation; reject to retain the draft. */
  onCommit:(name:string)=>void|Promise<void>;
  onCancel:()=>void;
  /** Remove the draft after the successful commit. */
  onCommitted:()=>void;
}

/** A transient naming draft. It does not allocate IDs or change workspace state. */
export function CanvasNodeNameEditor({anchor,onCommit,onCancel,onCommitted}:CanvasNodeNameEditorProps){
  const [name,setName]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const inputRef=useRef<HTMLInputElement>(null);
  const inFlight=useRef(false),completed=useRef(false),composing=useRef(false);
  useEffect(()=>{inputRef.current?.focus();},[]);
  useEffect(()=>{if(error&&!busy)inputRef.current?.focus();},[error,busy]);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();event.stopPropagation();
    if(composing.current||inFlight.current||completed.current)return;
    inFlight.current=true;setBusy(true);setError('');
    try{await onCommit(name.trim()||'未命名节点');}
    catch(failure){
      inFlight.current=false;setBusy(false);
      setError(failure instanceof Error?failure.message:String(failure));
      return;
    }
    completed.current=true;inFlight.current=false;
    onCommitted();
  }
  function keyDown(event:KeyboardEvent<HTMLFormElement>){
    if(composing.current||event.nativeEvent.isComposing||event.keyCode===229){if(event.key==='Enter')event.preventDefault();event.stopPropagation();return;}
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      if(!inFlight.current&&!completed.current)onCancel();
    }else if(event.key==='Enter')event.stopPropagation();
  }
  return <form className="canvas-node-name-editor" aria-label="新建节点" aria-busy={busy}
    style={{left:`clamp(8px, ${anchor.x}px, max(8px, calc(100% - 260px)))`,top:`clamp(8px, ${anchor.y+12}px, max(8px, calc(100% - 130px)))`}}
    onSubmit={event=>void submit(event)} onKeyDown={keyDown}>
    <label className="canvas-node-name-editor__label">节点名称
      <input ref={inputRef} aria-label="节点名称" value={name} placeholder="未命名节点" disabled={busy}
        onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
        onChange={event=>setName(event.target.value)}/>
    </label>
    {error&&<p className="canvas-node-name-editor__error" role="alert">节点未创建：{error}</p>}
    <div className="canvas-node-name-editor__actions">
      <span>{busy?'正在创建…':'Enter 创建 · Esc 取消'}</span>
      <button type="button" disabled={busy} onClick={onCancel}>取消</button>
      <button type="submit" disabled={busy}>创建</button>
    </div>
  </form>;
}
