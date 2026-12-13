# Multi-semantic relations and historical relation rebuild

> Historical checkpoint through `28e43e0`. See the [current editor report](SEMANTIC_EDITOR_REPORT.md) for updated behavior, validation and known limits.

Branch: feature/multi-semantic-relations
Base: mailuo
Implementation status: code committed; local build/runtime/browser verification not yet executed.

## Decisions implemented

### 1. Direct relation uniqueness

- An unordered pair of distinct record IDs has one canonical direct binary relation identity.
- Legacy relation types and role names do not create separate direct links for the same pair.
- Relation type, role assignment, fields, source references and legacy payload are retained as independent semantic assertions.
- Hyperedges are not decomposed into pairwise links. Duplicate hyperedges are equivalent only when their complete role-labelled participant assignment is identical.
- New/edited relation writes are rejected when they collide with another existing relation. Legacy duplicates remain loadable until explicit rebuild, so opening an old project does not mutate it.

### 2. Semantic assertion model and editing commands

RelationEntity.mailuoSemantics is a versioned extension containing:
- stable semantic IDs;
- original relation type and schema version;
- original role assignments;
- fields, legacy payload and declared source IDs;
- original relation IDs absorbed into the canonical identity;
- persisted fusion seed.

The rebuild materializes a first semantic assertion for every legacy relation, including relations that had no duplicate. A relation may subsequently contain zero or more semantic assertions.

Added workspace commands:
- relation.semantic.upsert
- relation.semantic.remove

Semantic upsert validates the semantic schema, exact direct endpoint pair, typed source references, source existence and relation revision. It edits the existing relation; it does not create a second edge. Removing a semantic assertion leaves the canonical relation identity intact.

### 3. Historical rebuild

rebuildPortablePackRelations(pack, seed) is asynchronous and supports workspace formats 0.5.1, 0.5.2 and 0.5.3. It:
- groups duplicate binary links by unordered endpoint pair;
- groups duplicate hyperedges only by exact role-labelled participant structure;
- chooses a stable canonical relation ID (lexicographically smallest source ID);
- shuffles semantic assertion processing order with seeded Fisher-Yates;
- persists the seed and all absorbed source IDs;
- remaps relation references throughout views, contexts, citations, organization and opaque structured root resources;
- validates the rebuilt pack using the matching workspace decoder before returning it.

The seed randomizes semantic assertion processing order, not semantic content or canonical identity. Repeating a rebuild with the same seed is reproducible. Existing fused relations retain their source-ID aliases and conflict records during subsequent rebuilds.

### 4. Authored display consolidation

During rebuild, duplicate displays of the same canonical relation in the same layer are merged into one display. Separate layers may still display the same relation independently.

Each branch receives a semanticId, so role names from different historical relation types are validated against the correct semantic assertion rather than against only the canonical relation's compatibility roles.

Display and branch styles are remapped to the surviving display/branch IDs. Non-conflicting style properties are combined. Conflicting display metadata or style properties are preserved in rebuild report metadata (displayConflicts / branchConflicts) rather than silently overwritten. If different branches reuse the same branch ID, the rebuild assigns a deterministic collision-safe ID and remaps its style targets. Unknown branch extension properties are merged when compatible and conflicting values are recorded.

New relation-display.add writes reject a second direct binary display for the same participant pair in one layer, even if the caller supplies a different legacy relation ID. One display in another layer remains valid.

### 5. Downstream compatibility

- Authored display diagnostics resolve branch roles through semanticId.
- Projection validates and emits semanticId on projected branches.
- Partial-display accounting is scoped per semantic assertion.
- Record fusion remaps participant IDs and typed record references inside semantic assertions, not just the canonical relation's base roles and fields.
- Package import validates semantic schemas, source IDs and source-reference fields.

## Tests added or extended

- relation uniqueness and legacy duplicate loading;
- binary relations with reversed endpoint order and different role names;
- hyperedge equivalence versus different role assignments;
- seeded semantic order, canonical ID stability, singleton materialization and idempotency;
- semantic add/remove commands, endpoint mismatch rejection and source preservation;
- historical 0.5.1 rebuild with relation reference remapping;
- duplicate authored-display consolidation, branch semantic binding, branch-ID collision handling, style remapping and projection;
- 0.5.3 rebuild and V3 decoder validation;
- CLI command discovery;
- authored display creation uniqueness within a layer and independent display across layers.

## Important constraints / known limits

- No destructive in-place migration is performed on the source pack. The rebuild returns a new pack; callers must persist the returned candidate only after validation.
- Canonical relation identity is deterministic, not random. Randomness applies only to semantic processing order and is persisted as a seed.
- When multiple existing semantic assertions could match one legacy display branch, rebuild aborts with an explicit ambiguity error instead of guessing.
- Conflicting display/style metadata is retained in rebuild conflict metadata; a UI for reviewing those conflicts is not part of this code batch.
- The new semantic commands are exposed through the workspace command registry; a dedicated semantic editor UI is not yet implemented.
- The GitHub editing environment cannot run TypeScript builds, runtime tests, editor CI or browser interactions. No test pass is claimed.

## Required local verification

Run from mailuo/sw:
1. npm run build:core
2. node tests/runtime/relation-semantics.test.mjs
3. node tests/runtime/relation-semantic-commands.test.mjs
4. node tests/runtime/relation-rebuild.test.mjs
5. node tests/runtime/relation-rebuild-v3.test.mjs
6. node tests/runtime/authored-display-projection.test.mjs
7. node tests/runtime/authored-view-commands.test.mjs
8. node tests/runtime/workspace-cli-discovery.test.mjs
9. node tools/test-editor.mjs

Then run the rebuild on a copy of the Newton workspace and compare:
- relation count before/after;
- semantic assertion count against original relation count;
- all citation/context relation references resolved;
- authored display count per layer;
- no projection issues for merged semantic branches;
- styles and branch IDs preserved or explicitly listed as conflicts.
