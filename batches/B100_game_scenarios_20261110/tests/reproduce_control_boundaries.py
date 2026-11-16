"""Record control-range and road-axis counterexamples with synthetic inputs."""
import argparse
import copy
from hashlib import sha256
import importlib.util
import inspect
import json
from pathlib import Path
import tempfile

import test_memory_permission as fixture


def capture_call(function):
    try:
        return {"result": function()}
    except Exception as exc:
        return {"exception": type(exc).__name__}


def reproduce(audit, root):
    fixture.fixture.audit_mod = audit
    walker = {"speed_mps": 0.0, "heading_rad": 0.0, "direction_sl": [10 ** 400, 0.0], "jump": False}
    huge = {"throttle": 10 ** 400}
    command = {"throttle": 0.2, "manual_gear_shift": False, "gear": 0}
    wrong_gear = {"throttle": 0.2, "manual_gear_shift": False, "gear": -1}
    converted = {"speed_mps": 0.0, "heading_rad": 0.0, "direction_sl": [1.0, 0.0], "jump": False}
    forged = {"control_values": {"world_direction_xyz": [0.0, 1.0, 0.0], "road_direction_sl": [1.0, 0.0],
                                  "speed_mps": 0.0, "jump": False},
              "conversion": {"road_axes_xy": [[0.0, 1.0], [-1.0, 0.0]], "heading_reference_rad": 0.0}}
    def compare_forged_axis():
        if "road_axes_reference" in inspect.signature(audit.issued_readback_matches).parameters:
            return audit.issued_readback_matches(converted, converted, forged, [[1.0, 0.0], [0.0, 1.0]])
        return audit.issued_readback_matches(converted, converted, forged)
    direct = {"oversized_walker_direction": capture_call(lambda: audit.valid_control_map(walker)),
              "oversized_throttle": capture_call(lambda: audit.typed_controls_match(huge, huge)),
              "automatic_reverse_readback": capture_call(lambda: audit.typed_controls_match(command, wrong_gear, automatic_gear=True)),
              "forged_rotated_axis": capture_call(compare_forged_axis)}
    synthetic = fixture.fixture.synthetic_sample()
    synthetic["arms"][0]["frames"][0]["controls"]["ped"] = walker
    full_oversized = capture_call(lambda: audit.audit({"samples": [synthetic]}, fixture.fixture.CFG, root))
    if "result" in full_oversized:
        row = full_oversized["result"]["groups"][0]["episodes"][0]
        full_oversized = {"valid": row["valid"], "integrity_errors": row["integrity_errors"]}
    sample, cfg = fixture.make_memory_case(root / "gear")
    def gear_frames(rows):
        rows[1]["controls"]["ped"] = copy.deepcopy(command)
        rows[2]["execution"]["ped"]["control_readback"] = copy.deepcopy(wrong_gear)
    fixture.rewrite_physics(root / "gear", sample, cfg, gear_frames)
    def gear_execution(trace):
        trace["events"][0]["command"]["control_values"] = copy.deepcopy(command)
        trace["events"][0]["feedback"]["control_readback"] = copy.deepcopy(wrong_gear)
    fixture.rewrite_capture(root / "gear", sample, cfg, "execution", gear_execution)
    gear_group = audit.audit({"samples": [sample]}, cfg, root / "gear")["groups"][0]
    sample, cfg = fixture.make_memory_case(root / "axis", walker=True)
    fixture.rewrite_physics(root / "axis", sample, cfg,
                            lambda rows: rows[2]["execution"]["ped"].update(walker_native=copy.deepcopy(forged)))
    fixture.rewrite_capture(root / "axis", sample, cfg, "execution",
                            lambda trace: trace["events"][0]["feedback"].update(walker_native=copy.deepcopy(forged)))
    arm = sample["arms"][0]
    receipt_ref = arm["evidence"]["runtime_receipt"]
    receipt = json.loads((root / "axis" / receipt_ref["path"]).read_text(encoding="utf-8"))
    road_reference = {"map": "TownX", "origin_xyz_m": [0.0, 0.0, 0.0], "yaw_rad": 0.0,
                      "axes": [[1.0, 0.0], [0.0, 1.0]], "first_native_frame": 1000}
    receipt["road_reference"] = fixture.fixture.put(root / "axis", "arm0/carla_world.json", road_reference)
    receipt["road_reference_source"] = "carla_world_json"
    receipt["road_reference_capture_phase"] = "route_initialization"
    updated = fixture.fixture.put(root / "axis", receipt_ref["path"], receipt)
    arm["evidence"]["runtime_receipt"] = updated
    cfg["trusted_memory_receipts"][0]["runtime_receipt_sha256"] = updated["sha256"]
    cfg["trusted_road_receipts"] = [{"group_id": sample["group_id"], "arm_id": arm["arm_id"],
        "run_id": receipt["run_id"], "runtime_receipt_sha256": updated["sha256"],
        "road_reference_sha256": receipt["road_reference"]["sha256"]}]
    axis_group = audit.audit({"samples": [sample]}, cfg, root / "axis")["groups"][0]
    return {"schema_version": "b100.synthetic_control_boundary_counterexamples.v1",
            "input_kind": "synthetic_only", "audit_producer_sha256": sha256(Path(audit.__file__).read_bytes()).hexdigest(),
            "direct": direct, "full_audit_oversized_direction": full_oversized,
            "full_audit_wrong_gear_permission": gear_group["episodes"][0]["permission_status"],
            "full_audit_wrong_axis_permission": axis_group["episodes"][0]["permission_status"],
            "route_initialization_axes": [[1.0, 0.0], [0.0, 1.0]],
            "forged_conversion_road_axes": forged["conversion"]["road_axes_xy"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit-file", type=Path, default=Path(__file__).resolve().parents[1] / "audit_bundle.py")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    spec = importlib.util.spec_from_file_location("b100_control_boundary_audit", args.audit_file)
    audit = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(audit)
    with tempfile.TemporaryDirectory() as directory:
        result = reproduce(audit, Path(directory))
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
