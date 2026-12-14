import {useCallback,useEffect,useImperativeHandle,useLayoutEffect,useRef,useState} from 'react';
import type {Ref,RefObject} from 'react';
import type {CanvasNodeTarget} from '../../../packages/workspace-commands/src/canvas-node-create.js';
import type {EntityInputChannel,LiveInputReceipt} from './live-input-coordinator';
import type {CanvasRef} from './spatial/canvas-frames';
import {trackCreationMarker} from './canvas-creation-marker';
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
  canvas:CanvasRef;handoff:RefObject<HandoffHandle|null>;handle:Ref<CanvasCreationHandle>;initial:CanvasCreateDraft;session:string;viewId:string;
  inputChannel:EntityInputChannel;pendingOutcome:boolean;confirmed:boolean;
  onDraftInput:()=>void;onReset:()=>void;onEmpty:()=>void;
  onCommit:(draft:CanvasCreateDraft,name:string,input?:LiveInputReceipt<string>)=>Promise<string>;
  revision:()=>number|undefined;
};

function PendingNode({draft,name,canvas,publication,finish}:{
  draft:CanvasCreateDraft;name:string;canvas:CanvasRef;publication?:Published;finish?:(item:Published)=>void;
}){
  const marker=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>trackCreationMarker(marker.current!,canvas,draft,publication&&finish?
    {renderId:publication.renderId,finish:()=>finish(publication)}:undefined),[draft,canvas,publication,finish]);
  return <div className="pending-node" ref={marker} data-state="saving" role="status"
    aria-label={name+'，正在创建'} style={{left:draft.anchor.x,top:draft.anchor.y}}>
    <span>{name}</span>
  </div>;
}

type Published={renderId:string;draft:CanvasCreateDraft;name:string};
export type HandoffHandle={show:(marker:Published)=>void};

// Publishing a revision and drawing its projection are independent. Keep the
// submitted point until its first scene frame without stalling the next write.
export function CanvasCreationHandoff({handle,canvas}:{handle:Ref<HandoffHandle>;canvas:CanvasRef}){
  const [markers,setMarkers]=useState<Published[]>([]);
  useImperativeHandle(handle,()=>({show:marker=>setMarkers(current=>[...current,marker])}),[]);
  const finish=useCallback((item:Published)=>setMarkers(current=>current.filter(other=>other!==item)),[]);
  return <>{markers.map(item=><PendingNode key={item.renderId} canvas={canvas} draft={item.draft}
    name={item.name} publication={item} finish={finish}/>)}</>;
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
      {item.submission&&<PendingNode canvas={props.canvas} draft={draft} name={item.submission.name}/>}
      <CanvasNodeNameEditor anchor={draft.anchor} hideWhileSaving active={!paused}
        inputChannel={props.inputChannel} inputKey={JSON.stringify([props.session,props.viewId,draft.target,draft.position,item.id])}
        onDraftInput={index===0?props.onDraftInput:undefined}
        pendingOutcome={index===0&&props.pendingOutcome} confirmed={index===0&&props.confirmed}
        onCommit={(name,input)=>submit(item,name,input)} onCancel={()=>finish(item)} onCommitted={()=>finish(item)}/>
    </div>;
  })}</>;
}
