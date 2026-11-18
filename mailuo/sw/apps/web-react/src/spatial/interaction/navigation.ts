import {NavigationModel, collectNeighborhood} from '../../../../../packages/spatial-engine/src/index.js';
import type {ID, RelationEntity} from '../../../../../packages/core-model/src/index.js';
import type {Bounds3, Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {CameraStateSnapshot, MotionConfig, SpatialAdapterResult} from '../contracts.js';
import type {SpatialRuntime} from '../runtime.js';

export interface NavigationSnapshot {
  entry:string|undefined;
  breadcrumbs:string[];
  lastMacroTarget:string|undefined;
  emphasized:string[];
}

export interface ExitRemapDecision {
  focus:Vec3;
  distance:number;
  duration:number;
  emphasized:string[];
  reason:string;
}

export interface ReturnDecision {
  focus:Vec3;
  distance:number;
  duration:number;
}

export interface SpatialNavigatorDeps {
  getAdapter:()=>SpatialAdapterResult|null;
  getCameraState:()=>CameraStateSnapshot|null;
  getMotion:()=>MotionConfig;
  getSelectedId:()=>string|null;
  getRuntime:()=>SpatialRuntime|null;
}

const FALLBACK_ENTRY='telescope';
const NEIGHBORHOOD_RADIUS=4;

const distance3=(a:Vec3,b:Vec3):number=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);

/**
 * Cross-scale navigation glue between the shared `NavigationModel` policy and the camera rig.
 *
 * - entering the research layer records the macro entry object (selected macro, else the highest-weight
 *   cross-scale anchor of the selected micro record, else the documented fallback entry);
 * - leaving it re-maps the focus through relation/spatial neighborhood + multi-anchor weights and returns a
 *   dual-emphasis decision for the scene (`runtime.emphasizedIds`);
 * - explicit "return to entry" is a separate path that never re-maps.
 *
 * The camera itself is applied by the canvas shell; this class only decides where the camera should go.
 */
export class SpatialNavigator {
  private nav=new NavigationModel();
  private lastMacroTarget:string|undefined;
  private detail=false;

  constructor(private readonly deps:SpatialNavigatorDeps){}

  reset():void{
    this.nav=new NavigationModel();
    this.lastMacroTarget=undefined;
    this.detail=false;
    const runtime=this.deps.getRuntime();
    runtime?.emphasizedIds.clear();
  }

  isDetail():boolean{return this.detail;}
  markDetail(value:boolean):void{this.detail=value;}

  /** Record the current focus for the HUD breadcrumb trail (only meaningful inside the research layer). */
  noteFocus(recordId:string|null|undefined):void{
    if(!recordId)return;
    this.nav.noteFocus(recordId);
  }

  /** Resolve the macro object that owns this research-layer visit. */
  resolveEntryMacroId(recordId?:string|null):string{
    const adapter=this.deps.getAdapter();
    const candidate=recordId??this.deps.getSelectedId();
    if(!adapter)return candidate??FALLBACK_ENTRY;
    if(candidate&&adapter.macroPositions.has(candidate))return candidate;
    if(candidate){
      const anchors=adapter.anchors.filter(anchor=>anchor.recordId===candidate&&anchor.macroRecordId);
      if(anchors.length>0){
        const best=[...anchors].sort((left,right)=>right.weight-left.weight)[0]!;
        return best.macroRecordId;
      }
    }
    const selected=this.deps.getSelectedId();
    if(selected&&adapter.macroPositions.has(selected))return selected;
    return FALLBACK_ENTRY;
  }

  /**
   * Enter the research layer. Returns the resolved entry macro id so the shell can also frame the cluster.
   */
  enterDetail(recordId?:string|null):string{
    const adapter=this.deps.getAdapter();
    const entryMacroId=this.resolveEntryMacroId(recordId);
    const camera=this.deps.getCameraState();
    this.nav.enterDetail(entryMacroId,camera?{position:camera.position,target:camera.target,scale:camera.zoom}:undefined);
    this.lastMacroTarget=entryMacroId;
    this.detail=true;
    const runtime=this.deps.getRuntime();
    runtime?.emphasizedIds.clear();
    return entryMacroId;
  }

  /**
   * Compute the macro re-map when the camera drops back below the research-layer exit threshold.
   * Only a *switched* result moves the camera; the returned decision is applied by the shell.
   */
  exitRemap(contextTarget?:ID):ExitRemapDecision|null{
    const adapter=this.deps.getAdapter();
    const camera=this.deps.getCameraState();
    const runtime=this.deps.getRuntime();
    if(!adapter||!camera)return null;
    const motion=this.deps.getMotion();
    const selected=this.deps.getSelectedId();
    const contextPosition=contextTarget&&adapter.macroPositions.get(contextTarget);
    if(contextTarget&&contextPosition){
      runtime?.emphasizedIds.clear();
      runtime?.emphasizedIds.set(contextTarget,1);
      this.lastMacroTarget=contextTarget;
      this.detail=false;
      return {focus:[...contextPosition],distance:Math.max(1,camera.fitDistance*.92),
        duration:motion.detailExitMs,emphasized:[contextTarget],reason:'context-anchor'};
    }
    const focusIds=this.pickFocusIds(adapter,selected,camera.target);
    if(focusIds.length===0)return null;
    const relations=relationsFromProjection(adapter);
    const neighborhood=collectNeighborhood({
      focusIds,
      relations,
      positionOf:(id:ID)=>adapter.nodePositions.get(id),
      cameraTarget:camera.target,
      radius:NEIGHBORHOOD_RADIUS,
    });
    const evaluation=this.nav.evaluateRemap({
      focusIds,
      neighborhood,
      anchors:adapter.anchors,
      macroPositions:adapter.macroPositions,
      now:typeof performance==='object'?performance.now():Date.now(),
      options:{
        switchMargin:motion.remapSwitchMargin,
        midpointRatio:motion.remapMidpointRatio,
        minIntervalMs:motion.remapMinIntervalMs,
      },
    });
    if(!evaluation.result||!evaluation.switched)return null;
    const embedded=[...evaluation.result.emphasizedRecordIds];
    if(runtime){
      runtime.emphasizedIds.clear();
      for(const id of embedded)runtime.emphasizedIds.set(id,1);
    }
    this.lastMacroTarget=embedded[0]??this.lastMacroTarget;
    this.detail=false;
    return {
      focus:[...evaluation.result.projectedFocus],
      distance:Math.max(1,camera.fitDistance*.92),
      duration:motion.detailExitMs,
      emphasized:embedded,
      reason:evaluation.result.reason,
    };
  }

  /** Explicit "return to entry": the entry macro object, never the re-mapped domain. */
  explicitReturnDecision():ReturnDecision|null{
    const adapter=this.deps.getAdapter();
    const camera=this.deps.getCameraState();
    const runtime=this.deps.getRuntime();
    if(!adapter||!camera)return null;
    const result=this.nav.explicitReturn(adapter.macroPositions);
    if(!result)return null;
    this.nav.leaveDetail();
    this.nav.noteFocus(result.emphasizedRecordIds[0]??FALLBACK_ENTRY);
    this.detail=false;
    this.lastMacroTarget=result.emphasizedRecordIds[0];
    runtime?.emphasizedIds.clear();
    const motion=this.deps.getMotion();
    return {
      focus:[...result.projectedFocus],
      distance:Math.max(1,camera.fitDistance*1.02),
      duration:motion.detailExitMs,
    };
  }

  snapshot():NavigationSnapshot{
    const runtime=this.deps.getRuntime();
    return {
      entry:this.nav.entry,
      breadcrumbs:this.nav.breadcrumbs(),
      lastMacroTarget:this.lastMacroTarget,
      emphasized:runtime?[...runtime.emphasizedIds.keys()]:[],
    };
  }

  /** Macro/micro entry point chosen by the re-map rules; exposed for diagnostics. */
  currentEntry():string|undefined{return this.nav.entry;}

  private pickFocusIds(adapter:SpatialAdapterResult,selectedId:string|null,cameraTarget:Vec3):ID[]{
    if(selectedId&&adapter.nodePositions.has(selectedId))return [selectedId];
    let nearest:ID|null=null;
    let nearestDistance=Infinity;
    for(const [id,position] of adapter.nodePositions){
      if(adapter.macroPositions.has(id))continue;
      const distance=distance3(position,cameraTarget);
      if(distance<nearestDistance){nearestDistance=distance;nearest=id;}
    }
    if(nearest)return [nearest];
    if(selectedId)return [selectedId];
    const first=adapter.nodePositions.keys().next();
    return first.done?[]:[first.value];
  }
}

/**
 * The adapter does not carry the full relation list, so the shared neighborhood collector gets relation
 * hops reconstructed from the currently projected edges (endpoint render ids mapped back to records).
 */
function relationsFromProjection(adapter:SpatialAdapterResult):RelationEntity[]{
  const nodeById=new Map(adapter.projection.nodes.map(node=>[node.renderId,node]));
  const relations:RelationEntity[]=[];
  for(const edge of adapter.projection.edges){
    const ids=[...new Set(edge.endpointRenderIds.map(renderId=>nodeById.get(renderId)?.entityId).filter((id):id is ID=>!!id))];
    if(ids.length<2)continue;
    relations.push({
      id:edge.relationId,
      typeId:edge.visualType,
      schemaVersion:1,
      roles:{endpoint:ids},
      fields:{},
    });
  }
  return relations;
}

export type {Bounds3};
