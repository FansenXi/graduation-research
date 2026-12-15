import type {AuthoredDisplayLayout} from '../../../packages/layout-engine/src/authored-layout.js';
import {authoredLayoutKey,type AuthoredLayoutTask} from '../../../packages/spatial-engine/src/authored-layout-task.js';
import {planAuthoredLayerSettings} from '../../../packages/view-engine/src/authored-layer-layout.js';
import type {CanvasPlan} from './visibility-plan.js';

export type LayoutRequest={id:number;task:AuthoredLayoutTask};
export type LayoutResponse={id:number;layout:AuthoredDisplayLayout}|{id:number;error:string};
type Outcome=AuthoredDisplayLayout|undefined;
type Pending={id:number;key:string;result:Promise<Outcome>;resolve:(value:Outcome)=>void;reject:(error:Error)=>void};

/** The projection already contains complete hub membership. Drop workspace
 * data, label text, style metadata and opaque extension payloads at the port. */
export function canvasLayoutTask({plan:{base,registry},labels}:CanvasPlan):AuthoredLayoutTask{
  const {config}=base;
  const {nodes,edges}=registry.projection;
  const layers=config.layers.map(layer=>{
    const {id,name,visible,mailuoLayoutMode}=layer;
    const depth='mailuoLayerDepth' in layer?{mailuoLayerDepth:layer.mailuoLayerDepth}:{};
    return {id,name,visible,mailuoLayoutMode,...depth};
  });
  const nodeDisplays=config.nodeDisplays.map(({id,entityId,layerId,mailuoParentDisplayId,position})=>({
    id,entityId,layerId,mailuoParentDisplayId,position:position&&{x:position.x,y:position.y},
  }));
  return {viewId:base.view.id,unitScale:base.unitScale,config:{layers,nodeDisplays},graph:{nodes,edges},labels:{
    nodes:new Map([...labels.nodes].map(([id,{width,height}])=>[id,{width,height}])),
    edges:new Map([...labels.edges].map(([id,{width,height,scope}])=>[id,{width,height,scope}])),
  }};
}

export type PreparedLayout={key:string;result:Promise<Outcome>;layout?:AuthoredDisplayLayout};

/** A single owner per canvas scope. Keep at most one active computation and
 * one waiting input. Only the latest subscriber may publish the answer. */
export class CanvasLayoutChannel {
  private worker?:Worker;
  private port?:MessagePort;
  private active?:Pending;
  private waiting?:{pending:Pending;task:()=>AuthoredLayoutTask};
  private serial=0;
  private closed=false;
  constructor(private readonly create:()=>Worker){}

  /** While a layout preview awaits confirmation, the idle solver can work on
   * its geometry. The job has no authority to publish a scene or an edit. */
  prepareAutomatic(canvas:CanvasPlan,layerId:string):PreparedLayout|undefined{
    if(this.closed||this.active||this.waiting)return;
    const task=canvasLayoutTask(canvas);
    task.config=planAuthoredLayerSettings(task.config,layerId,'auto');
    const key=authoredLayoutKey(task);
    if(key===canvas.plan.base.layoutKey)return;
    const prepared:PreparedLayout={key,result:this.run(key,()=>task)};
    // A matching committed render consumes the original promise, including
    // errors. Rejection of an unaccepted preview cannot change the UI.
    void prepared.result.then(layout=>{prepared.layout=layout;},()=>{});
    return prepared;
  }

  run(key:string,task:()=>AuthoredLayoutTask):Promise<Outcome>{
    if(this.closed)return Promise.resolve(undefined);
    if(this.waiting?.pending.key===key)return this.waiting.pending.result;
    this.cancelWaiting();
    if(this.active?.key===key)return this.active.result;
    let resolve!:(value:Outcome)=>void,reject!:(error:Error)=>void;
    const result=new Promise<Outcome>((ok,fail)=>{resolve=ok;reject=fail;});
    this.waiting={pending:{id:++this.serial,key,result,resolve,reject},task};
    this.dispatch();
    return result;
  }
  cancelWaiting(){
    this.waiting?.pending.resolve(undefined);
    this.waiting=undefined;
  }
  private dispatch(){
    if(this.active||!this.waiting||this.closed)return;
    const {pending,task}=this.waiting;
    this.waiting=undefined;
    this.active=pending;
    try{
      if(!this.port){
        const worker=this.worker=this.create();
        // The bundled solver installs its own global worker message handler.
        // Transfer a private port once, before loading any solver code.
        const {port1,port2}=new MessageChannel();
        this.port=port1;
        port1.onmessage=({data}:MessageEvent<LayoutResponse>)=>{
          const current=this.active;
          if(!current||current.id!==data.id)return;
          this.active=undefined;
          if('error' in data)current.reject(new Error(data.error));
          else current.resolve(data.layout);
          this.dispatch();
        };
        // Script loading, CSP and clone failures fall back to the local solver.
        // A valid solver error is delivered above and is never retried.
        worker.onerror=event=>{event.preventDefault();this.close();};
        worker.onmessageerror=port1.onmessageerror=()=>this.close();
        worker.postMessage(null,[port2]);
      }
      this.port.postMessage({id:pending.id,task:task()} satisfies LayoutRequest);
    }catch{this.close();}
  }
  close(){
    this.closed=true;
    this.port?.close();
    this.port=undefined;
    this.worker?.terminate();
    this.worker=undefined;
    this.active?.resolve(undefined);
    this.active=undefined;
    this.cancelWaiting();
  }
}
