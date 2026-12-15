import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {FormEvent,KeyboardEvent} from 'react';
import {ProjectEditOutcomeError} from './project-service';
import type {EntityInputChannel,LiveInputReceipt} from './live-input-coordinator';
import './CanvasNodeNameEditor.css';

export interface CanvasNodeNameEditorProps {
  /** CSS-pixel position relative to the positioned canvas host. */
  anchor:{x:number;y:number};
  /** The host stages and persists the creation; reject to retain the draft. */
  onCommit:(name:string,input?:LiveInputReceipt<string>)=>void|Promise<void>;
  onCancel:()=>void;
  /** Remove the draft after the successful commit. */
  onCommitted:()=>void;
  pendingOutcome?:boolean;
  confirmed?:boolean;
  hideWhileSaving?:boolean;
  active?:boolean;
  onDraftInput?:()=>void;
  inputChannel?:EntityInputChannel;
  inputKey?:string;
}

/** A transient naming draft. It does not allocate IDs or change workspace state. */
export function CanvasNodeNameEditor({anchor,onCommit,onCancel,onCommitted,pendingOutcome=false,confirmed=false,onDraftInput,inputChannel,inputKey,hideWhileSaving=false,active=true}:CanvasNodeNameEditorProps){
  const [name,setName]=useState(()=>inputKey?inputChannel?.get(inputKey)??'':'');
  const [inputGroup]=useState(()=>crypto.randomUUID());
  // A long queue must not pin each previous render and its full list of items.
  const finish=useRef(onCommitted);
  finish.current=onCommitted;
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [uncertain,setUncertain]=useState(false);
  const inputRef=useRef<HTMLInputElement>(null);
  const formRef=useRef<HTMLFormElement>(null);
  const hidden=hideWhileSaving&&busy;
  useLayoutEffect(()=>{
    const form=formRef.current,host=form?.offsetParent;
    if(!form||!host)return;
    // Position the full form, including a possibly multiline error. Anchor it
    // below the click, flipping above it when the bottom status bar is near.
    const fit=()=>{
      const gap=14,margin=8;
      const maxLeft=host.clientWidth-form.offsetWidth-margin;
      const maxTop=host.clientHeight-form.offsetHeight-40;
      const below=anchor.y+gap;
      form.style.left=Math.max(margin,Math.min(maxLeft,anchor.x-form.offsetWidth/2))+'px';
      form.style.top=Math.max(margin,Math.min(maxTop,below<=maxTop?below:anchor.y-gap-form.offsetHeight))+'px';
    };
    fit();
    const observer=new ResizeObserver(fit);
    observer.observe(host);observer.observe(form);
    return ()=>observer.disconnect();
  },[anchor,hidden,active]);
  const inFlight=useRef(false),completed=useRef(false),composing=useRef(false);
  useEffect(()=>{if(active)inputRef.current?.focus();},[active]);
  useEffect(()=>{if(error&&!busy)inputRef.current?.focus();},[error,busy]);
  useEffect(()=>{if(!pendingOutcome&&!confirmed&&uncertain){setError('');setUncertain(false);}},[pendingOutcome,confirmed,uncertain]);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();event.stopPropagation();
    if(composing.current||inFlight.current||completed.current||pendingOutcome||confirmed)return;
    inFlight.current=true;setBusy(true);setError('');
    const input=inputKey?inputChannel?.receipt(inputKey):undefined;
    try{await onCommit(name.trim()||'未命名节点',input);if(input)inputChannel?.settle(input,'applied');}
    catch(failure){
      inFlight.current=false;setBusy(false);
      setUncertain(failure instanceof ProjectEditOutcomeError);
      setError(failure instanceof Error?failure.message:String(failure));
      return;
    }
    completed.current=true;inFlight.current=false;
    inputChannel?.close(inputGroup);
    finish.current();
  }
  function keyDown(event:KeyboardEvent<HTMLFormElement>){
    if(composing.current||event.nativeEvent.isComposing||event.keyCode===229){if(event.key==='Enter')event.preventDefault();event.stopPropagation();return;}
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      if(!inFlight.current&&!completed.current&&!pendingOutcome){if(inputKey)inputChannel?.delete(inputKey);inputChannel?.close(inputGroup);onCancel();}
    }else if(event.key==='Enter')event.stopPropagation();
  }
  if(hidden)return null;
  return <form ref={formRef} className="canvas-node-name-editor" aria-label="新建节点" aria-busy={busy}
    onSubmit={event=>void submit(event)} onKeyDown={keyDown}>
    <label className="canvas-node-name-editor__label">节点名称
      <input ref={inputRef} aria-label="节点名称" value={name} placeholder="未命名节点" disabled={busy} readOnly={confirmed||pendingOutcome}
        onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
        onChange={event=>{setName(event.target.value);if(inputKey){const staged=inputChannel?.receipt(inputKey);if(staged)inputChannel?.settle(staged,'applied');inputChannel?.accept(inputKey,inputGroup,event.target.value,composing.current);}onDraftInput?.();}}/>
    </label>
    {error&&!confirmed&&<p className="canvas-node-name-editor__error" role="alert">{uncertain?error:`节点未创建：${error}`}</p>}
    {confirmed&&<p role="status">节点已创建</p>}
    <div className="canvas-node-name-editor__actions">
      <span>{busy?'正在创建…':confirmed?'':'Enter 创建 · Esc 取消'}</span>
      <button type="button" disabled={busy||pendingOutcome} onClick={()=>{if(inputKey)inputChannel?.delete(inputKey);inputChannel?.close(inputGroup);onCancel();}}>{confirmed?'关闭':'取消'}</button>
      {!confirmed&&<button type="submit" disabled={busy||pendingOutcome}>创建</button>}
    </div>
  </form>;
}
