import {useEffect,useImperativeHandle,useLayoutEffect,useRef,useState} from 'react';
import type {Ref,RefObject} from 'react';
import type {CanvasNodeTarget} from '../../../packages/workspace-commands/src/canvas-node-create.js';
import type {EntityInputChannel,LiveInputReceipt} from './live-input-coordinator';
import type {SpatialHandle} from './spatial/contracts';
import {CanvasNodeNameEditor} from './CanvasNodeNameEditor';

type Point={x:number;y:number};
export type CanvasCreateDraft={
  viewScope:string;anchor:Point;position:Point;target:CanvasNodeTarget;revision:number;
  project?:()=>Point|null;
};
export type CanvasCreationHandle={place:(draft:CanvasCreateDraft)=>void};
type Submission={name:string;input?:LiveInputReceipt<string>;resolve:()=>void;reject:(error:unknown)=>void};
type Item={id:string;draft:CanvasCreateDraft;submission?:Submission};
type Props={
  handoff:RefObject<HandoffHandle|null>;handle:Ref<CanvasCreationHandle>;initial:CanvasCreateDraft;session:string;viewId:string;
  inputChannel:EntityInputChannel;pendingOutcome:boolean;confirmed:boolean;
  onDraftInput:()=>void;onReset:()=>void;onEmpty:()=>void;
  onCommit:(draft:CanvasCreateDraft,name:string,input?:LiveInputReceipt<string>)=>Promise<string>;
  revision:()=>number|undefined;
};

function PendingNode({draft,name}:{draft:CanvasCreateDraft;name:string}){
  const marker=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const el=marker.current!,host=el.offsetParent,label=el.firstElementChild;
    if(!host||!label)return;
    let width=host.clientWidth,labelWidth=label.clientWidth,frame=0;
    const observer=new ResizeObserver(()=>{
      width=host.clientWidth;
      if(label.clientWidth)labelWidth=label.clientWidth;
    });
    observer.observe(host);observer.observe(label);
    let previous:Point|undefined,previousWidth=0,previousLabel=0;
    const sync=()=>{
      const p=draft.project?draft.project():draft.anchor;
      if(el.hidden===!!p)el.hidden=!p;
      if(p&&(previous?.x!==p.x||previous.y!==p.y||width!==previousWidth||labelWidth!==previousLabel)){
        const left=Math.max(4,Math.min(width-labelWidth-4,p.x-labelWidth/2));
        el.style.left=p.x+'px';el.style.top=p.y+'px';
        el.style.setProperty('--label-offset',left-p.x+'px');
        el.toggleAttribute('data-below',p.y<42);
        previous=p;previousWidth=width;previousLabel=labelWidth;
      }
      frame=requestAnimationFrame(sync);
    };
    sync();
    return ()=>{cancelAnimationFrame(frame);observer.disconnect();};
  },[draft]);
  return <div className="pending-node" ref={marker} data-state="saving" role="status"
    aria-label={name+'，正在创建'} style={{left:draft.anchor.x,top:draft.anchor.y}}>
    <span>{name}</span>
  </div>;
}

type Published={renderId:string;draft:CanvasCreateDraft;name:string};
export type HandoffHandle={show:(marker:Published)=>void};

// Publishing a revision and drawing its projection are independent. Keep the
// submitted point until its first scene frame without stalling the next write.
export function CanvasCreationHandoff({handle,canvas}:{handle:Ref<HandoffHandle>;canvas:RefObject<SpatialHandle|null>}){
  const [markers,setMarkers]=useState<Published[]>([]);
  useImperativeHandle(handle,()=>({show:marker=>setMarkers(current=>[...current,marker])}),[]);
  useEffect(()=>{
    if(!markers.length)return;
    let frame=0;
    const check=()=>{
      const ready=markers.filter(item=>canvas.current?.hasDisplayFrame(item.renderId));
      if(ready.length)setMarkers(current=>current.filter(item=>!ready.includes(item)));
      else frame=requestAnimationFrame(check);
    };
    frame=requestAnimationFrame(check);
    // Filtered, deleted or offscreen displays may never acquire a frame.
    const expiry=setTimeout(()=>setMarkers(current=>current.filter(item=>!markers.includes(item))),2000);
    return ()=>{cancelAnimationFrame(frame);clearTimeout(expiry);};
  },[markers,canvas]);
  return <>{markers.map(item=><PendingNode key={item.renderId} draft={item.draft} name={item.name}/>)}</>;
}

// Keep unsaved intents small. Never queue an editor snapshot or a publication
// closure per click. Only the head obtains a preview against the last receipt.
export function CanvasCreationSession(props:Props){
  const [items,setItems]=useState<Item[]>(()=>[{id:crypto.randomUUID(),draft:props.initial}]);
  const list=useRef(items);
  const revision=useRef(props.initial.revision);
  const running=useRef<Submission|undefined>(undefined);
  function update(next:Item[]){
    list.current=next;setItems(next);
    if(!next.length)props.onEmpty();
  }
  useImperativeHandle(props.handle,()=>({
    place(draft){
      const queue=list.current;
      if(props.pendingOutcome||props.confirmed||!queue.length||queue.some(item=>!item.submission))return;
      update([...queue,{id:crypto.randomUUID(),draft}]);
    },
  }));
  function submit(item:Item,name:string,input?:LiveInputReceipt<string>){
    return new Promise<void>((resolve,reject)=>{
      update(list.current.map(entry=>entry.id!==item.id?entry:{...entry,submission:{name,input,resolve,reject}}));
    });
  }
  const head=items[0];
  useEffect(()=>{
    const job=head?.submission;
    if(!job||running.current||props.pendingOutcome||props.confirmed)return;
    running.current=job;
    // Start in a passive effect so a submitted label is immediately paintable.
    void props.onCommit({...head.draft,revision:revision.current},job.name,job.input).then(renderId=>{
      props.handoff.current?.show({renderId,draft:head.draft,name:job.name});
      revision.current=props.revision()??revision.current;
      job.resolve();
    },error=>{
      running.current=undefined;
      update(list.current.map(entry=>entry.submission!==job?entry:{...entry,submission:undefined}));
      job.reject(error);
    });
  },[head,props.pendingOutcome,props.confirmed]);
  function finish(item:Item){
    if(item.id===list.current[0]?.id){
      if(props.confirmed)revision.current=props.revision()??revision.current;
      running.current=undefined;
      props.onReset();
    }
    update(list.current.filter(entry=>entry.id!==item.id));
  }
  return <>{items.map((item,index)=>{
    const draft=item.draft;
    const editing=!item.submission;
    // A rejected earlier name has priority. Keep a later half-typed name
    // mounted and restore it when the author resolves the rejected edit.
    const paused=index>0&&!head?.submission;
    return <div key={item.id} hidden={paused&&editing}>
      {item.submission&&<PendingNode draft={draft} name={item.submission.name}/>}
      <CanvasNodeNameEditor anchor={draft.anchor} hideWhileSaving active={!paused}
        inputChannel={props.inputChannel} inputKey={JSON.stringify([props.session,props.viewId,draft.target,draft.position,item.id])}
        onDraftInput={index===0?props.onDraftInput:undefined}
        pendingOutcome={index===0&&props.pendingOutcome} confirmed={index===0&&props.confirmed}
        onCommit={(name,input)=>submit(item,name,input)} onCancel={()=>finish(item)} onCommitted={()=>finish(item)}/>
    </div>;
  })}</>;
}
