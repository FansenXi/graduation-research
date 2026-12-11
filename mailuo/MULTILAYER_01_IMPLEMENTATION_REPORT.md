# MULTILAYER-01 implementation checkpoint

Baseline: d3c1c966d27d95366c94da20384ecea2a1167c1f
Branch: work/multilayer-01

## Implemented in this checkpoint

1. Authored context layers retain ordinary labels during detail focus. The legacy semantic-zoom context-label suppression remains for non-authored projections; authored multilayer labels are no longer removed by that branch.
2. Visible authored partial branches are no longer suppressed merely because fewer than two distinct participant displays survive. The helper now rejects only malformed render endpoints; projection remains responsible for invalid authored bindings.
3. Relation hubs retain the independent ELK hub position. The post-layout participant-centroid replacement, fixed-distance normal nudges, and refinement-time centroid recomputation were removed. Node-only refinement treats the ELK hub position as stable geometry.

## Changed files

- mailuo/sw/apps/web-react/src/spatial/focus-layer.ts
- mailuo/sw/apps/web-react/src/spatial/authored-edge-visibility.ts
- mailuo/sw/apps/web-react/src/spatial/interaction/LabelLayer.tsx
- mailuo/sw/packages/layout-engine/src/authored-layout.ts
- mailuo/sw/packages/spatial-engine/src/authored-layout-refinement.ts
- mailuo/sw/tests/runtime/authored-edge-visibility.test.mjs
- mailuo/sw/tests/runtime/authored-spatial.test.mjs

## Important limitations

This is an implementation checkpoint, not an accepted product release.

The GitHub API environment used to create this commit cannot run the repository's local TypeScript build, runtime suite, Edge browser, Playwright, or capture local UI recordings. Those checks must be run locally against this branch before judging the result.

This checkpoint deliberately does not yet change background hit-testing into cross-layer navigation. The current focus-only edit-hit policy is retained to avoid allowing context nodes to steal editing gestures. A separate explicit transition-target navigation policy needs browser evidence and must be implemented without conflating read selection with edit dragging.

The current ELK hub position is now preserved rather than overwritten by a centroid heuristic. It is not yet a full joint optimization of participant positions, hub positions, and routed branch paths. That larger step requires real Newton-case baseline geometry and measured constraints. No polyline route or route-based picking change is included.

## Required local verification

1. Rebuild core, layout-engine, spatial-engine, and web.
2. Run authored-edge-visibility runtime tests.
3. Run authored-spatial runtime tests.
4. Run full editor CI.
5. Open a copy of the Newton project in Edge at 1440x900 and 1024x768.
6. Capture layer visibility, label counts, partial branch pipeline, hub local/world positions, branch lengths and angles.
7. Compare before/after with the same project snapshot and camera.

Do not mark MULTILAYER-01 complete until local build, full CI, and real-browser evidence are reviewed.
