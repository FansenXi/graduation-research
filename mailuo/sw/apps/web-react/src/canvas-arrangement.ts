import {layoutWithoutSolver,type AuthoredDisplayLayout,type Position} from '../../../packages/layout-engine/src/index.js';
import {allDisplaysPositioned} from '../../../packages/spatial-engine/src/authored-layout-task.js';
import {refineAuthoredLayout} from '../../../packages/spatial-engine/src/authored-layout-refinement.js';
import type {CanvasPlan} from './visibility-plan.js';

export type PlacedCanvas=CanvasPlan&{placed:AuthoredDisplayLayout;retained:boolean};
type Positions=ReadonlyMap<string,Position>;

// Relations, captions, visibility and selection change how we draw the
// current arrangement. New displays, reparenting or moving a display give
// the automatic solver a new placement problem. No record text in this key.
function structure({scope,plan:{base:{config,unitScale}}}:CanvasPlan){
  return JSON.stringify([scope,unitScale,
    config.layers.map(l=>[l.id,l.mailuoLayoutMode,'mailuoLayerDepth' in l?l.mailuoLayerDepth:null,
      'mailuoLayerSpace' in l?l.mailuoLayerSpace:null]),
    config.nodeDisplays.map(n=>[n.id,n.entityId,n.layerId,n.position?.x,n.position?.y,n.fixed,n.mailuoParentDisplayId,n.mailuoTopicSide])]);
}

const storageKey=(session:string)=>'mailuo.canvas-arrangement.v1:'+session;
const limit=256*1024;

// Retain at most the last working view per local project, on navigation
// only. This preference cannot change the document's automatic layout mode,
// manual positions, history or exported file.
export function rememberArrangement(session:string,canvas:PlacedCanvas|undefined){
  try{
    const key=storageKey(session);
    if(canvas?.retained){
      const points=canvas.plan.base.config.nodeDisplays.map(n=>{
        const p=canvas.placed.nodePositions.get(n.id);
        return p&&[p.x,p.y];
      });
      const raw=JSON.stringify([structure(canvas),points]);
      if(raw.length<=limit){localStorage.setItem(key,raw);return;}
    }
    localStorage.removeItem(key);
  }catch{/* Local display preferences are optional. */}
}

function recalled(session:string,canvas:CanvasPlan):Positions|undefined{
  try{
    const raw=localStorage.getItem(storageKey(session));
    if(!raw||raw.length>limit)return;
    const stored:unknown=JSON.parse(raw);
    if(!Array.isArray(stored)||stored[0]!==structure(canvas))return;
    const points=stored[1],{layers,nodeDisplays}=canvas.plan.base.config;
    if(!Array.isArray(points)||points.length!==nodeDisplays.length)return;
    const automatic=new Set(layers.filter(l=>l.mailuoLayoutMode==='auto').map(l=>l.id));
    const result=new Map<string,Position>();
    for(const [i,n] of nodeDisplays.entries()){
      const p=points[i];
      if(!Array.isArray(p)||p.length!==2||!p.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e7))return;
      if(n.position&&!automatic.has(n.layerId)&&(n.position.x!==p[0]||n.position.y!==p[1]))return;
      result.set(n.id,{x:p[0],y:p[1]});
    }
    return result;
  }catch{return;}
}

/** Only reuse the finished record positions. Project all current relation
 * hubs, membership and caption placements again, including hidden layers. */
export function retainArrangement(next:CanvasPlan,prior?:PlacedCanvas,session?:string){
  const {plan:{base:{config,unitScale,view},registry:{projection}},labels}=next;
  if(!config.nodeDisplays.length||allDisplaysPositioned(config))return;
  let positions:Positions|undefined;
  if(prior?.scope===next.scope){
    if(structure(prior)!==structure(next))return;
    positions=prior.placed.nodePositions;
  }else if(session)positions=recalled(session,next);
  if(!positions||positions.size!==config.nodeDisplays.length)return;
  // Fixed constraints exist only for this calculation. The source plan,
  // including explicit auto and legacy modes, remains the render authority.
  const fixed={
    layers:config.layers.map(l=>({...l,mailuoLayoutMode:'manual' as const})),
    nodeDisplays:config.nodeDisplays.map(n=>({...n,position:positions.get(n.id)})),
  };
  if(!allDisplaysPositioned(fixed))return;
  const raw=layoutWithoutSolver(view.id,fixed,projection);
  return raw&&refineAuthoredLayout(fixed,projection,raw,unitScale,labels);
}
