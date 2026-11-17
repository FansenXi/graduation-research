# Standalone runtime primitives

The included modules expose independent checks for result-summary structure, process lifecycle evidence, and renderer launch markers. Their CPU tests use synthetic summaries, fake process operations, and invented device identifiers; they do not start CARLA, Docker, or GPU processes.

The existing launcher already calls renderer identity and cleanup functions in `gpu_evidence.py`, so it uses the updated module in this snapshot. It does not pass the new optional `expected_launch_token` parameter; those launcher calls therefore do not enforce the new launch-marker check. The added `client_results.py` and `process_lifecycle.py` modules are not wired into that launcher. The reviewed research launcher and its resource policy are excluded because that policy contains deployment-specific host and device assignments. Summary validation checks supplied fields and does not authenticate their physical origin or establish a formally verified pair. Process cleanup requires the caller to provide a trusted allocation, hold the correct lock, and enforce the complete surrounding lifecycle.

Renderer identity records require a valid process start time, executable device and inode, and absolute executable path before they can be remembered or signalled. A present launch-token digest must be well formed and match across records; explicitly requesting a token also requires its digest. Complete records without a digest remain supported for the existing launcher. Incomplete or malformed identities are rejected without signalling.

Run the two targeted test files with `PYTHONPATH=src` in addition to the existing CPU suite. `SOURCE_SHARED_RUNTIME.json` records the exact frozen research blobs and the test-fixture substitutions.
