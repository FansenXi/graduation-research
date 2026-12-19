import {useLayoutEffect,useRef,useState} from 'react';
import type {KeyboardEvent} from 'react';

export type TopicDraftAction='child'|'sibling';
export type TopicDraft={id:string;action:TopicDraftAction;name:string;submitted:boolean};
export type TopicDraftSnapshot={items:TopicDraft[];paused:boolean;protected?:boolean};
export function useTopicDraftQueue(initial:TopicDraftSnapshot={items:[],paused:false}){
  const [state,setState]=useState<TopicDraftSnapshot>(()=>structuredClone(initial));
  const current=useRef(state),composing=useRef(false),focusNext=useRef<string|undefined>(undefined);
  function update(next:TopicDraftSnapshot){current.current=next;setState(next);}
  function append(action:TopicDraftAction){
    const item={id:crypto.randomUUID(),action,name:'',submitted:false};
    focusNext.current=item.id;update({...current.current,items:[...current.current.items,item]});
  }
  function edit(id:string,name:string){update({...current.current,items:current.current.items.map(item=>item.id===id?{...item,name,submitted:false}:item)});}
  function submit(id:string){update({...current.current,paused:false,protected:false,items:current.current.items.map(item=>item.id===id?{...item,submitted:!!item.name.trim()}:item)});}
  function pause(){if(!current.current.paused)update({...current.current,paused:true});}
  function resume(){update({...current.current,paused:false,protected:false});}
  function shift(){update({...current.current,protected:true,items:current.current.items.slice(1)});}
  function replace(next:TopicDraftSnapshot){update(structuredClone(next));}
  return {state,current,composing,focusNext,append,edit,submit,pause,resume,shift,replace};
}
export type TopicDraftQueue=ReturnType<typeof useTopicDraftQueue>;

/** Shared keyboard and composition behavior for the next editable topic. */
export function TopicDraftInputs({queue,firstBusy=false,firstLocked=false,editableFirst=false,firstLabel,onEscape}:{queue:TopicDraftQueue;firstBusy?:boolean;firstLocked?:boolean;editableFirst?:boolean;firstLabel?:string;onEscape?:()=>void}){
  const host=useRef<HTMLDivElement>(null),items=queue.state.items;
  useLayoutEffect(()=>{
    const id=queue.focusNext.current;if(!id)return;
    const input=host.current?.querySelector<HTMLInputElement>(`input[data-draft-id="${id}"]`);
    if(input){input.focus();queue.focusNext.current=undefined;}
  });
  function keyDown(event:KeyboardEvent<HTMLInputElement>,item:TopicDraft,index:number){
    if(queue.composing.current||event.nativeEvent.isComposing||event.keyCode===229){if(event.key==='Enter')event.preventDefault();event.stopPropagation();return;}
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(onEscape)onEscape();else queue.pause();return;}
    // A rejected head must go through the same retry as the form button.
    // Only retry from that draft, never from a later queued item.
    if(editableFirst&&event.key==='Enter'){
      event.preventDefault();event.stopPropagation();
      if(index===0&&!event.repeat&&item.name.trim())event.currentTarget.form?.requestSubmit();
      return;
    }
    if(index!==items.length-1)return;
    if(event.key==='Enter'&&!event.repeat){event.preventDefault();event.stopPropagation();if(queue.current.current.paused){if(item.submitted)queue.resume();else queue.submit(item.id);}else if(item.submitted)queue.append('sibling');else queue.submit(item.id);}
    else if(event.key==='Tab'&&!event.repeat&&item.submitted&&!queue.current.current.paused){event.preventDefault();event.stopPropagation();queue.append('child');}
  }
  return <div ref={host} data-topic-queue="true">{items.map((item,index)=>{
    const locked=index===0&&(firstBusy||firstLocked),old=index<items.length-1&&!(index===0&&editableFirst);
    return <label key={item.id}><span>{index===0&&firstBusy?'正在保存':item.action==='child'?'子主题名称':'同级主题名称'}</span>
      <input type="text" data-draft-id={item.id} aria-label={index===0&&firstLabel?firstLabel:item.action==='child'?'子主题名称':'同级主题名称'} value={item.name}
        readOnly={locked||old} onChange={event=>queue.edit(item.id,event.target.value)} onKeyDown={event=>keyDown(event,item,index)}
        onBlur={event=>{
          const target=event.relatedTarget;
          if(queue.focusNext.current&&target instanceof HTMLInputElement&&target.closest('[data-topic-queue]'))return;
          // Pointer-down moves focus to the form action before click. Do not
          // reflow an unsubmitted prompt underneath that pending click.
          if(items.length===1&&!item.submitted&&!locked&&target instanceof HTMLButtonElement&&
            target.form&&target.form===event.currentTarget.form)return;
          queue.pause();
        }}
        onCompositionStart={()=>{queue.composing.current=true;if(!locked&&!old)queue.edit(item.id,item.name);}}
        onCompositionEnd={()=>{queue.composing.current=false;}}/>
    </label>;
  })}</div>;
}
