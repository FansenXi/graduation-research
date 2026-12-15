import {previewNodeDisplayOffset} from '../../../../packages/view-engine/src/node-display-position.js';
import {createDragPreview} from './drag-preview.js';

type Point={x:number;y:number};
type Target={renderId:string;nodeDisplayId:string;position:Point};
type Move={targets:Target[];delta:Point};
type Stroke=Move&{start:Point;base:Map<string,Point>;renderIds:string[]};
type Sequence={
  scope:string;revision:number;released:Map<string,Point>;queue:Move[];
  active?:Stroke;
};

// Released strokes keep their own undo boundaries. Only the first stroke
// may contact the service. The next starts at the visible position, even
// while the previous request or the replacement layout is outstanding.
export function createDragQueue(){
  const preview=createDragPreview();
  let sequence:Sequence|undefined;
  function reset(){
    sequence=undefined;
    preview.update(undefined);
  }
  function show(s:Sequence,positions=s.released){
    preview.update(positions.size?{scope:s.scope,positions}:undefined);
  }
  function cancel(){
    const s=sequence;
    if(!s?.active)return;
    delete s.active;
    if(!s.released.size)reset();else show(s);
  }
  return {
    preview,cancel,
    get active(){return !!sequence?.active;},
    get pending(){return !!sequence?.queue.length;},
    begin(scope:string,revision:number,start:Point,nodes:Target[]){
      if(sequence&&(sequence.scope!==scope||sequence.revision!==revision)){
        if(sequence.queue.length)throw Error('视图已变化，请重新移动。');
        reset();
      }
      const s:Sequence=sequence??={scope,revision,released:new Map(),queue:[]};
      const targets=nodes.map(node=>({...node,position:{...s.released.get(node.renderId)??node.position}}));
      s.active={targets,start,base:new Map(targets.map(t=>[t.renderId,t.position])),
        renderIds:targets.map(t=>t.renderId),delta:{x:0,y:0}};
    },
    move(point:Point){
      const s=sequence,stroke=s?.active;
      if(!s||!stroke)return;
      const delta={x:point.x-stroke.start.x,y:point.y-stroke.start.y};
      const positions=previewNodeDisplayOffset(stroke.base,stroke.renderIds,delta);
      for(const [id,p] of s.released)if(!positions.has(id))positions.set(id,p);
      stroke.delta=delta;
      show(s,positions);
    },
    // A cancelled click never clears another stroke's outstanding preview.
    async end(commit:boolean,publish:(move:Move,scope:string,revision:number,owns:()=>boolean)=>Promise<boolean>){
      const s=sequence,stroke=s?.active;
      if(!s||!stroke)return;
      if(!commit||!stroke.delta.x&&!stroke.delta.y){cancel();return;}
      delete s.active;
      for(const [id,p] of preview.read()!.positions)s.released.set(id,p);
      s.queue.push({targets:stroke.targets,delta:stroke.delta});
      if(s.queue.length>1)return;
      const owns=()=>sequence===s;
      try{
        while(owns()&&s.queue.length){
          const accepted=await publish(s.queue[0]!,s.scope,s.revision,owns);
          if(!owns())return;
          if(!accepted){reset();return;}
          s.revision++;
          s.queue.shift();
        }
      }catch(error){
        if(!owns())return;
        reset();
        throw error;
      }
    },
    // A superseding edit (including undo) can skip a complete layout.
    // Never wait for the coordinates of a revision that is no longer current.
    reconcile(scope:string|undefined,revision:number|undefined,positions:ReadonlyMap<string,Point>|undefined,failed:boolean){
      const s=sequence;
      if(!s)return;
      if(scope!==s.scope||failed){reset();return;}
      if(s.queue.length)return;
      if(revision!==s.revision){reset();return;}
      if(s.active||!positions)return;
      for(const [id,point] of s.released){
        const actual=positions.get(id);
        if(actual&&(actual.x!==point.x||actual.y!==point.y))return;
      }
      reset();
    },
  };
}
