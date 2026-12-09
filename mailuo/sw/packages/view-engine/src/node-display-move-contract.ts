import type {ID} from '../../core-model/src/index.js';

/** A move targets one authored display. Entity identity is an optional stale-selection check. */
export interface NodeDisplayMoveOp {
  type:'node-display.move';
  id:string;
  targetLayerId:string;
  x:number;
  y:number;
  expectedEntityId?:ID;
  duplicate?:'keep-both';
  removeTransitions?:readonly string[];
}

/** A set of display moves validated together against their final arrangement. */
export interface NodeDisplayBatchMoveOp {type:'node-displays.move';items:NodeDisplayMoveOp[];}

export interface NodeDisplayMoveRelationEffect {
  displayId:string;
  relationId:ID;
  relationTypeId:string;
  relationLabel:string;
  branchIds:readonly string[];
  beforeLayerIds:readonly string[];
  afterLayerIds:readonly string[];
}

/** One relation display, reported once for the whole move batch. */
export interface NodeDisplayMoveRelationSummary {
  displayId:string;
  relationId:ID;
  relationTypeId:string;
  relationLabel:string;
  affectedNodeDisplayIds:readonly string[];
  affectedBranchIds:readonly string[];
  beforeLayerIds:readonly string[];
  afterLayerIds:readonly string[];
}

export interface NodeDisplayMoveTransitionEffect {
  transitionId:string;
  beforeLayerIds:readonly string[];
  afterLayerIds:readonly string[];
  becomesSameLayer:boolean;
}

/**
 * Conflicts are owned by the affected relation display or transition, never copied per moved node.
 * `id` is stable for the same conflict and lets node previews reference one shared object through
 * `conflictIds`.
 */
export type NodeDisplayMoveConflict =
  |{kind:'duplicate-node-display';id:string;nodeDisplayId:string;existingDisplayIds:readonly string[];
    choices:readonly ['keep-both','cancel']}
  |{kind:'transition-same-layer';id:string;transitionId:string;affectedNodeDisplayIds:readonly string[];
    choices:readonly ['remove-transition','cancel']}
  |{kind:'relation-type-not-permitted';id:string;displayId:string;relationId:ID;relationTypeId:string;
    affectedNodeDisplayIds:readonly string[];choices:readonly ['cancel']}
  |{kind:'relation-display-layer-mismatch';id:string;displayId:string;relationId:ID;
    affectedNodeDisplayIds:readonly string[];affectedBranchIds:readonly string[];
    beforeLayerIds:readonly string[];afterLayerIds:readonly string[];choices:readonly ['cancel']};

/**
 * Per-operation/per-node move information. Informational only: a single preview's canCommit is
 * not the transaction verdict for a view.edit batch; use WorkspaceViewEditPreview.canCommit.
 */
export interface NodeDisplayMovePreview {
  operation:NodeDisplayMoveOp;
  entityId:ID;
  entityLabel:string;
  sourceLayerId:string;
  sourceLayerLabel:string;
  targetLayerId:string;
  targetLayerLabel:string;
  beforePosition?:{x:number;y:number};
  afterPosition:{x:number;y:number};
  relations:readonly NodeDisplayMoveRelationEffect[];
  transitions:readonly NodeDisplayMoveTransitionEffect[];
  /** References to the planner's shared conflict objects; never duplicated per node. */
  conflictIds:readonly string[];
  conflicts:readonly NodeDisplayMoveConflict[];
  canCommit:boolean;
}

/** Explicit input to the planner; durable policy storage has not yet been specified. */
export interface NodeDisplayMovePolicy {
  allowedRelationTypes(fromLayerId:string,toLayerId:string):readonly string[]|undefined;
}
