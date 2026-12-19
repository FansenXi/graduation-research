import {useWritingPrompt} from './useWritingPrompt';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {FormEvent,KeyboardEvent} from 'react';
import {TopicDraftInputs,useTopicDraftQueue} from './topic-draft-queue';
import type {TopicDraftSnapshot} from './topic-draft-queue';
import './CanvasRenameDialog.css';

export function CanvasRenameDialog({renderId,initial,occurrences,onCommit,onCancel,onCommitted,pendingOutcome,onRecover}:{
  renderId?:string;initial:string;occurrences:number;onCommit:(name:string)=>Promise<void>;onCancel:()=>void;
  onCommitted:(next?:TopicDraftSnapshot)=>boolean;pendingOutcome:boolean;
  onRecover:()=>Promise<'committed'|'not-committed'|undefined>;
}){
  const [name,setName]=useState(initial),[error,setError]=useState(''),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false);
  const queue=useTopicDraftQueue();
  const input=useRef<HTMLInputElement>(null),form=useRef<HTMLFormElement>(null),recovery=useRef<HTMLButtonElement>(null);
  const composing=useRef(false),running=useRef(false);
  useLayoutEffect(()=>{
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    input.current?.focus();input.current?.select();
    return ()=>{
      const owned=document.activeElement===document.body||form.current?.contains(document.activeElement);
      if(owned&&previous)queueMicrotask(()=>{if(previous.isConnected&&document.activeElement===document.body)previous.focus({preventScroll:true});});
    };
  },[]);
  useWritingPrompt(form,renderId);
  useEffect(()=>{if(error&&!busy&&(document.activeElement===document.body||form.current?.contains(document.activeElement)))
    (pendingOutcome?recovery.current:form.current?.querySelector<HTMLInputElement>('[data-topic-queue] input:last-of-type')??input.current)?.focus();},[error,busy,pendingOutcome]);
  function finish(automatic:boolean){
    const draft=queue.current.current;
    const owned=!!form.current?.contains(document.activeElement);
    if(draft.items.length){
      const focused=!!(document.activeElement instanceof Element&&document.activeElement.closest('[data-topic-queue]'));
      if(queue.composing.current||automatic&&(!focused||draft.paused)){queue.pause();setConfirmed(true);return;}
      const next=structuredClone(draft);next.protected=automatic;if(!automatic)next.paused=true;
      if(!onCommitted(next)){queue.pause();setConfirmed(true);setError('原主题或项目已变化，子主题内容仍保留。');return;}
    }else if(owned)onCommitted();
    onCancel();
  }
  async function submit(event:FormEvent){
    event.preventDefault();event.stopPropagation();
    if(composing.current||running.current||pendingOutcome)return;
    if(confirmed){finish(false);return;}
    if(form.current?.contains(document.activeElement)&&!queue.current.current.items.length)input.current?.focus();
    running.current=true;setBusy(true);setError('');
    try{await onCommit(name);finish(true);}catch(failure){queue.pause();setError(failure instanceof Error?failure.message:String(failure));}
    finally{running.current=false;setBusy(false);}
  }
  function keyDown(event:KeyboardEvent<HTMLFormElement>){
    if(composing.current||event.nativeEvent.isComposing||event.keyCode===229){if(event.key==='Enter')event.preventDefault();event.stopPropagation();return;}
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      if(queue.current.current.items.length)queue.pause();else if(!running.current&&!pendingOutcome)onCancel();
    }else if(event.key==='Enter')event.stopPropagation();
    else if(event.key==='Tab'){
      if(running.current&&!event.shiftKey&&event.target===input.current&&!queue.current.current.items.length){event.preventDefault();queue.append('child');return;}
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
    try{const result=await onRecover();if(result==='committed')finish(false);else if(!result)setError('无法确认操作结果，请保留输入并重试。');}
    catch(failure){queue.pause();setError(failure instanceof Error?failure.message:String(failure));}
    finally{running.current=false;setBusy(false);}
  }
  const quick=occurrences===1&&!error&&!queue.state.items.length&&!pendingOutcome&&!confirmed&&!busy;
  return <div className="canvas-rename-backdrop">
    <form ref={form} className="canvas-rename-dialog" data-quick={quick||undefined} role="dialog" aria-modal="true" aria-label="重命名节点" aria-busy={busy} onSubmit={event=>void submit(event)} onKeyDown={keyDown}>
      <label>节点名称<input ref={input} value={name} readOnly={pendingOutcome||busy||confirmed}
        onChange={event=>setName(event.target.value)} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}/></label>
      {!!queue.state.items.length&&<TopicDraftInputs queue={queue}/>}
      {busy&&<p role="status">正在保存名称{queue.state.items.length?'，可继续填写主题':''}。</p>}
      {confirmed&&<p role="status">名称已保存。请继续处理保留的主题。</p>}
      {occurrences>1&&<p>这条记录在 {occurrences} 处显示，改名后会同步更新。</p>}
      {error&&<p role="alert">{error}</p>}
      <div>{confirmed?<><button type="button" onClick={onCancel}>放弃子主题</button><button type="submit">继续添加子主题</button></>:pendingOutcome?<button ref={recovery} type="button" disabled={busy} onClick={()=>void recover()}>重新读取项目</button>:<>
        <button type="button" disabled={busy} onClick={onCancel}>取消</button>
        <button type="submit" disabled={busy}>{queue.state.items.length?'保存名称':'保存'}</button>
      </>}</div>
    </form>
  </div>;
}
