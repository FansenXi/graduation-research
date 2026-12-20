import type {AuthoredDisplayConfig,ViewDefinition,ID} from '../../core-model/src/index.js';
import {hasFrozenJsonProof} from '../../core-model/src/json-data.js';
import {AUTHORED_DISPLAY_KEY,checkAuthoredDisplay,readAuthoredDisplay,introducedAuthoredDisplayIssues,isAuthoredDisplayMarker,
  moveAuthoredLayer,planAuthoredLayerRemoval,type AuthoredDisplayGraph} from './authored-display.js';
import {AUTHORED_STYLES_KEY,checkAuthoredStyles,inspectAuthoredStyles,introducedAuthoredStyleIssues,isAuthoredStylesMarker} from './authored-styles.js';
import {applyNodeDisplayMoves} from './node-display-move.js';
import type {NodeDisplayMoveOp,NodeDisplayBatchMoveOp} from './node-display-move-contract.js';
import {setNodeDisplayPositions,type NodeDisplayPositionOp} from './node-display-position.js';
import {AUTHORED_LAYER_DEPTH_KEY,inspectAuthoredLayerDepths,setAuthoredLayerDepth,type LayerDepthSetOp} from './authored-layer-depth.js';
import {AUTHORED_LAYER_SPACE_KEY,inspectAuthoredLayerSpaces,setAuthoredLayerSpace,type LayerSpaceSetOp} from './authored-layer-space.js';
import {setDisplaySemantics,type DisplaySemanticsOp} from './semantic-display.js';
import {appendAuthoredDisplay,isAuthoredDisplayAddition,stageNodeDisplay,type AuthoredDisplayAddition} from './authored-display-additions.js';
export * from './authored-display.js';
export * from './authored-styles.js';
export * from './node-display-move.js';
export * from './node-display-batch-move.js';
export * from './node-display-move-plan.js';
export * from './initial-authored-layer.js';
export * from './canvas-selection.js';
export * from './node-display-position.js';
export * from './cross-layer-relation-candidates.js';
export * from './authored-layer-depth.js';
export * from './authored-layer-space.js';
export * from './authored-layer-navigation.js';
export * from './authored-reading-routes.js';
export * from './authored-layer-layout.js';
export * from './topic-hierarchy.js';
export * from './topic-sides.js';
export type {NodeDisplayMoveOp,NodeDisplayBatchMoveOp,NodeDisplayMovePreview,NodeDisplayMoveRelationEffect,NodeDisplayMoveRelationSummary,NodeDisplayMoveTransitionEffect,NodeDisplayMoveConflict,NodeDisplayMovePolicy} from './node-display-move-contract.js';
export interface ViewRevision {revision:number;op:string;ids:ID[];}
export type ViewOp=|{type:'position.set';id:ID;x:number;y:number}|{type:'position.remove';id:ID}|{type:'view.setting';key:string;value:unknown}|NodeDisplayMoveOp|NodeDisplayBatchMoveOp|NodeDisplayPositionOp|LayerDepthSetOp|LayerSpaceSetOp|{type:'layer.visibility.set';id:ID;visible:boolean}
  |AuthoredDisplayAddition|DisplaySemanticsOp|{type:'layer.move';id:ID;index:number}|{type:'layer.remove';id:ID};
/** Moves are the only operations planned jointly; all authoredDisplay mutations must precede them. */
export function isViewMoveOperation(op:ViewOp):op is NodeDisplayMoveOp|NodeDisplayBatchMoveOp{
  return op.type==='node-display.move'||op.type==='node-displays.move';
}
/** Whether an operation changes the authoredDisplay payload, including layer-level edits. */
export function modifiesAuthoredDisplay(op:ViewOp):boolean{
  if(op.type==='view.setting')return op.key===AUTHORED_DISPLAY_KEY;
  return op.type==='layer.visibility.set'||op.type==='node-displays.position'||op.type==='layer.depth.set'||op.type==='layer.space.set'
    ||op.type==='layer.move'||op.type==='layer.remove'||op.type==='relation-display.semantics.set'||isAuthoredDisplayAddition(op);
}
/**
 * A view.edit has one joint move plan based on the state before the first move. Allowing an
 * authoredDisplay mutation after that point would make the plan describe a state the transaction
 * never actually passes through, so preview and commit reject the order before doing any work.
 */
export function assertViewEditOperationOrder(operations:readonly ViewOp[]):void{
  let firstMove=-1;
  operations.forEach((op,index)=>{
    if(isViewMoveOperation(op)){if(firstMove<0)firstMove=index;return;}
    if(firstMove>=0&&modifiesAuthoredDisplay(op))
      throw Error(`view.edit operation ${op.type} at index ${index} modifies authoredDisplay and cannot follow the first move at index ${firstMove}`);
  });
}
export interface ViewSession {format:'mailuo-view-session';version:1;current:ViewDefinition;past:ViewDefinition[];future:ViewDefinition[];history:ViewRevision[];revision:number;}
const copy=<T>(value:T)=>structuredClone(value);
function validateViewShape(view:ViewDefinition):void{
  if(typeof view?.id!=='string'||!view.id.trim()||!view.positions||typeof view.positions!=='object'||Array.isArray(view.positions))throw Error('invalid view');
  for(const [id,p] of Object.entries(view.positions))if(!id||!p||!Number.isFinite(p.x)||!Number.isFinite(p.y))throw Error(`invalid position ${id}`);
  if(Object.hasOwn(view,AUTHORED_DISPLAY_KEY))checkAuthoredDisplay(view[AUTHORED_DISPLAY_KEY]);
}
/** Validate a borrowed view in place. No reference escapes the check. */
export function validateViewDefinition(view:ViewDefinition):void{
  validateViewShape(view);
  inspectAuthoredStyles(view);
}
/** For an already cloned view or checked JSON only. All nested data is
 * cloneable, so validate the recognized style shape without copying it. */
export function validateDetachedView(view:ViewDefinition):void{
  validateViewShape(view);
  if(Object.hasOwn(view,AUTHORED_STYLES_KEY))checkAuthoredStyles(view[AUTHORED_STYLES_KEY]);
}

// Used only after validateDetachedView, or for a previously committed editor
// snapshot. Those views have already passed the same full shape check.
function validatedDisplay(view:ViewDefinition):AuthoredDisplayConfig|undefined{
  const value=view[AUTHORED_DISPLAY_KEY];
  return Object.hasOwn(view,AUTHORED_DISPLAY_KEY)&&isAuthoredDisplayMarker(value)?value as unknown as AuthoredDisplayConfig:undefined;
}
type ViewOptions={authoredLayerDepth?:'v3';deferRelationLayerMismatch?:boolean};

/** Stage edits on a validated workspace's private JSON view. The document
 * transaction owns rollback. Only this temporary editor borrows untouched
 * rows, and its view must stay inside that transaction until publication. */
export function stageWorkspaceView(view:ViewDefinition):Pick<ViewEditor,'view'|'transact'>{
  validateDetachedView(view);
  let draft=view;
  return {
    get view(){return draft;},
    transact(ops,graph,options={}){
      draft=applyViewTransaction(draft,ops,graph,options,'staged').next;
    },
  };
}

function applyViewTransaction(base:ViewDefinition,ops:ViewOp[],graph:AuthoredDisplayGraph|undefined,
  options:ViewOptions,mode:'staged'|'editor'|'prefix'){
  const borrow=mode==='staged',diagnose=mode!=='prefix';
  if(!ops.length)throw Error('empty view transaction');
  assertViewEditOperationOrder(ops);
  const next=borrow?{...base,positions:{...base.positions}}:copy(base);
  const ids:ID[]=[];
  const moveOptions={...(options.deferRelationLayerMismatch?{deferRelationLayerMismatch:true}:{})};
  // Every move in this transaction is planned against the complete final arrangement once.
  // Applying them one at a time would let a temporary duplicate or relation-layer state veto a
  // legal final state, and would make preview and commit disagree.
  const moveOps:NodeDisplayMoveOp[]=ops.flatMap(op=>op.type==='node-display.move'?[op]:
    op.type==='node-displays.move'?op.items:[]);
  let movesApplied=false;
  for(const op of ops){
    if(op.type==='position.set'){next.positions[op.id]={x:op.x,y:op.y};ids.push(op.id);}
    else if(op.type==='position.remove'){delete next.positions[op.id];ids.push(op.id);}
    else if(op.type==='node-display.move'||op.type==='node-displays.move'){
      if(!graph)throw Error('node display moves require the current graph snapshot');
      if(!movesApplied){next[AUTHORED_DISPLAY_KEY]=applyNodeDisplayMoves(next,graph,moveOps,undefined,moveOptions);movesApplied=true;}
      ids.push(...(op.type==='node-display.move'?[op.id]:op.items.map(item=>item.id)));
    }
    else if(op.type==='node-displays.position'){
      const current=readAuthoredDisplay(next);
      if(!current)throw Error('the view has no editable authored layers');
      next[AUTHORED_DISPLAY_KEY]=setNodeDisplayPositions(current,op);ids.push(...op.items.map(item=>item.id));
    }
    else if(op.type==='relation-display.semantics.set'){
      const current=readAuthoredDisplay(next);
      if(!current)throw Error('the view has no editable authored layers');
      next[AUTHORED_DISPLAY_KEY]=setDisplaySemantics(current,op,graph);
      ids.push(op.id);
    }
    else if(isAuthoredDisplayAddition(op)){
      const current=readAuthoredDisplay(next);
      if(!current)throw Error('the view has no editable authored layers');
      next[AUTHORED_DISPLAY_KEY]=borrow&&op.type==='node-display.add'
        ?stageNodeDisplay(current,op):appendAuthoredDisplay(current,op,graph);
      ids.push(op.id);
    }
    else if(op.type==='layer.visibility.set'){
      const config=readAuthoredDisplay(next);
      const layer=config?.layers.find(layer=>layer.id===op.id);
      if(!config||!layer||typeof op.visible!=='boolean')throw Error('invalid layer visibility');
      if(borrow){
        // Shared branches belong to the prior revision. Replace only the
        // selected layer, including its unknown metadata in original order.
        next[AUTHORED_DISPLAY_KEY]={...config,layers:config.layers.map(item=>
          item===layer?{...item,visible:op.visible}:item)};
      }else layer.visible=op.visible;
      ids.push(op.id);
    }
    else if(op.type==='layer.depth.set'){
      if(options.authoredLayerDepth!=='v3')throw Error('layer depth edits require a validated V3 workspace');
      const current=readAuthoredDisplay(next);
      if(!current)throw Error('the view has no editable authored layers');
      next[AUTHORED_DISPLAY_KEY]=setAuthoredLayerDepth(current,op);ids.push(op.id);
    }
    else if(op.type==='layer.space.set'){
      if(options.authoredLayerDepth!=='v3')throw Error('layer space edits require a validated V3 workspace');
      const current=readAuthoredDisplay(next);
      if(!current)throw Error('the view has no editable authored layers');
      next[AUTHORED_DISPLAY_KEY]=setAuthoredLayerSpace(current,op);ids.push(op.id);
    }
    else if(op.type==='layer.move'||op.type==='layer.remove'){
      const current=readAuthoredDisplay(next);
      if(!current)throw Error('the view has no editable authored layers');
      next[AUTHORED_DISPLAY_KEY]=op.type==='layer.move'
        ?moveAuthoredLayer(current,op.id,op.index):planAuthoredLayerRemoval(current,op.id).config;
      ids.push(op.id);
    }
    else {
      if(['id','positions'].includes(op.key))throw Error('reserved view setting');
      if(op.key===AUTHORED_DISPLAY_KEY&&Object.hasOwn(next,op.key)&&!isAuthoredDisplayMarker(next[op.key])&&isAuthoredDisplayMarker(op.value))
        throw Error('authoredDisplay field is occupied by an unrecognized value');
      if(op.key===AUTHORED_STYLES_KEY&&Object.hasOwn(next,op.key)&&!isAuthoredStylesMarker(next[op.key])&&isAuthoredStylesMarker(op.value))
        throw Error('authoredStyles field is occupied by an unrecognized value');
      // Only immutable data with a complete descriptor proof can be
      // shared. Editor and prefix transactions keep their own copies.
      next[op.key]=borrow&&hasFrozenJsonProof(op.value)?op.value:copy(op.value);
      ids.push(op.key);
    }
  }
  validateDetachedView(next);
  const checkDepth=diagnose&&ops.some(op=>op.type==='layer.visibility.set'||op.type==='layer.depth.set'||op.type==='layer.space.set'||op.type==='view.setting'&&op.key===AUTHORED_DISPLAY_KEY);
  const checkReferences=diagnose&&ops.some(op=>op.type==='layer.visibility.set'||isAuthoredDisplayAddition(op)||op.type==='layer.move'||op.type==='layer.remove'||op.type==='node-display.move'||op.type==='node-displays.move'||op.type==='node-displays.position'||op.type==='view.setting'&&op.key===AUTHORED_DISPLAY_KEY);
  if(checkDepth||checkReferences){
    const before=validatedDisplay(base),after=validatedDisplay(next);
    if(after&&checkDepth){
      if(options.authoredLayerDepth==='v3'){
        const issues=inspectAuthoredLayerDepths(after).issues;
        if(issues.length)throw Error(`invalid authored layer depth: ${JSON.stringify(issues)}`);
        const spaceIssues=inspectAuthoredLayerSpaces(after).issues;
        if(spaceIssues.length)throw Error(`invalid authored layer space: ${JSON.stringify(spaceIssues)}`);
        const existing=new Set((before?.layers??[]).map(layer=>layer.id));
        const missing=after.layers.find(layer=>!existing.has(layer.id)&&!Object.hasOwn(layer,AUTHORED_LAYER_DEPTH_KEY));
        if(missing)throw Error(`new layer ${missing.id} requires an explicit depth in a validated V3 workspace`);
      }else{
        const previous=new Map((before?.layers??[]).map(layer=>[layer.id,layer]));
        for(const layer of after.layers){
          const old=previous.get(layer.id),a=old as unknown as Record<string,unknown>|undefined,b=layer as unknown as Record<string,unknown>;
          const had=!!a&&Object.hasOwn(a,AUTHORED_LAYER_DEPTH_KEY),has=Object.hasOwn(b,AUTHORED_LAYER_DEPTH_KEY);
          if(had!==has||has&&JSON.stringify(a![AUTHORED_LAYER_DEPTH_KEY])!==JSON.stringify(b[AUTHORED_LAYER_DEPTH_KEY]))
            throw Error('layer depth edits require a validated V3 workspace');
          const hadSpace=!!a&&Object.hasOwn(a,AUTHORED_LAYER_SPACE_KEY),hasSpace=Object.hasOwn(b,AUTHORED_LAYER_SPACE_KEY);
          if(hadSpace!==hasSpace||hasSpace&&JSON.stringify(a![AUTHORED_LAYER_SPACE_KEY])!==JSON.stringify(b[AUTHORED_LAYER_SPACE_KEY]))
            throw Error('layer space edits require a validated V3 workspace');
        }
      }
    }
    if(after&&checkReferences){
      if(!graph)throw Error('authoredDisplay edits require the current graph snapshot');
      const introduced=introducedAuthoredDisplayIssues(before,after,graph);
      if(introduced.length)throw Error(`authoredDisplay introduces invalid references: ${JSON.stringify(introduced)}`);
    }
  }
  if(diagnose&&ops.some(op=>op.type==='view.setting'&&op.key===AUTHORED_STYLES_KEY)){
    const before=inspectAuthoredStyles(base),after=inspectAuthoredStyles(next);
    if(after.status==='authored'){
      if(!graph)throw Error('authoredStyles edits require the current graph snapshot');
      const introduced=introducedAuthoredStyleIssues(next,before.status==='authored'?before.config:undefined,after.config,graph);
      if(introduced.length)throw Error(`authoredStyles introduces invalid references: ${JSON.stringify(introduced)}`);
    }
  }
  return {next,ids};
}

/** View edits are not historical record edits; own undo stack and revision clock. */
export class ViewEditor {
  private current:ViewDefinition;private past:ViewDefinition[]=[];private future:ViewDefinition[]=[];
  readonly history:ViewRevision[]=[];private revision=0;
  constructor(view:ViewDefinition){this.current=copy(view);validateDetachedView(this.current);}
  get view(){return copy(this.current);}
  get canUndo(){return !!this.past.length;}
  get canRedo(){return !!this.future.length;}
  /** The caller may enable V3 depth only after validating the owning V3 workspace. */
  transact(ops:ViewOp[],graph?:AuthoredDisplayGraph,options:ViewOptions={}){
    this.apply(ops,graph,options,true);
  }
  protected apply(ops:ViewOp[],graph:AuthoredDisplayGraph|undefined,
    options:ViewOptions,diagnose:boolean){
    const {next,ids}=applyViewTransaction(this.current,ops,graph,options,diagnose?'editor':'prefix');
    this.past.push(this.current);this.current=next;this.future=[];this.revision++;
    this.history.push({revision:this.revision,op:ops.map(o=>o.type).join(','),ids});
  }
  undo(){const prior=this.past.pop();if(!prior)return false;this.future.push(this.current);this.current=prior;return true;}
  redo(){const next=this.future.pop();if(!next)return false;this.past.push(this.current);this.current=next;return true;}
  exportSession():ViewSession{return {format:'mailuo-view-session',version:1,current:this.view,past:copy(this.past),future:copy(this.future),history:copy(this.history),revision:this.revision};}
  static restoreSession(session:ViewSession){
    if(session.format!=='mailuo-view-session'||session.version!==1)throw Error('unsupported view session');
    const editor=new ViewEditor(session.current);
    for(const view of [...session.past,...session.future])validateViewDefinition(view);
    editor.past=copy(session.past);editor.future=copy(session.future);editor.revision=session.revision;editor.history.push(...copy(session.history));return editor;
  }
}

