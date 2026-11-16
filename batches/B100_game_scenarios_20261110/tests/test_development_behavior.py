from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import tempfile
import unittest

try:
    import numpy as np
    import pyarrow as pa
    import pyarrow.parquet as pq
    import development_behavior as analysis
except ModuleNotFoundError:
    analysis = None


BASE = Path(__file__).resolve().parents[1]
SID = "00000000-0000-4000-8000-000000000001"
OTHER_SID = "00000000-0000-4000-8000-000000000002"
HELD_SID = "20000000-0000-4000-8000-000000000001"


def protocol():
    return json.loads((BASE / "configs/development_behavior_protocol_v1.json").read_bytes())


def rows(sid=SID):
    result = []
    for frame in range(6):
        for track, kind, x, y, vx, vy in (
            ("AV", "vehicle", frame - 2.0, 0.0, 1.0, 0.0),
            ("ped-1", "pedestrian", 0.0, frame - 3.0, 0.0, 1.0),
        ):
            result.append({"scenario_id": sid, "city": "test_city", "focal_track_id": "AV", "track_id": track,
                           "object_type": kind, "object_category": 3 if track == "AV" else 1,
                           "observed": frame < 3, "timestep": frame, "position_x": x, "position_y": y,
                           "velocity_x": vx, "velocity_y": vy, "heading": 0.0})
    return result


def write_source(cache, sid, data):
    relative = f"val/{sid}/scenario_{sid}.parquet"
    path = cache / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(pa.Table.from_pylist(data), path)
    content = path.read_bytes()
    return {"scenario_id": sid, "files": {"tracks": {"relative_path": relative, "bytes": len(content),
                                                           "sha256": sha256(content).hexdigest()}}}


@unittest.skipIf(analysis is None, "development behavior tests need PyArrow and NumPy")
class DevelopmentBehaviorTests(unittest.TestCase):
    def test_pinned_protocol_and_source_id_disjointness(self):
        cfg = protocol()
        self.assertEqual(sha256((BASE / "configs/development_behavior_protocol_v1.json").read_bytes()).hexdigest(),
                         analysis.PROTOCOL_SHA256)
        cfg.update(expected_source_count=1, expected_heldout_count=1)
        manifest = {"sample_count": 1, "scenarios": [{"scenario_id": SID}]}
        catalog = {"candidate_sources": [{"source_id": HELD_SID}], "behavior_inspected": False}
        self.assertEqual(len(analysis.check_source_sets(manifest, catalog, cfg)), 1)
        catalog["candidate_sources"][0]["source_id"] = SID
        with self.assertRaises(ValueError):
            analysis.check_source_sets(manifest, catalog, cfg)

    def test_hash_verified_parquet_and_source_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            record = write_source(cache, SID, rows())
            report, pairs = analysis.analyze_source(record, protocol(), cache)
            self.assertEqual(report["scenario_id"], SID)
            self.assertEqual(report["observed_all_rows"], {"false": 6, "true": 6})
            self.assertEqual(report["pair_flow"]["pedestrian"]["near_episode_pairs"], 1)
            self.assertEqual(len(pairs), 1)
            episode = pairs[0]["episodes"][0]
            self.assertEqual(episode["duration_s"], 0.5)
            self.assertEqual(episode["path_crossing"]["other_minus_vehicle_time_s"], 0.1)
            changed = deepcopy(record)
            changed["files"]["tracks"]["sha256"] = "0" * 64
            with self.assertRaises(ValueError):
                analysis.analyze_source(changed, protocol(), cache)
            changed = write_source(cache, SID, rows(OTHER_SID))
            with self.assertRaisesRegex(ValueError, "scenario_id differs"):
                analysis.analyze_source(changed, protocol(), cache)

    def test_quality_counts_all_observed_and_usable_rows_separately(self):
        values = rows()
        values.append(deepcopy(values[1]))  # duplicate pedestrian frame excludes that track
        values[0]["velocity_x"] = None  # remaining vehicle has five valid samples
        values[2]["heading"] = None
        summary, tracks = analysis.extract_tracks(pa.Table.from_pylist(values), SID, protocol())
        self.assertEqual(summary["observed_all_rows"], {"false": 6, "true": 7})
        self.assertEqual(summary["excluded_track_count_by_reason"]["duplicate_timestep"], 1)
        self.assertEqual(summary["quality"]["invalid_kinematic_rows"], 1)
        self.assertEqual(summary["quality"]["missing_or_nonfinite_heading_rows"], 1)
        self.assertEqual(len(tracks), 1)
        self.assertEqual(summary["tracks"][0]["observed_samples"], {"false": 3, "true": 2})

    def test_vehicle_cyclist_has_separate_role_flow(self):
        values = rows()
        for row in values:
            if row["object_type"] == "pedestrian":
                row["object_type"] = "cyclist"
                row["track_id"] = "rider-1"
        summary, tracks = analysis.extract_tracks(pa.Table.from_pylist(values), SID, protocol())
        flow, pairs = analysis.analyze_pairs(SID, tracks, protocol())
        self.assertEqual(flow["pedestrian"]["near_episode_pairs"], 0)
        self.assertEqual(flow["cyclist"]["near_episode_pairs"], 1)
        self.assertEqual(pairs[0]["other_type"], "cyclist")
        self.assertEqual(summary["usable_track_count_by_type"]["cyclist"], 1)

    def test_gaps_split_episodes_and_bouts_duration_is_first_to_last(self):
        cfg = protocol()
        frames = np.array([0, 1, 2, 3, 5, 6, 7, 8])
        self.assertEqual(analysis.contiguous_ranges(frames, np.ones(len(frames), dtype=bool)), [(0, 4), (4, 8)])
        position = np.column_stack((np.arange(8) * 0.1, np.zeros(8)))
        speed = np.full(8, 0.2)
        bouts = analysis.motion_bouts(frames, position, speed, "pedestrian", cfg)
        self.assertEqual([(x["start_frame"], x["end_frame"], x["duration_s"]) for x in bouts],
                         [(0, 3, 0.3), (5, 8, 0.3)])
        self.assertEqual(analysis.motion_bouts(frames[:3], position[:3], speed[:3], "pedestrian", cfg), [])

    def test_radial_speed_and_constant_velocity_edge_cases(self):
        cfg = protocol()
        frames = np.arange(4)
        vp, vv = np.zeros((4, 2)), np.zeros((4, 2))
        op = np.tile([10.0, 0.0], (4, 1))
        approaching = analysis.episode_metrics(frames, vp, vv, op, np.tile([-2.0, 0.0], (4, 1)), "pedestrian", cfg)
        self.assertEqual((approaching["radial_closing_speed_mps"], approaching["constant_velocity_closest_time_s"],
                          approaching["constant_velocity_closest_center_distance_m"]), (2.0, 5.0, 0.0))
        separating = analysis.episode_metrics(frames, vp, vv, op, np.tile([1.0, 0.0], (4, 1)), "pedestrian", cfg)
        self.assertEqual((separating["radial_closing_speed_mps"], separating["constant_velocity_closest_time_s"]), (-1.0, 0.0))
        stationary = analysis.episode_metrics(frames, vp, vv, op, vv, "pedestrian", cfg)
        self.assertEqual((stationary["constant_velocity_closest_time_s"], stationary["constant_velocity_closest_center_distance_m"]), (0.0, 10.0))
        overlap = analysis.episode_metrics(frames, vp, vv, vp, vv, "pedestrian", cfg)
        self.assertIsNone(overlap["radial_closing_speed_mps"])

    def test_crossing_endpoints_sign_and_parallel_paths(self):
        frames = np.arange(4)
        vehicle = np.array([[-1., 0.], [0., 0.], [1., 0.], [2., 0.]])
        other = np.array([[0., -2.], [0., -1.], [0., 0.], [0., 1.]])
        result = analysis.crossing(frames, vehicle, other, protocol())
        self.assertEqual(result, {"vehicle_frame": 1.0, "other_frame": 2.0, "other_minus_vehicle_time_s": 0.1})
        self.assertEqual(analysis.crossing(frames, vehicle, other, protocol()), result)
        self.assertIsNone(analysis.crossing(frames, vehicle, vehicle + [0, 1], protocol()))

    def test_multi_round_requires_two_vehicle_stops_and_three_other_moves(self):
        cfg = protocol()
        frames = np.arange(20)
        vehicle_speed = np.array([0.0] * 4 + [0.8] * 4 + [0.0] * 4 + [0.8] * 8)
        other_speed = np.array([0.5] * 4 + [0.0] * 4 + [0.5] * 4 + [0.0] * 4 + [0.5] * 4)
        vehicle_velocity = np.column_stack((vehicle_speed, np.zeros(20)))
        other_velocity = np.column_stack((np.zeros(20), other_speed))
        vehicle_position = np.column_stack((np.cumsum(vehicle_speed) * 0.1, np.zeros(20)))
        other_position = np.column_stack((np.full(20, 1.0), np.cumsum(other_speed) * 0.1))
        episode = analysis.episode_metrics(frames, vehicle_position, vehicle_velocity,
                                           other_position, other_velocity, "pedestrian", cfg)
        self.assertTrue(episode["both_stop_and_move"])
        self.assertTrue(episode["multi_round_motion_candidate"])
        other_velocity[-1, 1] = 0.15
        shorter = analysis.episode_metrics(frames, vehicle_position, vehicle_velocity,
                                           other_position, other_velocity, "pedestrian", cfg)
        self.assertTrue(shorter["both_stop_and_move"])
        self.assertFalse(shorter["multi_round_motion_candidate"])

    def test_quantiles_and_signed_speed_change_do_not_cross_gaps(self):
        self.assertEqual(analysis.quantiles(np.array([0., 1., 2., 3.])), {"median": 1.5, "p90": 2.7, "max": 3.0})
        values = [x for x in rows() if x["track_id"] == "AV" and x["timestep"] != 2]
        for row in values:
            row["velocity_x"] = float(row["timestep"])
        summary, _ = analysis.extract_tracks(pa.Table.from_pylist(values), SID, protocol())
        self.assertEqual(summary["tracks"][0]["speed_change_mps2"], {"median": 10.0, "p90": 10.0, "max": 10.0})
        self.assertTrue(summary["tracks"][0]["has_gaps"])

    def test_failed_sources_and_pair_flow_are_reported_with_source_denominator(self):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            first = write_source(cache, SID, rows())
            missing = {"scenario_id": OTHER_SID, "files": {"tracks": {"relative_path":
                f"val/{OTHER_SID}/scenario_{OTHER_SID}.parquet", "bytes": 5, "sha256": "0" * 64}}}
            cfg = protocol()
            cfg.update(expected_source_count=2, expected_heldout_count=1)
            manifest = {"sample_count": 2, "scenarios": [first, missing]}
            catalog = {"candidate_sources": [{"source_id": HELD_SID}], "behavior_inspected": False}
            report, pairs = analysis.analyze(manifest, catalog, cfg, cache)
            self.assertEqual((report["completed_sources"], report["failed_sources"], report["complete"]), (1, 1, False))
            self.assertEqual(report["pair_flow"]["pedestrian"]["near_episode_pairs"], {"pairs": 1, "sources": 1})
            self.assertEqual(len(pairs), 1)

    def test_reused_track_ids_in_distinct_sources_are_distinct_units(self):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            first = write_source(cache, SID, rows(SID))
            second = write_source(cache, OTHER_SID, rows(OTHER_SID))
            cfg = protocol()
            cfg.update(expected_source_count=2, expected_heldout_count=1)
            manifest = {"sample_count": 2, "scenarios": [first, second]}
            catalog = {"candidate_sources": [{"source_id": HELD_SID}], "behavior_inspected": False}
            report, pairs = analysis.analyze(manifest, catalog, cfg, cache)
            self.assertTrue(report["complete"])
            self.assertEqual(report["pair_flow"]["pedestrian"]["near_episode_pairs"], {"pairs": 2, "sources": 2})
            self.assertEqual({x["scenario_id"] for x in pairs}, {SID, OTHER_SID})


if __name__ == "__main__":
    unittest.main()
