import {arrangementKey,captureArrangement,readArrangement,type AuthoredArrangement} from '../../../packages/spatial-engine/src/authored-arrangement.js';
import {layoutWithoutSolver,type AuthoredDisplayLayout,type Position} from '../../../packages/layout-engine/src/index.js';
import {allDisplaysPositioned} from '../../../packages/spatial-engine/src/authored-layout-task.js';
import {refineAuthoredLayout} from '../../../packages/spatial-engine/src/authored-layout-refinement.js';
import type {CanvasPlan} from './visibility-plan.js';

export type PlacedCanvas=CanvasPlan&{placed:AuthoredDisplayLayout;retained:boolean};
type Positions=ReadonlyMap<string,Position>;

function structure({scope,plan:{base:{config,unitScale}}}:CanvasPlan){
  return arrangementKey(scope,unitScale,config);
}

export function placedArrangement(canvas:PlacedCanvas,scope=canvas.scope){
  const {unitScale,config}=canvas.plan.base;
  return captureArrangement(scope,unitScale,config,canvas.placed.nodePositions);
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
      const raw=JSON.stringify(placedArrangement(canvas));
      if(raw&&raw.length<=limit){localStorage.setItem(key,raw);return;}
    }
    localStorage.removeItem(key);
  }catch{/* Local display preferences are optional. */}
}

function recalled(session:string,canvas:CanvasPlan):Positions|undefined{
  try{
    const raw=localStorage.getItem(storageKey(session));
    if(!raw||raw.length>limit)return;
    const {unitScale,config}=canvas.plan.base;
    return readArrangement(JSON.parse(raw),canvas.scope,unitScale,config);
  }catch{return;}
}

/** Only reuse the finished record positions. Project all current relation
 * hubs, membership and caption placements again, including hidden layers. */
export function retainArrangement(next:CanvasPlan,prior?:PlacedCanvas,session?:string,restored?:AuthoredArrangement){
  const {plan:{base:{config,unitScale,view},registry:{projection}},labels}=next;
  if(!config.nodeDisplays.length||allDisplaysPositioned(config))return;
  let positions:Positions|undefined;
  if(prior?.scope===next.scope&&structure(prior)===structure(next))positions=prior.placed.nodePositions;
  else if(restored)positions=readArrangement(restored,next.scope,unitScale,config);
  else if(prior?.scope!==next.scope&&session)positions=recalled(session,next);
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
