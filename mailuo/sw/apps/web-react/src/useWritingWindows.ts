import {useState} from 'react';
import type {WritingSession} from './topic-writing';

export type Placement='modal'|'floating'|'docked'|'folded';
export type WritingWindow={
  id:string;session:WritingSession;placement:Placement;dirty:boolean;index:number;conflict?:boolean;
};

/** One draft per shared record. Placement changes never replace the editor or
 * move its React subtree. The separate stack changes paint order only. */
export function useWritingWindows(){
  const [windows,setWindows]=useState<WritingWindow[]>([]);
  const [stack,setStack]=useState<string[]>([]);
  const [dock,setDock]=useState<string>();
  const current=windows.find(w=>w.id===dock&&w.placement==='docked');
  const pinned=windows.filter(w=>w.placement!=='modal');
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
    const used=new Set(windows.map(w=>w.index));
    let index=0;
    while(used.has(index))index++;
    const item:WritingWindow={id,index,session,dirty:false,placement:pin?'floating':'modal'};
    setWindows(items=>[...items,item]);raise(id);
  }
  function close(id:string){
    setWindows(items=>items.filter(item=>item.id!==id));
    setStack(ids=>ids.filter(value=>value!==id));
    setDock(active=>active===id?undefined:active);
  }
  function clear(){setWindows([]);setStack([]);setDock(undefined);}
  return {windows,pinned,shelf,current,dirty:windows.some(w=>w.dirty),open,close,place,reveal,raise,
    stack,patch,clear,showSelection:()=>setDock(undefined)};
}
