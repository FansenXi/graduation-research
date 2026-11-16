import copy
from hashlib import sha256
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import test_b100 as fixture


sys.path.insert(0, str(fixture.BASE))
freeze = fixture.module("heldout_freeze")
PROTOCOL = json.loads((fixture.BASE / "configs/heldout_source_protocol_v1.json").read_text(encoding="utf-8"))


def map_data(x=0.0, y=0.0, lane_id="lane", crossing_id="cross"):
    def point(a, b): return {"x": a, "y": b, "z": 0.0}
    lane = {"centerline": [point(x, y), point(x + 10, y)],
            "left_lane_boundary": [point(x, y + 1), point(x + 10, y + 1)],
            "right_lane_boundary": [point(x, y - 1), point(x + 10, y - 1)]}
    crossing = {"edge1": [point(x + 3, y - 1), point(x + 3, y + 1)],
                "edge2": [point(x + 4, y - 1), point(x + 4, y + 1)]}
    return {"lane_segments": {lane_id: lane}, "pedestrian_crossings": {crossing_id: crossing},
            "drivable_areas": {"area": {"area_boundary": [point(x, y), point(x + 10, y + 2)]}}}


def item(city, x, lane, cross):
    return {"city": city, "geometry": freeze.static_geometry(map_data(x, 0.0, lane, cross)), "files": {}}


class HeldoutFreezeTests(unittest.TestCase):
    def test_static_map_uses_only_road_geometry_and_checks_validity(self):
        data = map_data()
        data["unrelated_behavior_like_field"] = {"not_read": object()}
        geometry = freeze.static_geometry(data)
        self.assertEqual(geometry["bbox"], [0.0, -1.0, 10.0, 2.0])
        self.assertEqual(set(geometry["objects"]), {"lane_segments", "pedestrian_crossings"})
        for change in (lambda m: m.pop("drivable_areas"),
                       lambda m: m["lane_segments"]["lane"].update(centerline=[]),
                       lambda m: m["lane_segments"]["lane"]["centerline"][0].update(x=float("nan")),
                       lambda m: m["lane_segments"]["lane"]["centerline"][0].update(x=10 ** 400)):
            with self.subTest(change=change):
                bad = map_data()
                change(bad)
                with self.assertRaises(ValueError):
                    freeze.static_geometry(bad)

    def test_city_projection_reads_only_city_and_requires_one_value(self):
        observed = []
        values = ["austin", "austin"]
        fake = types.ModuleType("pyarrow.parquet")
        fake.read_table = lambda path, columns: (observed.append(columns) or types.SimpleNamespace(
            column=lambda name: types.SimpleNamespace(to_pylist=lambda: values)))
        package = types.ModuleType("pyarrow")
        package.parquet = fake
        with patch.dict(sys.modules, {"pyarrow": package, "pyarrow.parquet": fake}):
            self.assertEqual(freeze.city_column(Path("synthetic.parquet")), "austin")
            self.assertEqual(observed, [["city"]])
            values.append(None)
            with self.assertRaises(ValueError):
                freeze.city_column(Path("synthetic.parquet"))

    def test_grouping_transitive_distances_and_city_boundaries(self):
        dev = ["d1", "d2"]
        candidates = [{"source_id": "c1"}, {"source_id": "c2"}, {"source_id": "c3"}]
        metadata = {"d1": item("austin", 0, "a", "aa"), "d2": item("miami", 0, "b", "bb"),
                    "c1": item("austin", 70, "c", "cc"), "c2": item("austin", 140, "d", "dd"),
                    "c3": item("seattle", 0, "e", "ee")}
        result = freeze.group_metadata(PROTOCOL, candidates, dev, metadata)
        rows = {row["source_id"]: row for row in result["candidate_sources"]}
        self.assertEqual(rows["c1"]["geographic_status"], "development_neighbor")
        self.assertEqual(rows["c2"]["geographic_status"], "development_neighbor")
        self.assertEqual(rows["c1"]["groups_by_radius_m"]["100"], rows["c2"]["groups_by_radius_m"]["100"])
        self.assertNotEqual(rows["c1"]["groups_by_radius_m"]["25"], rows["c2"]["groups_by_radius_m"]["25"])
        self.assertEqual(rows["c3"]["geographic_status"], "unknown")
        self.assertIn("no_same_city_development_reference", rows["c3"]["unknown_reasons"])
        self.assertIsNone(rows["c3"]["nearest_same_city_development"])

    def test_conflicting_shared_object_and_incomplete_reference_are_unknown(self):
        candidates = [{"source_id": "c1"}]
        data = {"d1": item("austin", 0, "same", "cross1"),
                "c1": item("austin", 500, "same", "cross2")}
        result = freeze.group_metadata(PROTOCOL, candidates, ["d1"], data)
        self.assertEqual(result["candidate_sources"][0]["geographic_status"], "unknown")
        self.assertIn("shared_map_object_geometry_conflict", result["candidate_sources"][0]["unknown_reasons"])
        data["d1"] = {"city": None, "geometry": None, "files": {}}
        result = freeze.group_metadata(PROTOCOL, candidates, ["d1"], data)
        self.assertIn("development_city_unknown", result["candidate_sources"][0]["unknown_reasons"])
        data["d1"] = {"city": "austin", "geometry": None, "files": {}}
        result = freeze.group_metadata(PROTOCOL, candidates, ["d1"], data)
        self.assertIn("same_city_development_reference_incomplete", result["candidate_sources"][0]["unknown_reasons"])

    def test_matching_shared_objects_connect_beyond_distance_threshold(self):
        data = {"d1": item("austin", 0, "same", "cross1"),
                "c1": item("austin", 0, "same", "cross2")}
        data["c1"]["geometry"]["bbox"] = [500.0, 0.0, 510.0, 2.0]
        result = freeze.group_metadata(PROTOCOL, [{"source_id": "c1"}], ["d1"], data)
        self.assertEqual(result["candidate_sources"][0]["geographic_status"], "development_neighbor")
        self.assertEqual(result["candidate_sources"][0]["nearest_same_city_development"]["distance_m"], 490.0)

    def test_shared_lane_checks_both_boundaries_and_reversed_orientation(self):
        import reproduce_lane_boundaries
        result = reproduce_lane_boundaries.reproduce()
        self.assertEqual(result["reported_geographic_status"], "unknown")
        self.assertEqual(result["reported_conflicts"][0]["objects"][0]["id"], "shared")
        lane = freeze.static_geometry(map_data())["objects"]["lane_segments"]["lane"]
        reversed_lane = {"centerline": list(reversed(lane["centerline"])),
                         "left_lane_boundary": list(reversed(lane["right_lane_boundary"])),
                         "right_lane_boundary": list(reversed(lane["left_lane_boundary"]))}
        self.assertTrue(freeze.shared_geometry_equal(lane, reversed_lane, "lane_segments", 0.05))
        reversed_lane["left_lane_boundary"][0] = {"x": 999.0, "y": 999.0}
        self.assertFalse(freeze.shared_geometry_equal(lane, reversed_lane, "lane_segments", 0.05))

    def test_hash_mismatch_and_unreadable_map_are_not_valid_geometry(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            map_path, track_path = root / "map.json", root / "scenario.parquet"
            map_path.write_text(json.dumps(map_data()), encoding="utf-8")
            track_path.write_bytes(b"synthetic")
            with patch.object(freeze, "city_column", return_value="austin"):
                result = freeze.inspect_files("source", map_path, track_path, "0" * 64, sha256(b"synthetic").hexdigest())
            self.assertIsNone(result["geometry"])
            self.assertEqual(result["city"], "austin")
            self.assertEqual(result["files"]["map"]["status"], "unverified")
            map_path.write_text("invalid", encoding="utf-8")
            with patch.object(freeze, "city_column", return_value="austin"):
                result = freeze.inspect_files("source", map_path, track_path)
            self.assertIsNone(result["geometry"])

    def test_metadata_coverage_and_duplicate_sources_are_rejected(self):
        data = {"d1": item("austin", 0, "a", "aa"), "c1": item("austin", 10, "b", "bb")}
        with self.assertRaises(ValueError):
            freeze.group_metadata(PROTOCOL, [{"source_id": "c1"}, {"source_id": "c1"}], ["d1"], data)
        with self.assertRaises(ValueError):
            freeze.group_metadata(PROTOCOL, [{"source_id": "c1"}], ["d1"], {"c1": data["c1"]})
        with self.assertRaises(ValueError):
            freeze.group_metadata(PROTOCOL, [{"source_id": "c1"}], ["c1"], {"c1": data["c1"]})


if __name__ == "__main__":
    unittest.main()
