"""Continue full-data calibration and manifest generation after the profile finishes."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import time
import traceback

from inventory_receipts import save_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["profile", "recipe", "output", "calibration-receipt", "pipeline-status", "coordination-status", "findings"]:
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--generator-project", required=True)
    parser.add_argument("--previous-confirmation", type=Path)
    parser.add_argument("--confirmation-output", type=Path)
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    tools = Path(__file__).resolve().parent
    start = time.time()
    def status(state, stage, **extra):
        save_json(args.pipeline_status, {"status": state, "stage": stage, "elapsed_s": time.time() - start,
                  "profile": str(args.profile), "output": str(args.output), "training_started": False, **extra})
    try:
        status("RUNNING", "waiting_for_profile")
        while True:
            path = args.profile / "status.json"
            profile_status = json.loads(path.read_text()) if path.exists() else {"status": "NOT_STARTED"}
            if profile_status["status"] == "COMPLETE":
                break
            if profile_status["status"] not in ["RUNNING", "NOT_STARTED"]:
                raise ValueError("Profile failed: " + repr(profile_status))
            if time.time() - start > 21600:
                raise TimeoutError("Profile did not complete within six hours")
            time.sleep(15)
        status("RUNNING", "calibration")
        subprocess.run([sys.executable, str(tools / "calibrate_quality.py"), "--profile", str(args.profile),
                        "--recipe", str(args.recipe), "--output", str(args.calibration_receipt),
                        "--generator-project", args.generator_project], check=True)
        status("RUNNING", "manifest_build")
        subprocess.run([sys.executable, str(tools / "build_quality_manifests.py"), "--profile", str(args.profile),
                        "--recipe", str(args.recipe), "--output", str(args.output), "--workers", str(args.workers),
                        "--coordination-status", str(args.coordination_status)], check=True)
        if json.loads((args.output / "status.json").read_text())["status"] != "COMPLETE":
            raise ValueError("Manifest checks did not pass; inspect partial outputs")
        summary = json.loads((args.output / "summary.json").read_text())
        findings = {"stage": "target_quality_manifests_complete", "training_started": False,
                    "source_profile": str(args.profile), "output": str(args.output), "counts": summary["counts"],
                    "retained_fraction": summary["counts"]["retained"] / summary["counts"]["total"],
                    "counts_by_split": summary["counts_by_split"], "manifests": summary["manifests"],
                    "source_group_overlap": summary["overlapping_source_groups"],
                    "sample_accounting_matches": summary["sample_accounting_matches"],
                    "recipe_sha256": hashlib.sha256(args.recipe.read_bytes()).hexdigest(),
                    "calibration_receipt": str(args.calibration_receipt),
                    "scope": "Target trajectory quality and source continuity; original NPZs and masks are preserved."}
        save_json(args.findings, findings)
        if args.previous_confirmation and args.confirmation_output:
            data = json.loads(args.previous_confirmation.read_text())
            data["target_quality_20261030_v1"] = findings
            data["readiness"] = "target_quality_manifests_available_training_design_pending"
            data["training_started"] = False
            save_json(args.confirmation_output, data)
        status("COMPLETE", "target_quality_manifests_complete", findings=str(args.findings))
    except Exception:
        status("FAILED", "quality_pipeline", error=traceback.format_exc())
        raise


if __name__ == "__main__":
    main()
