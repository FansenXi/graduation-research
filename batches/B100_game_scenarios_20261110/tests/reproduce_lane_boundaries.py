"""Reproduce a shared lane ID with equal centerline but conflicting boundary."""
import argparse
from hashlib import sha256
import json
from pathlib import Path

import test_heldout_freeze as fixture


def reproduce():
    data = {"d1": fixture.item("austin", 0, "shared", "cross1"),
            "c1": fixture.item("austin", 0, "shared", "cross2")}
    data["c1"]["geometry"]["objects"]["lane_segments"]["shared"]["right_lane_boundary"][0]["y"] -= 0.5
    result = fixture.freeze.group_metadata(fixture.PROTOCOL, [{"source_id": "c1"}], ["d1"], data)
    return {"schema_version": "b100.synthetic_shared_lane_boundary_counterexample.v1", "input_kind": "synthetic_only",
            "producer_sha256": sha256(Path(fixture.freeze.__file__).read_bytes()).hexdigest(),
            "shared_lane_id": "shared", "centerline_matches": True, "boundary_offset_m": 0.5,
            "allowed_tolerance_m": fixture.PROTOCOL["shared_object_geometry_tolerance_m"],
            "reported_geographic_status": result["candidate_sources"][0]["geographic_status"],
            "reported_conflicts": result["shared_geometry_conflicts"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    result = reproduce()
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, indent=2)
        stream.write("\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
