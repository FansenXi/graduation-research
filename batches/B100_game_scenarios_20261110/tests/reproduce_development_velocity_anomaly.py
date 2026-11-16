"""Preserve one public B083 speed-position mismatch as a bounded excerpt."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import sys

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import development_behavior as analysis


SOURCE = "80a020f8-148c-413a-bd16-72e9e3865198"
TRACK = "77804"
START, END = 39, 74
EXCERPT_FRAMES = {38, 39, 40, 50, 60, 70, 74, 75}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("manifest", "protocol", "cache", "out"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    batch = Path(analysis.__file__).resolve().parent
    if not args.out.resolve().is_relative_to(batch) or args.out.exists():
        raise ValueError("output must be a new path inside B100")
    protocol = analysis.read_pinned_json(args.protocol, analysis.PROTOCOL_SHA256)
    manifest = analysis.read_pinned_json(args.manifest, protocol["manifest_sha256"])
    records = [r for r in manifest["scenarios"] if r["scenario_id"] == SOURCE]
    if len(records) != 1:
        raise ValueError("development source not uniquely present")
    data = analysis.source_bytes(records[0], args.cache)
    columns = ["scenario_id", "track_id", "object_type", "object_category", "observed", "timestep",
               "position_x", "position_y", "velocity_x", "velocity_y"]
    rows = pq.read_table(pa.BufferReader(data), columns=columns).to_pylist()
    track = sorted((r for r in rows if r["track_id"] == TRACK), key=lambda r: r["timestep"])
    segment = [r for r in track if START <= r["timestep"] <= END]
    if ([r["timestep"] for r in segment] != list(range(START, END + 1))
            or any(r["scenario_id"] != SOURCE or r["object_type"] != "vehicle" for r in segment)):
        raise ValueError("unexpected source identity, type or segment continuity")
    positions = np.array([[r["position_x"], r["position_y"]] for r in segment])
    velocities = np.array([[r["velocity_x"], r["velocity_y"]] for r in segment])
    step = protocol["dt_s"]
    position_steps = np.diff(positions, axis=0)
    velocity_steps = (velocities[:-1] + velocities[1:]) * step / 2
    observed = Counter("true" if r["observed"] is True else "false" if r["observed"] is False else "unknown"
                       for r in segment)
    result = {"schema_version": "b100.development_velocity_anomaly.v1", "scope": "public_development_only",
              "source_id": SOURCE, "track_id": TRACK, "source_sha256": sha256(data).hexdigest(),
              "manifest_sha256": protocol["manifest_sha256"], "protocol_sha256": analysis.PROTOCOL_SHA256,
              "excerpt_producer_sha256": sha256(Path(__file__).read_bytes()).hexdigest(),
              "frame_start": START, "frame_end": END, "dt_s": step, "observed_counts": dict(sorted(observed.items())),
              "position_net_displacement_m": analysis.rounded(np.linalg.norm(positions[-1] - positions[0])),
              "position_max_displacement_from_start_m": analysis.rounded(np.max(np.linalg.norm(positions - positions[0], axis=1))),
              "position_path_length_m": analysis.rounded(np.sum(np.linalg.norm(position_steps, axis=1))),
              "trapezoid_velocity_integral_vector_m": [analysis.rounded(x) for x in np.sum(velocity_steps, axis=0)],
              "trapezoid_integral_of_speed_m": analysis.rounded(np.sum((np.linalg.norm(velocities[:-1], axis=1)
                                                                        + np.linalg.norm(velocities[1:], axis=1)) * step / 2)),
              "max_adjacent_position_velocity_residual_m": analysis.rounded(np.max(np.linalg.norm(position_steps - velocity_steps, axis=1))),
              "max_reported_speed_mps": analysis.rounded(np.max(np.linalg.norm(velocities, axis=1))),
              "excerpt_rows": [r for r in track if r["timestep"] in EXCERPT_FRAMES],
              "interpretation": "descriptive inconsistency; cause not established",
              "heldout_behavior_inspected": False}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps({k: result[k] for k in ("position_net_displacement_m", "position_max_displacement_from_start_m",
          "position_path_length_m", "trapezoid_integral_of_speed_m", "max_adjacent_position_velocity_residual_m")}))


if __name__ == "__main__":
    main()
