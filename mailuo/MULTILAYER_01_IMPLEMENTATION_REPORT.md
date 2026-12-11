# MULTILAYER-01 checkpoint: layer-local relation hub coordinates

Branch: work/multilayer-01
Parent: fd771c461ea70c0bb196167403484afded31bce9

## Coordinate-system decision implemented

Each authored layer retains its own local coordinate plane. Relation hub candidate placement, node obstacles and hub-to-hub separation are evaluated only among geometries belonging to the same layer. Numerically equal local coordinates in two different layers are not treated as collisions or repulsion.

`layoutRelationHubs` now receives explicit `layerId`, participant positions and same-layer record obstacles. It keeps per-layer placed-hub sets and deterministic layer/render identity ordering. `layoutAuthoredDisplays` supplies obstacles from record nodes in the aggregate's own layer and writes the refined hub position back by renderId.

The angular objective now penalizes deviation from equal angular gaps around the full circle, rather than only penalizing gaps below a threshold. This is a geometric heuristic, not a complete hypergraph optimizer.

## Per-layer scale configurability

The repository already supports a persisted per-layer `mailuoLayerSpace` extension containing `scale`, `originX`, `originY`, written through `layer.space.set`. `inspectAuthoredLayerSpaces`, `setAuthoredLayerSpace`, and `ensureAuthoredLayerSpaces` validate and persist it. `deriveAuthoredLayerPlan` uses persisted scale/origin when supplied; otherwise it derives adaptive scale from layer content bounds. Depth is independently configurable through the authored layer depth mechanism.

This checkpoint does not change that persistence contract or add a new scale UI. It preserves independent scales and local coordinate systems.

## Tests added/updated

- Same local coordinates in different layers do not cause cross-layer hub repulsion.
- Hubs in the same layer repel/avoid each other.
- Collinear participants move hub off-axis and away from same-layer record footprints.
- Two participants retain a balanced midpoint when unobstructed.

## Not validated here

No local TypeScript build, runtime tests, full editor CI or browser run was available in the GitHub API editing environment. The commit must be locally compiled and tested before acceptance. Full route planning, multi-hub/global branch crossing optimization, screen-space collision refinement and Newton project browser validation remain outstanding.
