import {useState} from 'react';
import type {Frame} from './useFloatingFrame';
import type {WritingSession} from './topic-writing';

export type Placement='modal'|'floating'|'docked'|'folded';
export type WritingWindow={
  id:string;session:WritingSession;placement:Placement;dirty:boolean;conflict?:boolean;frame?:Frame;
};

/** One draft per shared record. Placement changes never replace the editor or
 * move its React subtree. The separate stack changes paint order only. */
export function useWritingWindows(){
  const [windows,setWindows]=useState<WritingWindow[]>([]);
  const [stack,setStack]=useState<string[]>([]);
  const [dock,setDock]=useState<string>();
  const current=windows.find(w=>w.id===dock&&w.placement==='docked');
  const pinned=windows.filter(w=>w.placement!=='modal');
  const floating=pinned.filter(w=>w.placement==='floating');
  const shelf=pinned.filter(w=>w.placement!=='floating');
  const patch=(id:string,next:Partial<WritingWindow>)=>setWindows(items=>
    items.map(item=>item.id===id?{...item,...next}:item));
  function raise(id:string){
    setStack(ids=>ids.at(-1)===id?ids:[...ids.filter(value=>value!==id),id]);
  }
  function place(id:string,placement:Placement){
    patch(id,{placement});
    if(placement==='docked')setDock(id);
    else setDock(active=>active===id?undefined:active);
    if(placement==='floating')raise(id);
  }
  function reveal(item:WritingWindow){
    if(item.placement==='docked')setDock(item.id);
    else if(item.placement==='folded')place(item.id,'floating');
    else raise(item.id);
  }
  function open(session:WritingSession,pin=false){
    const existing=session.record&&windows.find(w=>w.session.record?.id===session.record!.id);
    if(existing){reveal(existing);return;}
    const id=crypto.randomUUID();
    const item:WritingWindow={id,session,dirty:false,placement:pin?'floating':'modal'};
    setWindows(items=>[...items,item]);raise(id);
  }
  function close(id:string){
    setWindows(items=>items.filter(item=>item.id!==id));
    setStack(ids=>ids.filter(value=>value!==id));
    setDock(active=>active===id?undefined:active);
  }
  function restore(items:WritingWindow[]){
    setWindows(items);setStack(items.map(item=>item.id));
    setDock([...items].reverse().find(item=>item.placement==='docked')?.id);
  }
  function clear(){setWindows([]);setStack([]);setDock(undefined);}
  return {windows,pinned,floating,shelf,current,dirty:windows.some(w=>w.dirty),open,close,place,reveal,raise,
    stack,patch,clear,restore,showSelection:()=>setDock(undefined)};
}
