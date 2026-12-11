# MULTILAYER-01: joint per-layer relation-hub optimization

Branch: work/multilayer-01
Parent: 110770c3796d4202d637042e05568189094a7a84

## Design change

The previous relation-hub algorithm placed hubs greedily one at a time. Its objective considered node clearance, hub proximity, branch-length balance and angular distribution, but not crossings between different relations. A locally good hub could therefore create a globally poor layer graph.

The new implementation performs deterministic coordinate descent over all hubs in each layer-local plane:
- generate a stable candidate set for each hub from its ELK seed and participant centroid;
- initialize all hubs from their ELK seeds;
- optimize each hub against all other current hubs and their participant branches;
- include strict branch-crossing penalties while exempting genuinely shared participant endpoints;
- repeat bounded sweeps until stable or the configured sweep count is reached;
- process layers independently; no cross-layer local-coordinate comparisons occur.

The objective still preserves participant positions and penalizes hub/node overlap, hub/hub overlap, branch-length variance, angular imbalance and displacement from the ELK seed.

## Tests

Expanded relation-hub-layout runtime tests for same-layer multi-relation interaction, deterministic input-order behavior and cross-layer isolation. Existing collinear and two-participant cases remain.

## Important limitations

This is joint hub-position optimization, not yet a complete route planner. Branches are still predominantly straight spokes (except coincident-pair curves); no obstacle-avoiding polyline or spline routing has been added. The crossing objective evaluates hub-to-participant segments, not final screen-projected curves. Label footprints are not yet part of the hub objective.

## Validation

No local compiler, runtime test runner or browser was available in the GitHub API editing environment. No tests are claimed as passing. Local validation must run layout-engine and spatial-engine builds, relation-hub-layout/authored-layout-hub/local-layout runtime tests, full editor CI, and Newton-project browser comparison before acceptance.
