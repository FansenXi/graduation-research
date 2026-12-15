import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {FormEvent,KeyboardEvent} from 'react';
import './CanvasRenameDialog.css';

/** A single explicit edit: the name is only published after confirmation. */
export function CanvasRenameDialog({initial,occurrences,onCommit,onCancel,pendingOutcome,onRecover}:{
  initial:string;occurrences:number;onCommit:(name:string)=>Promise<void>;onCancel:()=>void;pendingOutcome:boolean;
  onRecover:()=>Promise<'committed'|'not-committed'|undefined>;
}){
  const [name,setName]=useState(initial),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const input=useRef<HTMLInputElement>(null),form=useRef<HTMLFormElement>(null),recovery=useRef<HTMLButtonElement>(null),composing=useRef(false),running=useRef(false);
  useLayoutEffect(()=>{
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    input.current?.focus();input.current?.select();
    return ()=>{if(previous?.isConnected&&(document.activeElement===document.body||form.current?.contains(document.activeElement)))previous.focus({preventScroll:true});};
  },[]);
  useEffect(()=>{if(error&&!busy)(pendingOutcome?recovery.current:input.current)?.focus();},[error,busy,pendingOutcome]);
  async function submit(event:FormEvent){
    event.preventDefault();event.stopPropagation();
    if(composing.current||running.current||pendingOutcome)return;
    running.current=true;setBusy(true);setError('');
    try{await onCommit(name);onCancel();}catch(failure){setError(failure instanceof Error?failure.message:String(failure));}
    finally{running.current=false;setBusy(false);}
  }
  function keyDown(event:KeyboardEvent<HTMLFormElement>){
    if(composing.current||event.nativeEvent.isComposing||event.keyCode===229){
      if(event.key==='Enter')event.preventDefault();event.stopPropagation();return;
    }
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();if(!running.current&&!pendingOutcome)onCancel();
    }else if(event.key==='Enter')event.stopPropagation();
    else if(event.key==='Tab'){
      const controls=[...form.current!.querySelectorAll<HTMLElement>('input:not(:disabled),button:not(:disabled)')];
      const index=controls.indexOf(document.activeElement as HTMLElement);
      if(controls.length&&(event.shiftKey&&index<=0||!event.shiftKey&&index===controls.length-1)){
        event.preventDefault();controls[event.shiftKey?controls.length-1:0]!.focus();
      }
    }
  }
  async function recover(){
    if(running.current)return;
    running.current=true;setBusy(true);setError('');
    try{const result=await onRecover();if(result==='committed')onCancel();else if(!result)setError('无法确认操作结果，请保留输入并重试。');}
    catch(failure){setError(failure instanceof Error?failure.message:String(failure));}
    finally{running.current=false;setBusy(false);}
  }
  return <div className="canvas-rename-backdrop">
    <form ref={form} className="canvas-rename-dialog" role="dialog" aria-modal="true" aria-label="重命名节点" aria-busy={busy}
      onSubmit={event=>void submit(event)} onKeyDown={keyDown}>
      <label>节点名称<input ref={input} value={name} readOnly={pendingOutcome} disabled={busy}
        onChange={event=>setName(event.target.value)} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}/></label>
      {occurrences>1&&<p>这条记录在 {occurrences} 处显示，改名后会同步更新。</p>}
      {error&&<p role="alert">{error}</p>}
      <div>{pendingOutcome?<button ref={recovery} type="button" disabled={busy} onClick={()=>void recover()}>重新读取项目</button>:<>
        <button type="button" disabled={busy} onClick={onCancel}>取消</button>
        <button type="submit" disabled={busy}>保存</button>
      </>}</div>
    </form>
  </div>;
}
