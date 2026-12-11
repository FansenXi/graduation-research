# MULTILAYER-01 corrective batch: remove stale cross-layer layout path

Branch: work/multilayer-01
Parent: 36b6a585d171ed1feb8cb228c63660a1cbaf1cac

## Correction

A review of the branch HEAD found that authored-layout.ts still contained an allFixed branch even though the variable declaration had been removed in an earlier edit. It also allowed fixed constraints to be applied across the merged group. This contradicted the intended independent layer-local coordinate model and could fail TypeScript compilation.

This corrective commit:
- removes the stale allFixed merge branch;
- scopes fixed-position constraints to the current layer;
- guarantees that each authored layer group is sent to the layout adapter independently, including fully manual arrangements.

No scale/origin/depth UI or new product feature is included.

## Verification status

The GitHub editing environment cannot execute the TypeScript compiler or runtime tests. The code diff is committed, but compilation and the full test suite remain unverified. Do not treat this commit as a validated release. The next local run must include layout-engine TypeScript build and authored-layout-hub runtime tests before UI testing.
