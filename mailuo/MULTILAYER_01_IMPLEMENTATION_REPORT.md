# MULTILAYER-01 implementation checkpoint 3

Baseline: d3c1c966d27d95366c94da20384ecea2a1167c1f
Branch: work/multilayer-01

## Layout strategy change

Authored relation projections encode relation participation as synthetic hub-to-participant spokes. These edges express membership, not a semantic left-to-right flow. Running ELK layered on them imposes artificial ranks and can create unnecessary crossings in people/event/relation networks.

Changes:
- LocalLayoutProblem now accepts an explicit algorithm ('layered' | 'stress').
- The generic local-layout adapter retains layered as its default for existing ordered-flow callers.
- layoutAuthoredDisplays selects ELK stress for authored knowledge-network layers, where relation spokes are undirected membership geometry rather than semantic flow direction.
- Explicit author positions remain fixed and are still applied after ELK positions are computed.
- Added runtime coverage for stress output completeness, finite coordinates and repeatability on a cyclic multi-hub-like graph.

This is a topology/semantics-driven change, not an assertion that stress layout solves every graph. It should improve relational network structure compared with imposing a false hierarchy. Real Newton-case comparison is still required.

## Added validation

- tests/runtime/local-layout.test.mjs: stress layout smoke and deterministic repeat check.

## Remaining work

- Hub/participant joint optimization after node positions are established.
- Relation-aware routing and crossing minimization across shared participants.
- Layer-space arrangement and depth-aware visual attenuation.
- Browser validation against Newton data.
- Full build and editor CI.

No local build or browser run was possible in the GitHub API editing environment. Do not accept this checkpoint until local ELK stress availability, build, runtime tests and actual browser geometry are verified.
