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
  readonly hasUsableReturn?: boolean;
}

export type WheelRouteSelection<Candidate extends WheelRouteCandidate> =
  | { readonly kind: 'none' }
  | { readonly kind: 'return' }
  | { readonly kind: 'direct'; readonly direction: WheelRouteDirection; readonly layerId: string; readonly option: Candidate }
  | { readonly kind: 'choices'; readonly direction: WheelRouteDirection; readonly layerId: string; readonly options: readonly Candidate[] };

/**
 * `enter` takes the first layer (author order) with a valid candidate; `exit`
 * prefers a usable return, else the last such layer. Candidates are deduplicated
 * by `node.id` (first occurrence kept); 1 → `direct`, several → `choices`,
 * none → `none`.
 */
export function selectWheelRoute<Candidate extends WheelRouteCandidate>(
  input: WheelRouteInput<Candidate>,
): WheelRouteSelection<Candidate> {
  const { layers, direction, candidates, hasUsableReturn } = input;
  if (direction === 'exit' && hasUsableReturn) return { kind: 'return' };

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
