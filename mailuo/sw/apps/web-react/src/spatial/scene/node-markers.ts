import type {SpatialNode} from '../../../../../packages/spatial-engine/src/index.js';

/**
 * Structural marker field membership.
 *
 * Relation hubs (`kind: 'aggregate'`) are routing points, not objects: their projected coordinates,
 * runtime frames, branch convergence and virtual hit targets must stay intact, but the 3.6px box
 * painted here read as a solid object node at every branch/dashed-line junction. Records use their
 * own field; group and portal markers keep the structural box.
 */
export function shouldPaintStructuralMarker(node:Pick<SpatialNode,'kind'>):boolean {
  return node.kind !== 'record' && node.kind !== 'aggregate';
}
