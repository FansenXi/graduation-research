# Standalone runtime primitives

The included modules expose independent checks for result-summary structure, process lifecycle evidence, and renderer launch markers. Their CPU tests use synthetic summaries, fake process operations, and invented device identifiers; they do not start CARLA, Docker, or GPU processes.

These primitives are not wired into the launcher in this snapshot. The reviewed research launcher and its resource policy are excluded because that policy contains deployment-specific host and device assignments. The existing launcher retains its prior behavior. Summary validation checks supplied fields and does not authenticate their physical origin or establish a formally verified pair. Process cleanup requires the caller to provide a trusted allocation, hold the correct lock, and enforce the complete surrounding lifecycle.

Run the two targeted test files with `PYTHONPATH=src` in addition to the existing CPU suite. `SOURCE_SHARED_RUNTIME.json` records the exact frozen research blobs and the test-fixture substitutions.
