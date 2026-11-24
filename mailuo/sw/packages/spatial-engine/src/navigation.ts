import type {ID, RelationEntity} from '../../core-model/src/index.js';
import type {CrossScaleAnchor, MacroCandidate, NavigationContext, RemapOptions, ScaleProjectionResult, Vec3} from './types.js';

export interface NeighborhoodEntry {proximity:number;hops:number;}
export type Neighborhood=Map<ID,NeighborhoodEntry>;

const distance3=(a:Vec3,b:Vec3)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const weightedCenter=(items:{position:Vec3;weight:number}[]):Vec3=>{
  let total=0,x=0,y=0,z=0;
  for(const item of items){x+=item.position[0]*item.weight;y+=item.position[1]*item.weight;z+=item.position[2]*item.weight;total+=item.weight;}
  return total>0?[x/total,y/total,z/total]:[0,0,0];
};

/** Collect the micro neighborhood used for macro re-mapping: relation hops plus spatial proximity to the camera target. */
export function collectNeighborhood(input:{
  focusIds:readonly ID[];
  relations:readonly RelationEntity[];
  positionOf:(recordId:ID)=>Vec3|undefined;
  cameraTarget:Vec3;
  maxHops?:number;
  radius?:number;
}):Neighborhood {
  const maxHops=input.maxHops??2,radius=input.radius??3;
  const neighborhood:Neighborhood=new Map();
  const bump=(id:ID,proximity:number,hops:number)=>{
    const existing=neighborhood.get(id);
    if(!existing||existing.proximity<proximity||existing.hops>hops)neighborhood.set(id,{proximity:Math.max(existing?.proximity??0,proximity),hops:Math.min(existing?.hops??Infinity,hops)});
  };
  const adjacency=new Map<ID,ID[]>();
  for(const relation of input.relations){
    const ids=[...new Set(Object.values(relation.roles).flat())];
    for(const id of ids){const list=adjacency.get(id);if(list)list.push(...ids.filter(other=>other!==id));else adjacency.set(id,ids.filter(other=>other!==id));}
  }
  const queue:{id:ID;hops:number}[]=[];
  for(const id of input.focusIds){if(input.positionOf(id)){bump(id,1,0);queue.push({id,hops:0});}}
  while(queue.length){
    const current=queue.shift()!;
    if(current.hops>=maxHops)continue;
    for(const next of adjacency.get(current.id)??[]){
      if(!input.positionOf(next))continue;
      bump(next,1/(1+current.hops+1),current.hops+1);
      queue.push({id:next,hops:current.hops+1});
    }
  }
  for(const [id,entry] of neighborhood){
    const position=input.positionOf(id);
    if(!position)continue;
    const spatial=Math.max(0,1-distance3(position,input.cameraTarget)/radius);
    if(spatial>entry.proximity)entry.proximity=spatial;
  }
  return neighborhood;
}

export interface RemapInput {
  focusIds:readonly ID[];
  neighborhood:Neighborhood;
  anchors:readonly CrossScaleAnchor[];
  macroPositions:ReadonlyMap<ID,Vec3>;
  currentMacroTargetId?:ID;
  entryMacroId?:ID;
  explicit?:boolean;
  now:number;
  options?:RemapOptions;
}

export interface RemapEvaluation {
  result:ScaleProjectionResult|null;
  best:MacroCandidate|null;
  scores:MacroCandidate[];
  switched:boolean;
  reason:string;
}

interface RemapState {
  lastMacroTargetId?:ID;
  lastEvaluationAt:number;
  pendingCandidate?:ID;
  pendingCount:number;
}

/** Stateful macro re-mapping with margin, stability and explicit-return separation. */
export class NavigationModel {
  private state:RemapState={lastEvaluationAt:0,pendingCount:0};
  private entryMacroId?:ID;
  private entryCamera?:{position:Vec3;target:Vec3;scale:number};
  private history:string[]=[];
  constructor(private readonly activeViewId:ID){
    if(!activeViewId?.trim())throw Error('navigation requires an active view');
  }

  enterDetail(entryMacroId:ID|undefined,camera?:{position:Vec3;target:Vec3;scale:number}):void{
    this.entryMacroId=entryMacroId;this.entryCamera=camera;this.state={lastEvaluationAt:0,pendingCount:0};
    this.history=[];if(entryMacroId)this.noteFocus(entryMacroId);
  }
  leaveDetail():void{this.state.pendingCandidate=undefined;this.state.pendingCount=0;}
  noteFocus(recordId:ID):void{
    if(!recordId)return;
    if(this.history[this.history.length-1]===recordId)return;
    this.history.push(recordId);
    if(this.history.length>32)this.history.shift();
  }
  get entry():ID|undefined{return this.entryMacroId;}
  get entrySnapshot(){return this.entryCamera?{position:[...this.entryCamera.position] as Vec3,target:[...this.entryCamera.target] as Vec3,scale:this.entryCamera.scale}:undefined;}
  breadcrumbs():string[]{return [...this.history];}

  context(input:{cameraPosition:Vec3;cameraTarget:Vec3;scale:number;focusIds:readonly ID[]}):NavigationContext {
    return {activeViewId:this.activeViewId,focusRecordIds:[...input.focusIds],cameraPosition:[...input.cameraPosition],cameraTarget:[...input.cameraTarget],navigationHistory:this.breadcrumbs(),scale:input.scale};
  }

  /** Explicit user action: return to the macro object they entered the detail layer from. */
  explicitReturn(macroPositions:ReadonlyMap<ID,Vec3>):ScaleProjectionResult|null {
    if(!this.entryMacroId)return null;
    const position=macroPositions.get(this.entryMacroId);
    if(!position)return null;
    this.state.lastMacroTargetId=this.entryMacroId;
    return {targetViewId:this.activeViewId,projectedFocus:[...position],emphasizedRecordIds:[this.entryMacroId],transitions:[],reason:'explicit-return'};
  }

  /**
   * Rule-based macro target selection when zooming back out of the detail layer.
   * Scores use multi-anchor weights and neighborhood proximity; never screen-space nearest macro node.
   */
  evaluateRemap(input:RemapInput):RemapEvaluation {
    const options=input.options??{};
    const margin=options.switchMargin??1.25;
    const minInterval=options.minIntervalMs??150;
    const scores=new Map<ID,{score:number;anchorCount:number}>();
    const focusSet=new Set(input.focusIds);
    // The focused record's own anchors dominate; neighborhood anchors act as continuity evidence only.
    for(const [recordId,entry] of input.neighborhood){
      const recordAnchors=input.anchors.filter(anchor=>anchor.recordId===recordId);
      const proximity=Math.max(0,Math.min(1,entry.proximity));
      const weightFactor=(focusSet.has(recordId)?2:.6)*proximity*proximity;
      if(weightFactor<=0)continue;
      for(const anchor of recordAnchors){
        if(!input.macroPositions.has(anchor.macroRecordId))continue;
        const weight=anchor.weight*weightFactor;
        const current=scores.get(anchor.macroRecordId);
        if(current){current.score+=weight;current.anchorCount++;}
        else scores.set(anchor.macroRecordId,{score:weight,anchorCount:1});
      }
    }
    const ranked=[...scores.entries()].map(([macroRecordId,value]):MacroCandidate=>({macroRecordId,score:value.score,anchorCount:value.anchorCount})).sort((a,b)=>b.score-a.score);
    const best=ranked[0]??null;
    const currentId=input.currentMacroTargetId??this.state.lastMacroTargetId;
    const currentScore=currentId?scores.get(currentId)?.score??0:0;
    if(options.explicit&&this.entryMacroId){
      const explicit=this.explicitReturn(input.macroPositions);
      return {result:explicit,best,scores:ranked,switched:true,reason:'explicit-return'};
    }
    if(input.now-this.state.lastEvaluationAt<minInterval&&currentId)return {result:null,best,scores:ranked,switched:false,reason:'throttled'};
    if(!best)return {result:null,best:null,scores:ranked,switched:false,reason:'no-candidates'};
    const strongMove=currentScore>0&&best.score>=currentScore*2;
    const stable=this.state.pendingCandidate===best.macroRecordId?this.state.pendingCount+1:1;
    this.state.pendingCandidate=best.macroRecordId;this.state.pendingCount=stable;
    let targetId=best.macroRecordId;
    let switched=currentId!==best.macroRecordId;
    if(currentId&&currentScore>0&&best.score<currentScore*margin&&!strongMove){targetId=currentId;switched=false;}
    if(currentId&&switched&&stable<2&&!strongMove&&input.now>0){targetId=currentId;switched=false;}
    const top=ranked[0]!,second=ranked[1];
    const emphasize=[targetId];
    let projectedFocus=input.macroPositions.get(targetId)!;
    const midpointRatio=options.midpointRatio??.8;
    if(switched&&second&&second.score/top.score>=midpointRatio&&second.macroRecordId!==top.macroRecordId){
      const a=input.macroPositions.get(top.macroRecordId),b=input.macroPositions.get(second.macroRecordId);
      if(a&&b){emphasize.push(second.macroRecordId);projectedFocus=weightedCenter([{position:a,weight:top.score},{position:b,weight:second.score}]);}
    }
    this.state.lastMacroTargetId=targetId;this.state.lastEvaluationAt=input.now;
    const reason=switched?'remapped':currentId?'kept-current':'initial';
    return {result:{targetViewId:this.activeViewId,projectedFocus:[...projectedFocus],emphasizedRecordIds:[...new Set(emphasize)],transitions:[],reason},best,scores:ranked,switched,reason};
  }
}

/** Semantic zoom is the reference scale divided by camera distance; keeps the existing pack thresholds valid. */
export function semanticZoomForDistance(input:{fitDistance:number;distance:number;overviewScale:number}):number {
  if(!(input.distance>0))throw Error('camera distance must be positive');
  return input.overviewScale*(input.fitDistance/input.distance);
}
export function distanceForSemanticZoom(input:{fitDistance:number;zoom:number;overviewScale:number}):number {
  if(!(input.zoom>0))throw Error('semantic zoom must be positive');
  return input.overviewScale*input.fitDistance/input.zoom;
}
