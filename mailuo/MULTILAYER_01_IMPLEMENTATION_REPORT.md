# MULTILAYER-01 implementation checkpoint: batch repair of layer-local layout

Branch: work/multilayer-01
Parent: 7d8fd1687b323df1a4e5c1116ef6f96e66565701

## Fixed defects

1. Removed the stale allFixed cross-layer merge path from authored-layout.ts. The current source referenced an undeclared allFixed variable and could fail TypeScript compilation. Every authored layer now remains a separate layout group, including fully manual views.
2. Fixed-position constraints are scoped to node displays in the current layer only. Distinct layer-local coordinate planes are no longer merged or compared by the authored layout pass.
3. Relation hub placement remains layer-scoped. Hub collision scoring now uses soft overlap penalties rather than returning Infinity for every colliding candidate. In dense layouts it chooses the least-conflicting deterministic candidate rather than throwing and aborting the entire editor layout.
4. Kept the existing independent layer scale/origin/depth model unchanged. No new scale UI or product feature was added.

## Regression coverage

Added an integration runtime test with two fully manual layers containing identical local coordinates and equivalent two-participant relations. It asserts:
- authored record coordinates remain exact in both layers;
- each layer's relation hub is computed independently;
- equal local geometry in separate layers yields equal local hub geometry rather than cross-layer repulsion.

## Remaining limitations

This batch repairs coordinate-space contamination and a compile-time defect. It does not yet constitute a complete visual-quality solution. Cross-relation branch routing, global crossing minimization, label-aware hub placement, lower-layer topology strategy comparison and real Newton browser evidence remain to be completed and verified.

## Verification

No local TypeScript build, runtime execution, full editor CI or browser session was available in the GitHub API editing environment. The new tests are committed but not claimed as passing. Run layout-engine build, local-layout runtime, authored-layout-hub runtime, relation-hub-layout runtime, full editor CI, then compare Newton project screenshots at the same camera/viewport before accepting.
