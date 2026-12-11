# MULTILAYER-01 corrective batch: layer-local layout and candidate-consistent relation hubs

Branch: work/multilayer-01
Parent: 0c09c5bf04dd370d8e38db20cae58cb5173192db

## Changes

1. Removed the stale allFixed cross-layer merge path and scoped fixed-position constraints to each layer's own group. Fully manual layers now remain independent.
2. Kept relation hub obstacle and hub-to-hub comparisons within the owning layer-local coordinate plane. Dense cases use deterministic soft overlap penalties rather than aborting the full layout when no collision-free candidate exists.
3. Fixed authored-layout refinement so candidate node arrangements recompute derived relation hubs from the candidate participant positions. Previously the refinement moved/swapped nodes while retaining baseline hub positions, leaving stale branch geometry and potentially reintroducing sharp spikes.
4. Preserved author record positions for fixed/manual layers and did not change per-layer scale/origin/depth configuration or add new product features.

## Remaining known limitations

- This does not yet implement global multi-relation route optimization or crossing minimization; the renderer still draws most relation branches as straight spokes, with special curves for coincident endpoint pairs.
- Screen-space refinement still uses simplified reference-camera assumptions and requires review against actual per-layer world transforms and Newton data.
- The current stress strategy needs real-data comparison against layered layout; this commit does not claim it is universally superior.

## Verification

No local TypeScript build, runtime tests, full editor CI, or browser capture was available in the GitHub API editing environment. The branch must be compiled and tested locally before acceptance. Required: layout-engine build; spatial-engine build; local-layout, relation-hub-layout, authored-layout-hub tests; full editor CI; then same-camera Newton screenshots/recording.
