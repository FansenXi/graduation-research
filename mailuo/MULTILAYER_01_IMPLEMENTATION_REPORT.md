# MULTILAYER-01: perceptual relation tracing

Branch: work/multilayer-01
Parent: df8243b5c7983e9754ce99e49f3c1fb0791ed6ea

## Design decision

Keep authored relation branches straight by default. Do not use curvature or edge bundling as the primary response to visual clutter. When a relation neighbourhood is active, use focus+context opacity to guide attention while preserving every branch's identity, endpoints and geometry.

## Implementation

- Added pure `authored-edge-attention.ts`.
- Neutral state returns full opacity for every branch.
- When the caller supplies a focused relation neighbourhood, its branches retain full visual weight and unrelated branches receive a nonzero context weight (0.24).
- AuthoredEdgeField applies this factor to the branch opacity. The same effective opacity is used by the edge label state, while picking still uses the original visible IDs and branch identity.
- No branch is removed, rerouted, bundled or geometrically modified by the attention policy.

## Tests

Added `authored-edge-attention.test.mjs` for neutral state, focused/context weighting, nonzero context visibility and geometry/identity immutability.

## Limitations

This implements the renderer-side focus/context mechanism for a supplied focused branch set. It does not itself compute the complete graph neighbourhood from a hovered node; that interaction source must be verified and connected at the canvas/controller boundary. It also does not solve node layout, all edge crossings or screen-space label collision.

No local build/runtime/browser verification was available here. Do not claim tests passed.
