# MULTILAYER-01: connect node hover to relation-level attention

Branch: work/multilayer-01
Parent: 0f32c362405fcc2f203d0d04292490f7ee49861b

## Implementation

- Added a pure resolver that maps a hovered render ID to complete authored relation displays incident to it.
- The attention unit is `(relationId, displayId)`, not an individual branch and not relationId alone. This preserves separate authored displays of the same historical relation.
- GraphScene derives hover focus from its existing hovered node state, unions it with explicit selected relation branches, and passes the combined set to AuthoredEdgeField.
- All role branches in the matched display are emphasized together. Unrelated branches remain visible at context weight; topology, IDs, endpoints and geometry are not filtered.
- Added tests for participant hover, relation hub hover, multiple displays, neutral state and union with explicit selection.

## Known remaining work

- Verify role-label attenuation and zoom behavior in browser.
- Replace coincident-branch curves with parallel straight offsets where feasible, preserving straight-line-first design.
- Improve multi-layer projection and label collision.
- Real Newton browser evidence is still required.

## Verification

No local build, runtime tests or browser run available in this environment. The committed tests are not claimed as passing.
