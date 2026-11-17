from copy import deepcopy
from hashlib import sha256
import json
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from test_secure_development_input import synthetic_dir, registration_dir, bind_synthetic_controller
from unittest import mock

try:
    import numpy as np
    import pyarrow as pa
    import pyarrow.parquet as parquet
    import development_behavior as v1
    import development_behavior_v2 as v2
    import secure_development_input as secure
    import test_development_behavior as synthetic
except ModuleNotFoundError:
    v2 = None


BASE = Path(__file__).resolve().parents[1]


def config():
    return json.loads((BASE / "configs/development_behavior_protocol_v2.json").read_bytes())


def cases():
    return json.loads((BASE / "tests/fixtures/development_behavior_v2_cases.json").read_bytes())


def synthetic_bytes(sid, rows):
    buffer = pa.BufferOutputStream()
    parquet.write_table(pa.Table.from_pylist(rows), buffer)
    data = buffer.getvalue().to_pybytes()
    record = {"scenario_id": sid, "files": {"tracks": {"relative_path": f"val/{sid}/scenario_{sid}.parquet",
              "bytes": len(data), "sha256": sha256(data).hexdigest()}}}
    return record, data


class SyntheticGuard:
    """In-memory fixture for v2 arithmetic; OS guard tests are separate."""
    def __init__(self, records_and_data):
        self.sources = {record["scenario_id"]: data for record, data in records_and_data}
        self.state = "anchored"

    def read_checked(self, record, anchor):
        if anchor != "synthetic-anchor" or record["scenario_id"] not in self.sources:
            self.state = "aborted"
            raise ValueError("invalid synthetic source")
        data = self.sources[record["scenario_id"]]
        self.state = "reading"
        return data, {"sha256": sha256(data).hexdigest()}


def track(frames, position, velocity, observed=None, category="0"):
    count = len(frames)
    return {"track_id": "actor", "object_type": "vehicle", "category": category,
            "original_categories": [0], "category_issue": None, "is_av": False, "is_focal": False,
            "frames": np.array(frames), "position": np.column_stack((position, np.zeros(count))),
            "velocity": np.column_stack((velocity, np.zeros(count))),
            "observed": observed if observed is not None else [True] * count, "category_values": [0] * count}


@unittest.skipIf(v2 is None, "development quality tests need PyArrow and NumPy")
class DevelopmentBehaviorV2Tests(unittest.TestCase):
    def test_cli_rejects_misdirected_metadata_before_opening(self):
        with synthetic_dir() as temp, registration_dir() as run_dir:
            sentinel = temp / "unauthorized.parquet"
            sentinel.write_bytes(b"synthetic sentinel")
            options = {"manifest": secure.FIXED_METADATA["manifest"][0], "catalog": secure.FIXED_METADATA["catalog"][0],
                       "base-protocol": secure.FIXED_METADATA["base_protocol"][0], "protocol": secure.FIXED_METADATA["protocol"][0],
                       "cache": Path("D:/Grad/轨迹博弈研究/work/av2_mf"), "cache-provenance": run_dir / "provenance.json",
                       "cache-provenance-sha256": "0" * 64, "cache-provenance-volume": "123", "cache-provenance-file-id": "0" * 32,
                       "identity-ledger-out": run_dir / "ledger.json", "anchor-file": run_dir / "anchor.json",
                       "report": temp / "report.json", "pairs": temp / "pairs.json", "receipt": temp / "receipt.json"}
            for role in ("manifest", "catalog", "base-protocol", "protocol", "cache-provenance", "anchor-file"):
                bad = dict(options)
                bad[role] = sentinel
                argv = ["development_behavior_v2.py", "--control-stdin"]
                for key, value in bad.items():
                    argv.extend(("--" + key, str(value)))
                with self.subTest(role=role), mock.patch.object(sys, "argv", argv), \
                     mock.patch.object(secure.GuardController, "start", side_effect=AssertionError("started worker")) as start, \
                     mock.patch.object(secure._Windows, "read", side_effect=AssertionError("read content")) as read, \
                     mock.patch.object(secure, "_validate_registration_paths", wraps=secure._validate_registration_paths) as registration:
                    with self.assertRaises(ValueError) as rejected:
                        v2.main()
                    if role in ("manifest", "catalog", "base-protocol", "protocol"):
                        expected = "metadata argument does not match registered path: " + role.replace("-", "_")
                        registration.assert_not_called()
                    else:
                        expected = ("metadata registration directory is outside B100" if role == "cache-provenance"
                                    else "metadata registration files do not match their fixed paths")
                        registration.assert_called_once()
                    self.assertEqual(str(rejected.exception), expected)
                    start.assert_not_called()
                    read.assert_not_called()

    def test_mixed_numeric_and_boolean_categories_are_unknown(self):
        for values in ([1, True], [1, 1.0]):
            with self.subTest(values=values):
                bucket, _original, issue = v2.category_info(values, config())
                self.assertEqual((bucket, issue), ("unknown", "multiple_values"))

    def test_registered_protocol_and_independent_synthetic_window_cases(self):
        cfg = config()
        self.assertEqual(sha256((BASE / "configs/development_behavior_protocol_v2.json").read_bytes()).hexdigest(), v2.PROTOCOL_SHA256)
        self.assertEqual(cfg["base_protocol_sha256"], v1.PROTOCOL_SHA256)
        v2.verify_base_producer(Path(v1.__file__))
        with synthetic_dir() as directory:
            altered = directory / "altered.py"
            altered.write_text("not the frozen source", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "source SHA-256 mismatch"):
                v2.verify_base_producer(altered)
        for case in cases()["cases"]:
            with self.subTest(name=case["name"]):
                actor = track(case["frames"], case["position_x"], case["velocity_x"], case["observed"])
                labels, reasons, transitions = v2.classify_windows(actor["frames"], actor["position"], actor["velocity"],
                                                                    actor["observed"], cfg)
                self.assertEqual(labels[case["center_index"]], case["expected"]["state"])
                self.assertEqual(v2.category_info(case["category_values"], cfg)[0], case["expected_category_bucket"])
                if not case["expected"]["window_valid"]:
                    self.assertIn("window_incomplete", reasons)
                self.assertGreaterEqual(transitions, 0)

    def test_bad_velocity_disagrees_with_position_and_records_original_rows(self):
        actor = track([0, 1, 2, 3, 4], [0., 1., 2., 3., 4.], [0.] * 5,
                      [True, True, True, False, False])
        block = v2.motion_block(actor, 0, 5, config())
        self.assertEqual(block["position_net_displacement_m"], 4.0)
        self.assertEqual(block["position_max_from_start_m"], 4.0)
        self.assertEqual(block["position_path_length_m"], 4.0)
        self.assertEqual(block["velocity_speed_integral_m"], 0.0)
        self.assertEqual((block["residual_over_005_m"], block["residual_over_020_m"]), (4, 4))
        self.assertEqual(block["observed_endpoint_pairs"], {"false_to_false": 1, "true_to_false": 1, "true_to_true": 2})
        bouts = v2.source_stop_bouts(actor, config())
        self.assertEqual(len(bouts), 1)
        self.assertEqual(bouts[0]["source_rows"]["max_position_displacement"]["frame"], 4)
        self.assertFalse(bouts[0]["source_rows"]["max_position_displacement"]["observed"])
        labels, reasons, _ = v2.classify_windows(actor["frames"], actor["position"], actor["velocity"], actor["observed"], config())
        self.assertEqual(labels, ["unknown"] * 5)
        self.assertEqual(reasons["source_stopped_position_disagrees"], 1)

    def test_direction_residual_uses_vectors_and_never_crosses_gap(self):
        actor = track([0, 1, 2, 4, 5], [0., .1, .2, 2., 2.1], [0.] * 5,
                      [True, True, True, False, False])
        actor["velocity"][:, 1] = 1.0
        description, intervals = v2.analyze_track(actor, config())
        self.assertEqual([(x["start_frame"], x["end_frame"]) for x in description["blocks"]], [(0, 2), (4, 5)])
        self.assertEqual(len(intervals), 3)
        self.assertAlmostEqual(intervals[0]["residual_m"], np.sqrt(.02))
        self.assertFalse(any(item["observed_pair"] == "true_to_false" for item in intervals))
        self.assertEqual(len(v2.source_stop_bouts(actor, config())), 0)

    def test_three_nested_motion_phase_rules(self):
        for case in cases()["phase_sequence_cases"]:
            with self.subTest(name=case["name"]):
                def convert(rows):
                    return [{"state": state, "start_frame": start, "end_frame": end} for state, start, end in rows]
                result = v2.phase_candidates(convert(case["vehicle"]), convert(case["other"]), config())
                self.assertEqual({key: result[key] for key in ("loose", "vehicle_sequence", "both_sequences")}, case["expected"])

    def test_window_edges_and_minimum_four_consecutive_dual_states(self):
        cfg = config()
        actor = track(list(range(8)), [0.] * 8, [0.] * 8)
        labels, reasons, transitions = v2.classify_windows(actor["frames"], actor["position"], actor["velocity"],
                                                            actor["observed"], cfg)
        self.assertEqual(labels, ["unknown", "unknown", "stopped", "stopped", "stopped", "stopped", "unknown", "unknown"])
        self.assertEqual(reasons, {"window_incomplete": 4})
        bouts = v2.dual_bouts(actor["frames"], actor["position"], labels, "vehicle", cfg)
        self.assertEqual([(x["start_frame"], x["end_frame"], x["duration_s"]) for x in bouts], [(2, 5, .3)])
        labels7, _, _ = v2.classify_windows(actor["frames"][:7], actor["position"][:7], actor["velocity"][:7],
                                             actor["observed"][:7], cfg)
        self.assertEqual(v2.dual_bouts(actor["frames"][:7], actor["position"][:7], labels7, "vehicle", cfg), [])

    def test_noncausal_window_records_observed_boundary(self):
        actor = track([0, 1, 2, 3, 4], [0., .01, .01, .02, .02], [0.] * 5, [True, True, True, False, False])
        labels, _, transition_count = v2.classify_windows(actor["frames"], actor["position"], actor["velocity"],
                                                           actor["observed"], config())
        self.assertEqual(labels[2], "stopped")
        self.assertEqual(transition_count, 1)

    def test_threshold_comparisons_include_equality_and_tolerance_only(self):
        cfg = config()
        operations = {"ge": v2.at_least, "le": v2.at_most, "gt": v2.strictly_above}
        for case in cases()["comparison_cases"]:
            with self.subTest(name=case["name"]):
                self.assertEqual(operations[case["kind"]](case["value"], case["threshold"], cfg), case["expected"])
        frames = np.arange(4)
        for end, expected in ((0.1, True), (0.0999999999995, True), (0.099999999995, False)):
            with self.subTest(displacement=end):
                positions = np.column_stack((np.linspace(0, end, 4), np.zeros(4)))
                bouts = v2.dual_bouts(frames, positions, ["moving"] * 4, "pedestrian", cfg)
                self.assertEqual(bool(bouts), expected)
        for end, expected in ((0.05, 0), (0.0500000000005, 0), (0.050000000005, 1)):
            with self.subTest(residual=end):
                actor = track([0, 1], [0., end], [0., 0.])
                self.assertEqual(v2.motion_block(actor, 0, 2, cfg)["residual_over_005_m"], expected)

    def test_v1_source_only_rule_stays_exact_and_nonfinite_is_unknown(self):
        cfg = config()
        actor = track(list(range(5)), [0.] * 5, [0.1000000000005] * 5)
        labels, _, _ = v2.classify_windows(actor["frames"], actor["position"], actor["velocity"], actor["observed"], cfg)
        self.assertEqual(labels[2], "stopped")
        self.assertEqual(v2.source_state_counts(actor["velocity"], synthetic.protocol())["stopped"], 0)
        self.assertEqual(v2.source_stop_bouts(actor, cfg), [])
        actor["position"][4, 0] = float("inf")
        labels, reasons, _ = v2.classify_windows(actor["frames"], actor["position"], actor["velocity"], actor["observed"], cfg)
        self.assertEqual(labels[2], "unknown")
        self.assertEqual(reasons["nonfinite_derived"], 1)
        with self.assertRaisesRegex(ValueError, "nonfinite derived"):
            v2.motion_block(actor, 0, 5, cfg)

    def test_unknown_and_inconsistent_categories_remain_in_source(self):
        for values, expected_issue in (([9] * 6, "unrecognized_value"), ([None] * 6, "missing"),
                                       ([1, 2, 1, 2, 1, 2], "multiple_values")):
            with self.subTest(issue=expected_issue):
                rows = synthetic.rows()
                for row, category in zip([row for row in rows if row["track_id"] == "ped-1"], values):
                    row["object_category"] = category
                summary, tracks = v2.extract_tracks(pa.Table.from_pylist(rows), synthetic.SID, synthetic.protocol(), config())
                ped = next(item for item in tracks if item["track_id"] == "ped-1")
                self.assertEqual(ped["category"], "unknown")
                self.assertEqual(ped["category_issue"], expected_issue)
                self.assertEqual(summary["category_issues"][expected_issue], 1)
                self.assertEqual(len(tracks), 2)
                flow, pairs = v2.analyze_pairs(synthetic.SID, tracks, synthetic.protocol(), config())
                self.assertEqual(flow["pedestrian"]["near_episode_pairs"], 1)
                self.assertEqual(pairs[0]["other_category"], "unknown")

    def test_candidate_counts_deduplicate_sources_and_stratify_both_categories(self):
        def pair(sid, vc, oc, loose, vehicle_sequence, both_sequences):
            return {"scenario_id": sid, "vehicle_category": vc, "other_category": oc, "other_type": "pedestrian",
                    "episodes": [{"both_stop_and_move": True, "loose": loose,
                                  "vehicle_sequence": vehicle_sequence, "both_sequences": both_sequences}]}
        pairs = [pair(synthetic.SID, "0", "unknown", True, True, False),
                 pair(synthetic.SID, "0", "2", True, False, False),
                 pair(synthetic.OTHER_SID, "1", "2", True, True, True)]
        result = v2.candidate_summary(pairs, ["pedestrian"])["pedestrian"]
        self.assertEqual((result["loose"]["pairs"], result["loose"]["sources"]), (3, 2))
        self.assertEqual((result["vehicle_sequence"]["pairs"], result["vehicle_sequence"]["sources"]), (2, 2))
        self.assertEqual((result["both_sequences"]["pairs"], result["both_sequences"]["sources"]), (1, 1))
        self.assertEqual(result["loose"]["vehicle_category"]["0"], {"pairs": 2, "sources": 1})
        self.assertEqual(result["loose"]["joint_category"]["0|unknown"], {"pairs": 1, "sources": 1})

    def test_source_aggregate_reports_observed_residuals_and_semantic_failure(self):
        first, data1 = synthetic_bytes(synthetic.SID, synthetic.rows())
        second, data2 = synthetic_bytes(synthetic.OTHER_SID, synthetic.rows(synthetic.SID))
        base = synthetic.protocol()
        base.update(expected_source_count=2, expected_heldout_count=1)
        manifest = {"sample_count": 2, "scenarios": [first, second]}
        catalog = {"candidate_sources": [{"source_id": synthetic.HELD_SID}], "behavior_inspected": False}
        guard = SyntheticGuard([(first, data1), (second, data2)])
        report, pairs = v2.analyze(manifest, catalog, base, config(), guard, "synthetic-anchor")
        self.assertEqual((report["completed_sources"], report["failed_sources"], report["complete"]), (1, 1, False))
        self.assertEqual(len(pairs), 1)
        self.assertEqual(report["quality_overall"][0]["intervals"], 10)
        self.assertEqual(report["quality_overall"][0]["observed_endpoint_pairs"]["true_to_false"]["intervals"], 2)
        self.assertEqual(report["sources"][0]["track_file_sha256"], first["files"]["tracks"]["sha256"])
        totals = report["sources"][0]["block_motion_overall"][0]
        self.assertEqual((totals["tracks"], totals["intervals"]), (2, 10))
        self.assertEqual((totals["position_path_length_m_sum"], totals["velocity_speed_integral_m_sum"]), (10.0, 1.0))

    def test_two_source_production_worker_and_controller(self):
        with synthetic_dir() as temp, registration_dir() as run_dir:
            root = temp / "cache"
            first = synthetic.write_source(root, synthetic.SID, synthetic.rows(synthetic.SID))
            second = synthetic.write_source(root, synthetic.OTHER_SID, synthetic.rows(synthetic.OTHER_SID))
            manifest = secure._canonical_json({"sample_count": 2, "scenarios": [first, second]})
            catalog = secure._canonical_json({"candidate_sources": [{"source_id": synthetic.HELD_SID}], "behavior_inspected": False})
            base = synthetic.protocol()
            base.update(expected_source_count=2, expected_heldout_count=1)
            base_bytes = secure._canonical_json(base)
            protocol = config()
            protocol.update(expected_source_count=2, expected_heldout_count=1, base_protocol_sha256=secure._sha(base_bytes),
                            manifest_sha256=secure._sha(manifest), heldout_catalog_sha256=secure._sha(catalog))
            protocol_bytes = secure._canonical_json(protocol)
            provenance = secure._canonical_json({"schema_version": "b100.development_cache_provenance.v2",
                "manifest_sha256": secure._sha(manifest), "trusted_cache_host_assumption_accepted": True,
                "intervening_write_monitoring": "unknown", "verified_by": "center", "historical_evidence": ["synthetic-test-only"]})
            for name, data in (("manifest.json", manifest), ("catalog.json", catalog), ("base-protocol.json", base_bytes),
                               ("protocol.json", protocol_bytes), ("provenance.json", provenance)):
                (temp / name).write_bytes(data)
            command = [sys._base_executable, "-B", str(BASE / "tests/guard_v2_synthetic_worker.py"), "--root", str(root)]
            env = dict(os.environ)
            env["PYTHONPATH"] = os.pathsep.join(value for value in sys.path if value)
            with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol_bytes)):
                controller = secure.GuardController.start(command, BASE, env=env, expected_source_count=2)
                bind_synthetic_controller(controller, temp, run_dir)
                try:
                    controller.wait_ready(run_dir / "ledger.json", timeout=30)
                    ledger = (temp / "ledger.json").read_bytes()
                    anchor = secure._canonical_json(secure._anchor_from_ledger(ledger))
                    controller.accept_frozen_anchor(anchor, secure._sha(anchor), timeout=30)
                    result = controller.wait_and_publish(temp / "worker-report.json", temp / "worker-pairs.json",
                        temp / "report.json", temp / "pairs.json", temp / "receipt.json", run_dir, timeout=30)
                    report = secure._json_object((temp / "report.json").read_bytes())
                    self.assertTrue(report["complete"])
                    self.assertEqual((result["source_count"], report["completed_sources"], report["pair_output_count"]), (2, 2, 2))
                    self.assertTrue((temp / "receipt.json").exists())
                finally:
                    controller.close()

    def _exercise_real_metadata_handle_handoff(self, invalid_second):
        with synthetic_dir() as temp, registration_dir() as run_dir:
            root = temp / "cache"
            entries = [synthetic.write_source(root, synthetic.SID, synthetic.rows(synthetic.SID)),
                       synthetic.write_source(root, synthetic.OTHER_SID,
                           synthetic.rows(synthetic.SID if invalid_second else synthetic.OTHER_SID))]
            manifest = secure._canonical_json({"sample_count": 2, "scenarios": entries})
            catalog = secure._canonical_json({"candidate_sources": [{"source_id": synthetic.HELD_SID}], "behavior_inspected": False})
            base = synthetic.protocol()
            base.update(expected_source_count=2, expected_heldout_count=1)
            base_bytes = secure._canonical_json(base)
            protocol = config()
            protocol.update(expected_source_count=2, expected_heldout_count=1, base_protocol_sha256=secure._sha(base_bytes),
                            manifest_sha256=secure._sha(manifest), heldout_catalog_sha256=secure._sha(catalog))
            protocol_bytes = secure._canonical_json(protocol)
            provenance = secure._canonical_json({"schema_version": "b100.development_cache_provenance.v2",
                "manifest_sha256": secure._sha(manifest), "trusted_cache_host_assumption_accepted": True,
                "intervening_write_monitoring": "unknown", "verified_by": "center", "historical_evidence": ["synthetic-test-only"]})
            for name, data in (("manifest.json", manifest), ("catalog.json", catalog), ("base-protocol.json", base_bytes),
                               ("protocol.json", protocol_bytes)):
                (temp / name).write_bytes(data)
            (run_dir / "provenance.json").write_bytes(provenance)
            runs = (BASE / "runs").resolve(strict=True)
            output_dir = Path(tempfile.mkdtemp(prefix="v2_guard_", dir=runs)).resolve(strict=True)
            if output_dir.parent != runs:
                raise ValueError("synthetic output directory outside B100")
            worker_report, worker_pairs = output_dir / "report.json", output_dir / "pairs.json"
            command = [sys._base_executable, "-B", str(BASE / "tests/guard_v2_synthetic_worker.py"),
                       "--root", str(root), "--real-metadata-run-dir", str(run_dir),
                       "--worker-report", str(worker_report), "--worker-pairs", str(worker_pairs)]
            env = dict(os.environ)
            env["PYTHONPATH"] = os.pathsep.join(value for value in sys.path if value)
            try:
                with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol_bytes)):
                    controller = secure.GuardController.start(command, BASE, env=env, expected_source_count=2)
                    try:
                        ready = controller.wait_ready(run_dir / "ledger.json", timeout=30)
                        ledger_identity = secure._metadata_handle(run_dir / "ledger.json")
                        self.assertEqual((ready["ledger_volume"], ready["ledger_file_id_128"]),
                                         (ledger_identity["volume"], ledger_identity["file_id_128"]))
                        ledger = (run_dir / "ledger.json").read_bytes()
                        anchor = secure._canonical_json(secure._anchor_from_ledger(ledger))
                        (run_dir / "anchor.json").write_bytes(anchor)
                        identity = secure.inspect_registration_metadata(run_dir, "anchor")
                        checked_anchor = secure._read_registered_metadata(run_dir, "anchor", identity["volume"],
                                                                          identity["file_id_128"], secure._sha(anchor))
                        controller.accept_frozen_anchor(checked_anchor, secure._sha(anchor), timeout=30)
                        result = controller.wait_and_publish(worker_report, worker_pairs,
                            temp / "report.json", temp / "pairs.json", temp / "receipt.json", run_dir, timeout=30)
                        self.assertEqual(result["source_count"], 2)
                        self.assertIs(result["analysis_complete"], not invalid_second)
                        report = secure._json_object((temp / "report.json").read_bytes())
                        self.assertIs(report["complete"], not invalid_second)
                        self.assertEqual(report["failed_sources"], int(invalid_second))
                    finally:
                        controller.close()
            finally:
                worker_report.unlink(missing_ok=True)
                worker_pairs.unlink(missing_ok=True)
                output_dir.rmdir()

    def test_two_source_real_metadata_handle_handoff(self):
        self._exercise_real_metadata_handle_handoff(False)

    def test_completed_reads_with_failed_analysis_are_distinguished(self):
        self._exercise_real_metadata_handle_handoff(True)

    def _exercise_cli_handoff(self, invalid_second):
        with synthetic_dir() as temp, registration_dir() as run_dir:
            root = temp / "cache"
            entries = [synthetic.write_source(root, synthetic.SID, synthetic.rows(synthetic.SID)),
                       synthetic.write_source(root, synthetic.OTHER_SID,
                           synthetic.rows(synthetic.SID if invalid_second else synthetic.OTHER_SID))]
            manifest = secure._canonical_json({"sample_count": 2, "scenarios": entries})
            catalog = secure._canonical_json({"candidate_sources": [{"source_id": synthetic.HELD_SID}], "behavior_inspected": False})
            base = synthetic.protocol()
            base.update(expected_source_count=2, expected_heldout_count=1)
            base_bytes = secure._canonical_json(base)
            protocol = config()
            protocol.update(expected_source_count=2, expected_heldout_count=1, base_protocol_sha256=secure._sha(base_bytes),
                            manifest_sha256=secure._sha(manifest), heldout_catalog_sha256=secure._sha(catalog))
            protocol_bytes = secure._canonical_json(protocol)
            provenance = secure._canonical_json({"schema_version": "b100.development_cache_provenance.v2",
                "manifest_sha256": secure._sha(manifest), "trusted_cache_host_assumption_accepted": True,
                "intervening_write_monitoring": "unknown", "verified_by": "center", "historical_evidence": ["synthetic-test-only"]})
            for name, data in (("manifest.json", manifest), ("catalog.json", catalog), ("base-protocol.json", base_bytes),
                               ("protocol.json", protocol_bytes), ("provenance.json", provenance)):
                (temp / name).write_bytes(data)
            (run_dir / "provenance.json").write_bytes(provenance)
            options = {"manifest": temp / "manifest.json", "catalog": temp / "catalog.json", "base-protocol": temp / "base-protocol.json",
                       "protocol": temp / "protocol.json", "cache": root, "cache-provenance": run_dir / "provenance.json",
                       "cache-provenance-sha256": secure._sha(provenance), "identity-ledger-out": run_dir / "ledger.json",
                       "cache-provenance-volume": "synthetic", "cache-provenance-file-id": "0" * 32,
                       "anchor-file": run_dir / "anchor.json", "report": temp / "report.json", "pairs": temp / "pairs.json",
                       "receipt": temp / "receipt.json"}
            argv = ["development_behavior_v2.py", "--control-stdin"]
            for key, value in options.items():
                argv.extend(("--" + key, str(value)))
            actual_start = secure.GuardController.start
            def start_worker(command, cwd, env=None):
                report_path = command[command.index("--worker-report") + 1]
                pairs_path = command[command.index("--worker-pairs") + 1]
                worker = [sys._base_executable, "-B", str(BASE / "tests/guard_v2_synthetic_worker.py"),
                          "--root", str(root), "--worker-report", report_path, "--worker-pairs", pairs_path]
                controller = actual_start(worker, cwd, env=env, expected_source_count=2)
                bind_synthetic_controller(controller, temp, run_dir)
                return controller
            def center_confirmation(controller):
                anchor = secure._canonical_json(secure._anchor_from_ledger((temp / "ledger.json").read_bytes()))
                (run_dir / "anchor.json").write_bytes(anchor)
                return {"nonce": controller._identity["nonce"], "trusted_anchor_sha256": secure._sha(anchor),
                        "anchor_volume": "synthetic", "anchor_file_id_128": "0" * 32}
            def read_anchor(directory, role, volume, file_id, digest):
                if directory != run_dir or role != "anchor" or volume != "synthetic" or file_id != "0" * 32:
                    raise ValueError("synthetic anchor identity mismatch")
                data = (run_dir / "anchor.json").read_bytes()
                if secure._sha(data) != digest:
                    raise ValueError("synthetic anchor hash mismatch")
                return data
            output = io.StringIO()
            with mock.patch.object(sys, "argv", argv), mock.patch.object(sys, "stdout", output), \
                 mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol_bytes)), \
                 mock.patch.object(secure.GuardController, "start", side_effect=start_worker), \
                 mock.patch.object(v2, "_operator_message", side_effect=center_confirmation), \
                 mock.patch.object(v2, "_validate_cli_inputs", return_value=run_dir), \
                 mock.patch.object(secure, "_read_registered_metadata", side_effect=read_anchor):
                self.assertEqual(v2.main(), int(invalid_second))
            report = secure._json_object((temp / "report.json").read_bytes())
            receipt = secure._json_object((temp / "receipt.json").read_bytes())
            events = [json.loads(line) for line in output.getvalue().splitlines()]
            ready, event = events[0], events[-1]
            self.assertEqual((ready["event"], ready["ledger_volume"], ready["ledger_file_id_128"]),
                             ("ready_for_center", "synthetic", "0" * 32))
            self.assertEqual(report["completed_sources"], 1 if invalid_second else 2)
            self.assertEqual(receipt["source_count"], 2)
            self.assertEqual(event["guard_state"], "complete")
            self.assertIs(event["analysis_complete"], not invalid_second)
            self.assertIs(receipt["analysis_complete"], not invalid_second)
            receipt_bytes = secure._metadata_handle(temp / "receipt.json", event["receipt_volume"],
                event["receipt_file_id_128"], event["receipt_sha256"], read_content=True)
            description = receipt["source_receipts"]
            source_bytes = secure._read_registered_metadata(run_dir, "source_receipts", description["volume"],
                                                             description["file_id_128"], description["sha256"])
            anchor = (run_dir / "anchor.json").read_bytes()
            verified = secure.verify_source_receipt_bundle(receipt_bytes, source_bytes, anchor,
                event["receipt_sha256"], secure._sha(anchor), run_dir.name,
                {"volume": event["receipt_volume"], "file_id_128": event["receipt_file_id_128"]})
            self.assertEqual(verified["source_count"], 2)
            self.assertIs(verified["analysis_complete"], not invalid_second)

    def test_cli_handoff_with_synthetic_center_anchor(self):
        self._exercise_cli_handoff(False)

    def test_cli_terminal_event_distinguishes_failed_analysis(self):
        self._exercise_cli_handoff(True)


if __name__ == "__main__":
    unittest.main()
