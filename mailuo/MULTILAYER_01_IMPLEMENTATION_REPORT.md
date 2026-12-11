# MULTILAYER-01 implementation checkpoint 4

Branch: work/multilayer-01
Parent: 4d175ce544c37b2367a84ae446f8e5e5d40fee5a

## Relation hub refinement

Added `relation-hub-layout.ts` and integrated it into `layoutAuthoredDisplays()` after record positions have been finalized.

The hub is still a derived geometry object, not a historical record. The new deterministic candidate search:
- starts from ELK's hub position and participant centroid;
- searches rings around the participant centroid;
- rejects candidates overlapping participant/record footprints;
- avoids placing hubs too close to already placed hubs;
- scores branch-length balance and angular separation;
- uses stable hub renderId ordering;
- never changes authored record coordinates or relation/branch identities.

Added runtime tests for collinear participants, unobstructed two-participant midpoint, deterministic output/input immutability, and nearby hub separation.

## Important limitations

This is a first bounded geometric refinement, not a complete hypergraph optimizer. It does not yet route branches around unrelated nodes, jointly optimize multiple hubs against all branch crossings, or use actual measured label rectangles. The candidate search is deterministic but requires calibration against Newton data.

No local build, runtime tests or browser rendering were run in the GitHub API environment. Do not treat this checkpoint as validated until the local ELK stress build and all layout tests run.
