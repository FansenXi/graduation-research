import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {FormEvent,KeyboardEvent} from 'react';
import './CanvasRenameDialog.css';

export type RenameNextTopic={name:string;submit:boolean};
/** A name change and, if the author starts one while it saves, its next child draft. */
export function CanvasRenameDialog({initial,occurrences,onCommit,onCancel,onCommitted,pendingOutcome,onRecover}:{
  initial:string;occurrences:number;onCommit:(name:string)=>Promise<void>;onCancel:()=>void;
  onCommitted:(next?:RenameNextTopic)=>boolean;pendingOutcome:boolean;
  onRecover:()=>Promise<'committed'|'not-committed'|undefined>;
}){
  const [name,setName]=useState(initial),[error,setError]=useState(''),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false);
  const [next,setNext]=useState<string|undefined>();
  const nextDraft=useRef<{name:string;submit:boolean;paused:boolean}|undefined>(undefined);
  const input=useRef<HTMLInputElement>(null),nextInput=useRef<HTMLInputElement>(null),form=useRef<HTMLFormElement>(null),recovery=useRef<HTMLButtonElement>(null);
  const composing=useRef(false),nextComposing=useRef(false),running=useRef(false);
  useLayoutEffect(()=>{
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    input.current?.focus();input.current?.select();
    return ()=>{
      const owned=document.activeElement===document.body||form.current?.contains(document.activeElement);
      if(owned&&previous)queueMicrotask(()=>{if(previous.isConnected&&document.activeElement===document.body)previous.focus({preventScroll:true});});
    };
  },[]);
  useLayoutEffect(()=>{if(next!==undefined&&running.current)nextInput.current?.focus();},[next===undefined]);
  useEffect(()=>{if(error&&!busy&&(document.activeElement===document.body||form.current?.contains(document.activeElement)))
    (pendingOutcome?recovery.current:nextDraft.current?nextInput.current:input.current)?.focus();},[error,busy,pendingOutcome]);
  function finish(automatic:boolean){
    const draft=nextDraft.current;
    const owned=!!form.current?.contains(document.activeElement);
    if(draft){
      if(nextComposing.current){draft.submit=false;setConfirmed(true);return;}
      if(automatic&&(document.activeElement!==nextInput.current||draft.paused)){draft.submit=false;setConfirmed(true);return;}
      if(!onCommitted({name:draft.name,submit:automatic&&draft.submit})){draft.submit=false;setConfirmed(true);setError('原主题或项目已变化，子主题内容仍保留。');return;}
    }else if(owned)onCommitted();
    onCancel();
  }
  async function submit(event:FormEvent){
    event.preventDefault();event.stopPropagation();
    if(composing.current||running.current||pendingOutcome)return;
    if(confirmed){finish(false);return;}
    if(form.current?.contains(document.activeElement))(nextDraft.current?nextInput.current:input.current)?.focus();
    running.current=true;setBusy(true);setError('');
    try{await onCommit(name);finish(true);}catch(failure){if(nextDraft.current)nextDraft.current.submit=false;setError(failure instanceof Error?failure.message:String(failure));}
    finally{running.current=false;setBusy(false);}
  }
  function keyDown(event:KeyboardEvent<HTMLFormElement>){
    if(composing.current||nextComposing.current||event.nativeEvent.isComposing||event.keyCode===229){
      if(event.key==='Enter')event.preventDefault();event.stopPropagation();return;
    }
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      if(nextDraft.current){nextDraft.current.submit=false;nextDraft.current.paused=true;if(!running.current&&!pendingOutcome&&!confirmed)input.current?.focus();}
      else if(!running.current&&!pendingOutcome)onCancel();
    }else if(event.key==='Enter'){
      event.stopPropagation();
      if(event.target===nextInput.current){event.preventDefault();if(nextDraft.current)nextDraft.current.submit=!!nextDraft.current.name.trim();if(confirmed)finish(false);}
    }else if(event.key==='Tab'){
      if(running.current&&!event.shiftKey&&event.target===input.current&&!nextDraft.current){
        event.preventDefault();nextDraft.current={name:'',submit:false,paused:false};setNext('');return;
      }
      const controls=[...form.current!.querySelectorAll<HTMLElement>('input:not(:disabled),button:not(:disabled)')];
      const index=controls.indexOf(document.activeElement as HTMLElement);
      if(controls.length&&(event.shiftKey&&index<=0||!event.shiftKey&&index===controls.length-1)){
        event.preventDefault();controls[event.shiftKey?controls.length-1:0]!.focus();
      }
    }
  }
  async function recover(){
    if(running.current)return;
    if(form.current?.contains(document.activeElement))(nextDraft.current?nextInput.current:input.current)?.focus();
    running.current=true;setBusy(true);setError('');
    try{const result=await onRecover();if(result==='committed')finish(false);else if(!result)setError('无法确认操作结果，请保留输入并重试。');}
    catch(failure){if(nextDraft.current)nextDraft.current.submit=false;setError(failure instanceof Error?failure.message:String(failure));}
    finally{running.current=false;setBusy(false);}
  }
  return <div className="canvas-rename-backdrop">
    <form ref={form} className="canvas-rename-dialog" role="dialog" aria-modal="true" aria-label="重命名节点" aria-busy={busy}
      onSubmit={event=>void submit(event)} onKeyDown={keyDown}>
      <label>节点名称<input ref={input} value={name} readOnly={pendingOutcome||busy||confirmed}
        onChange={event=>setName(event.target.value)} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}/></label>
      {next!==undefined&&<label>子主题名称<input ref={nextInput} value={next} onBlur={()=>{if(nextDraft.current){nextDraft.current.submit=false;nextDraft.current.paused=true;}}} onChange={event=>{const value=event.target.value;setNext(value);if(nextDraft.current){nextDraft.current.name=value;nextDraft.current.submit=false;nextDraft.current.paused=false;}}}
        onCompositionStart={()=>{nextComposing.current=true;if(nextDraft.current)nextDraft.current.submit=false;}} onCompositionEnd={()=>{nextComposing.current=false;}}/></label>}
      {busy&&<p role="status">正在保存名称{next!==undefined?'，可继续填写子主题':''}。</p>}
      {confirmed&&<p role="status">名称已保存。请继续处理保留的子主题。</p>}
      {occurrences>1&&<p>这条记录在 {occurrences} 处显示，改名后会同步更新。</p>}
      {error&&<p role="alert">{error}</p>}
      <div>{confirmed?<><button type="button" onClick={onCancel}>放弃子主题</button><button type="submit">继续添加子主题</button></>:pendingOutcome?<button ref={recovery} type="button" disabled={busy} onClick={()=>void recover()}>重新读取项目</button>:<>
        <button type="button" disabled={busy} onClick={onCancel}>取消</button>
        <button type="submit" disabled={busy}>{next!==undefined?'保存名称':'保存'}</button>
      </>}</div>
    </form>
  </div>;
}
