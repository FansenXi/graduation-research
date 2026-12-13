/**
 * Pure wheel-reading destination selector. Layer priority follows the
 * author-saved `layers` array order alone; within the winning layer the first
 * candidate in caller order (the authored `transitions` array order) wins.
 */
import type {AuthoredLayer, AuthoredViewNodeDisplay} from '../../../packages/core-model/src/index.js';
import type {CameraStateSnapshot} from './spatial/contracts.js';

export type WheelRouteDirection = 'enter' | 'exit';

export interface WheelRouteCandidate {
  readonly layer: Pick<AuthoredLayer, 'id'>;
  readonly node: Pick<AuthoredViewNodeDisplay, 'id'>;
}

export interface WheelRouteInput<Candidate extends WheelRouteCandidate> {
  readonly layers: readonly Pick<AuthoredLayer, 'id'>[];
  readonly direction: WheelRouteDirection;
  readonly candidates: readonly Candidate[];
}

export type WheelRouteSelection<Candidate extends WheelRouteCandidate> =
  | { readonly kind: 'none' }
  | { readonly kind: 'direct'; readonly direction: WheelRouteDirection; readonly layerId: string; readonly option: Candidate };

/**
 * `enter` takes the first layer (author order) with a valid candidate; `exit`
 * takes the last such layer. Within that layer the first candidate in caller
 * order is the destination (targets are never re-sorted); none → `none`.
 */
export function selectWheelRoute<Candidate extends WheelRouteCandidate>(
  input: WheelRouteInput<Candidate>,
): WheelRouteSelection<Candidate> {
  const { layers, direction, candidates } = input;
  const ordered = direction === 'enter' ? layers : [...layers].reverse();
  for (const layer of ordered) {
    const option = candidates.find(candidate => candidate.layer.id === layer.id);
    if (option) return { kind: 'direct', direction, layerId: layer.id, option };
  }
  return { kind: 'none' };
}

/** Minimal visit identity for the reciprocal-return camera optimization. */
export interface WheelReciprocalVisit {
  readonly viewScope: string;
  readonly direction: WheelRouteDirection;
  readonly sourceDisplayId?: string;
  readonly landingDisplayId?: string;
}

/**
 * A wheel trip is a reciprocal return only when the currently selected display
 * equals the visit's landing display and the chosen destination equals that
 * visit's source, in the same scope, and the trip runs opposite to the visit's
 * stored direction (an `enter` visit returns via `exit`, and vice versa).
 * Same-record sibling displays are distinct and never match.
 */
export function isReciprocalReturn(params: {
  readonly viewScope: string;
  readonly direction: WheelRouteDirection;
  readonly sourceDisplayId: string | undefined;
  readonly destinationDisplayId: string;
  readonly visit: WheelReciprocalVisit | undefined;
}): boolean {
  const { viewScope, direction, sourceDisplayId, destinationDisplayId, visit } = params;
  if (!visit || visit.viewScope !== viewScope) return false;
  const opposite: WheelRouteDirection = visit.direction === 'enter' ? 'exit' : 'enter';
  if (direction !== opposite) return false;
  // All four concrete display endpoints must be present (non-empty). Otherwise a
  // missing current source and missing visit landing would match as
  // `undefined === undefined`, and empty strings would match each other.
  if (!sourceDisplayId || !destinationDisplayId || !visit.sourceDisplayId || !visit.landingDisplayId) return false;
  return sourceDisplayId === visit.landingDisplayId && destinationDisplayId === visit.sourceDisplayId;
}

export interface WheelReadingFrame {
  viewScope:string;
  displayId:string;
  direction:WheelRouteDirection;
  at:number;
  camera:CameraStateSnapshot;
}

// A burst of wheel events makes one history entry if it reaches a layer boundary.
// Only a settled view after a pause can replace the departure camera. Input events
// can be delayed by drawing a dense scene. Reduced motion settles in one frame,
// so also require a pause. Neither condition authorizes or delays navigation.
const WHEEL_HISTORY_PAUSE_MS=600;
export function wheelDeparture(previous:WheelReadingFrame|undefined,input:WheelReadingFrame,settled:boolean,
  priorLayerRatio?:number):WheelReadingFrame{
  // Spatial reading accumulates one layer step across pauses. Its start
  // camera must have exactly the same lifetime as the input magnification.
  // Free zoom uses the settled-camera pause rule above.
  const continuing=priorLayerRatio===undefined
    ?!settled||!!previous&&input.at-previous.at<WHEEL_HISTORY_PAUSE_MS
    :priorLayerRatio!==1;
  const continued=previous&&input.viewScope===previous.viewScope&&input.displayId===previous.displayId&&
    input.direction===previous.direction&&input.at>=previous.at&&continuing;
  return continued?{...input,camera:previous.camera}:input;
}
