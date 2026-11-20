import type {ProjectedAuthoredHub,ProjectedAuthoredNode} from '../../../packages/core-model/src/index.js';
import type {CanvasSelectionItem} from '../../../packages/view-engine/src/index.js';

/** Resolve the chosen appearance against the full current projection, never another appearance. */
export function resolveSelectedDisplay(nodes:readonly (ProjectedAuthoredNode|ProjectedAuthoredHub)[],
  selection:CanvasSelectionItem):ProjectedAuthoredNode|undefined {
  const matches=nodes.filter((node):node is ProjectedAuthoredNode=>node.kind==='record'&&
    node.entityId===selection.recordId&&
    (selection.renderId===undefined||node.renderId===selection.renderId)&&
    (selection.nodeDisplayId===undefined||node.nodeDisplayId===selection.nodeDisplayId));
  return matches.length===1?matches[0]:undefined;
}
