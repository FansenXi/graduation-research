# MULTILAYER-01 implementation checkpoint 2

Baseline: d3c1c966d27d95366c94da20384ecea2a1167c1f
Parent implementation: ec19e03b2af0e56bb88a296ba6a915f4667377d0
Branch: work/multilayer-01

## Additional fix: coincident multi-role branches

The previous renderer grouped coincident endpoint pairs only among selectedRenderIds. In the default unselected state, multiple role branches with identical endpoints were rendered on the exact same straight segment and visually collapsed into one line. This made valid role branches appear missing.

Changes:
- authoredCoincidentBranchGroups now computes coincident endpoint groups across all projected branches; the selection argument remains for API compatibility but no longer scopes geometry visibility.
- AuthoredEdgeField draws the separated quadratic curve for coincident branches even when they are not selected. Selection only changes emphasis styling.
- The actual curve is sampled into the same screen-space segments used by picking. AuthoredEdgePickGeometry.pickSegments makes hit testing follow the rendered curve rather than the invisible straight chord.
- Existing relationId, displayId, branchId, role, participantId and endpoint identities remain unchanged.

## Files changed in this checkpoint

- mailuo/sw/apps/web-react/src/authored-edge-selection.ts
- mailuo/sw/apps/web-react/src/authored-edge-geometry.ts
- mailuo/sw/apps/web-react/src/spatial/scene/AuthoredEdgeField.tsx
- mailuo/sw/tests/runtime/authored-edge-selection.test.mjs

## Verification status

Not locally compiled or browser-tested in this environment. The GitHub API editing environment cannot run the local TypeScript build, runtime tests, WebGL renderer or Edge browser.

Required local checks:
1. Build web TypeScript and Vite.
2. Run authored-edge-selection runtime tests.
3. Run AuthoredEdgeField runtime/browser tests.
4. In the Newton project, inspect unselected multi-role branches that share the same endpoint pair.
5. Verify each branch is separately visible and its curve can be picked at the visible curve location, not at the straight chord.
6. Compare default, hover and selected states.

This is still not a complete MULTILAYER-01 release. Layer depth/spacing, full hub-participant joint optimization, route planning for non-coincident edges, complete cross-layer hit/navigation policy and real Newton browser evidence remain unverified or incomplete.
