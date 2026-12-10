import type {AuthoredDisplayConfig,ViewDefinition} from '../../core-model/src/index.js';
import type {AuthoredDisplayGraph} from './authored-display.js';
import {planNodeDisplayMoves} from './node-display-move-plan.js';
import {isDeferrableNodeDisplayMoveConflict,type NodeDisplayMoveApplyOptions} from './node-display-move.js';
import type {NodeDisplayBatchMoveOp,NodeDisplayMoveConflict,NodeDisplayMovePolicy,NodeDisplayMovePreview,
  NodeDisplayMoveTransitionEffect} from './node-display-move-contract.js';

/**
 * Plan the complete final arrangement without publishing intermediate layer states. Preview,
 * single apply and batch apply all share `planNodeDisplayMoves`, so a legal final arrangement is
 * never rejected because one item would be temporarily illegal on its own.
 */
export function previewNodeDisplayBatchMove(view:ViewDefinition,graph:AuthoredDisplayGraph,op:NodeDisplayBatchMoveOp,policy?:NodeDisplayMovePolicy):
  {nodes:NodeDisplayMovePreview[];transitions:NodeDisplayMoveTransitionEffect[];conflicts:NodeDisplayMoveConflict[];
    config:AuthoredDisplayConfig;canCommit:boolean} {
  if(op?.type!=='node-displays.move'||!Array.isArray(op.items)||!op.items.length)throw Error('display moves require a nonempty batch');
  const plan=planNodeDisplayMoves(view,graph,op.items,policy);
  return {nodes:plan.previews,transitions:plan.transitions,conflicts:plan.conflicts,config:plan.config,canCommit:plan.canCommit};
}

export function applyNodeDisplayBatchMove(view:ViewDefinition,graph:AuthoredDisplayGraph,op:NodeDisplayBatchMoveOp,
  options:NodeDisplayMoveApplyOptions={}):AuthoredDisplayConfig{
  const plan=previewNodeDisplayBatchMove(view,graph,op);
  if(!plan.canCommit&&!(options.deferRelationLayerMismatch&&isDeferrableNodeDisplayMoveConflict(plan.conflicts)))
    throw Error(`node-displays.move has unresolved conflicts: ${JSON.stringify(plan.conflicts)}`);
  return plan.config;
}
