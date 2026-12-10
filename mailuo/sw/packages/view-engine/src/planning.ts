import type {ViewDefinition} from '../../core-model/src/index.js';
import type {AuthoredDisplayGraph,ViewOp} from './index.js';
import {ViewEditor} from './index.js';

type PlanningOptions={authoredLayerDepth?:'v3';deferRelationLayerMismatch?:boolean};

/**
 * Internal planning entrypoint. It replays a prefix without running final domain diagnosis so a
 * joint move plan can validate the complete transaction state later. It is not part of the
 * ordinary ViewEditor editing API; callers outside workspace planning must not use it.
 */
class PlanningViewEditor extends ViewEditor{
  replay(ops:ViewOp[],graph:AuthoredDisplayGraph|undefined,options:PlanningOptions):ViewDefinition{
    if(ops.length)this.apply(ops,graph,options,false);
    return this.view;
  }
}

/** @internal Replays authoredDisplay operations before the first move on an isolated editor. */
export function replayPrefixForPlanning(view:ViewDefinition,ops:ViewOp[],graph?:AuthoredDisplayGraph,
  options:PlanningOptions={}):ViewDefinition{
  return new PlanningViewEditor(view).replay(ops,graph,options);
}
