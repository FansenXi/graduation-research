# MULTILAYER-01 implementation checkpoint: strict layer-local layout isolation

Parent: 21ba614502628387e4bab630dd30ca80b0856492
Branch: work/multilayer-01

## Problem corrected

The authored layout path contained an all-fixed shortcut that merged every layer's node and aggregate-hub keys into one ELK graph. That contradicted the product's coordinate model: each layer has its own local coordinate plane, scale and origin. Numerically equal local positions in separate layers are not spatial collisions and must not influence each other's layout.

## Changes

- Removed the all-fixed cross-layer graph merge. Every layer is now laid out independently even when all record displays have authored fixed positions.
- Fixed constraints are now scoped strictly to the current layer's node IDs.
- Relation hub placement uses explicit layerId grouping. Same-layer record obstacles and already placed same-layer hubs are considered; hubs in other layers are not.
- Replaced the relation hub layout helper with a deterministic per-layer implementation and full-circle angular balance objective.
- Added tests for independent layer planes, same-layer hub separation, collinear participants and input-order determinism.

## Scope

No new scale configuration UI or persistence behavior was added. Existing per-layer scale/origin/depth semantics remain unchanged.

## Validation status

Not compiled or executed in the GitHub API environment. Local TypeScript build, layout-engine runtime tests, authored-layout-hub tests and full editor CI are still required. This checkpoint fixes a concrete coordinate-space mixing defect; it does not claim to solve all node placement, route crossing or visual readability problems.
