/**
 * Pure wheel-reading destination selector. Layer priority follows the
 * author-saved `layers` array order alone; within the chosen layer, distinct
 * node displays stay separate and repeated mappings of one display collapse.
 */
import type {AuthoredLayer, AuthoredViewNodeDisplay} from '../../../packages/core-model/src/index.js';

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
  | { readonly kind: 'direct'; readonly direction: WheelRouteDirection; readonly layerId: string; readonly option: Candidate }
  | { readonly kind: 'choices'; readonly direction: WheelRouteDirection; readonly layerId: string; readonly options: readonly Candidate[] };

/**
 * `enter` takes the first layer (author order) with a valid candidate; `exit`
 * takes the last such layer. Candidates are deduplicated by `node.id` (first
 * occurrence kept); 1 → `direct`, several → `choices`, none → `none`.
 */
export function selectWheelRoute<Candidate extends WheelRouteCandidate>(
  input: WheelRouteInput<Candidate>,
): WheelRouteSelection<Candidate> {
  const { layers, direction, candidates } = input;
  const ordered = direction === 'enter' ? layers : [...layers].reverse();
  for (const layer of ordered) {
    const options = dedupeByDisplay(candidates, layer.id);
    if (options.length === 0) continue;
    if (options.length === 1) return { kind: 'direct', direction, layerId: layer.id, option: options[0] };
    return { kind: 'choices', direction, layerId: layer.id, options };
  }
  return { kind: 'none' };
}

function dedupeByDisplay<Candidate extends WheelRouteCandidate>(
  candidates: readonly Candidate[],
  layerId: string,
): Candidate[] {
  const seen = new Set<string>();
  const options: Candidate[] = [];
  for (const candidate of candidates) {
    if (candidate.layer.id !== layerId || seen.has(candidate.node.id)) continue;
    seen.add(candidate.node.id);
    options.push(candidate);
  }
  return options;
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
