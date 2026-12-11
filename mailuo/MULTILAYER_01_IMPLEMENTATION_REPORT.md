# MULTILAYER-01: relation tracing and straight-line branch separation

Parent: c59b4185e4483dc8d9966c2505e6eb4447689a96
Branch: work/multilayer-01

## Changes

1. Hover-to-relation tracing is now connected in GraphScene. Hovering a record or relation hub resolves the complete authored relation display(s) incident to that render ID. The focus key is (relationId, displayId), so multiple displays of one historical relation remain separately scoped. All role branches in a focused display receive the same attention weight.
2. Explicit relation selection and hover attention are unioned. Unrelated branches remain visible with reduced opacity; relation geometry and identity are not removed.
3. Coincident branches now use parallel straight screen-space offsets instead of quadratic curves. Each offset is computed perpendicular to the projected endpoint pair, then unprojected at the original endpoint depths. Picking follows the actual offset straight segment. This preserves the straight-line-first visual grammar while separating otherwise pixel-identical branches.
4. Added tests for hover resolution, display scoping, hub hover, selection union, neutral state and geometry immutability.

## Design constraints preserved

- No edge bundling.
- No global curve routing.
- No mutation of historical relation or branch identities.
- No cross-layer local-coordinate comparisons.
- Focus/context changes visual attention only, not topology.

## Validation status

No local build, runtime execution or browser capture was available in this GitHub API environment. Tests are committed but not claimed as passing. Required: web TypeScript build; authored-relation-focus, authored-edge-attention, authored-edge-geometry and authored-edge-selection runtime tests; full editor CI; Newton browser checks for hover, multi-role parallel lines, picking alignment and 2D/3D views.

## Remaining product-level risks

This closes the hover producer and replaces default coincident curves with straight parallel offsets, but does not prove that dense lower-layer node layout or all projected relation crossings are solved. Those require same-camera Newton data capture and visual/user-task validation. Screen-space label overlap and depth-based context treatment also remain to be validated.
