"""Run the production guard, controller and v2 analysis on 576 fabricated sources."""
import argparse
import os
from pathlib import Path
import sys
import tempfile
from unittest import mock
from uuid import UUID

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
import development_behavior_v2 as v2
import secure_development_input as secure
import test_development_behavior as fixture
from test_secure_development_input import synthetic_dir, registration_dir


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists() or not args.out.resolve().is_relative_to(BASE):
        raise ValueError("output must be a new B100 file")
    with synthetic_dir() as temp, registration_dir() as run_dir:
        root = temp / "cache"
        entries = []
        for index in range(576):
            sid = str(UUID(f"00000000-0000-4000-8000-{index + 1:012x}"))
            entries.append(fixture.write_source(root, sid, fixture.rows(sid)))
        manifest = secure._canonical_json({"sample_count": len(entries), "scenarios": entries})
        catalog = secure._canonical_json({"candidate_sources": [{"source_id": fixture.HELD_SID}], "behavior_inspected": False})
        base = fixture.protocol()
        base.update(expected_source_count=576, expected_heldout_count=1)
        base_bytes = secure._canonical_json(base)
        protocol = secure._json_object((BASE / "configs/development_behavior_protocol_v2.json").read_bytes())
        protocol.update(expected_source_count=576, expected_heldout_count=1, base_protocol_sha256=secure._sha(base_bytes),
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
        command = [sys._base_executable, "-B", str(BASE / "tests/guard_v2_synthetic_worker.py"), "--root", str(root),
                   "--real-metadata-run-dir", str(run_dir), "--worker-report", str(worker_report), "--worker-pairs", str(worker_pairs)]
        env = dict(os.environ)
        env["PYTHONPATH"] = os.pathsep.join(value for value in sys.path if value)
        with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol_bytes)):
            controller = secure.GuardController.start(command, BASE, env=env, expected_source_count=576)
            try:
                controller.wait_ready(run_dir / "ledger.json", timeout=120)
                ledger = (run_dir / "ledger.json").read_bytes()
                anchor = secure._canonical_json(secure._anchor_from_ledger(ledger))
                (run_dir / "anchor.json").write_bytes(anchor)
                identity = secure.inspect_registration_metadata(run_dir, "anchor")
                checked_anchor = secure._read_registered_metadata(run_dir, "anchor", identity["volume"],
                                                                  identity["file_id_128"], secure._sha(anchor))
                controller.accept_frozen_anchor(checked_anchor, secure._sha(anchor), timeout=120)
                completion = controller.wait_and_publish(worker_report, worker_pairs,
                    temp / "report.json", temp / "pairs.json", temp / "receipt.json", run_dir, timeout=1200)
                publication = controller.completion_publication
                completion_bytes = secure._metadata_handle(temp / "receipt.json", publication["volume"],
                    publication["file_id_128"], publication["sha256"], read_content=True)
                descriptor = completion["source_receipts"]
                source_bytes = secure._read_registered_metadata(run_dir, "source_receipts", descriptor["volume"],
                                                                 descriptor["file_id_128"], descriptor["sha256"])
                verification = secure.verify_source_receipt_bundle(completion_bytes, source_bytes, anchor,
                    publication["sha256"], secure._sha(anchor), run_dir.name,
                    {key: publication[key] for key in ("volume", "file_id_128")})
                report_identity, pair_identity = completion["output_identity"]["report"], completion["output_identity"]["pairs"]
                report_bytes = secure._metadata_handle(temp / "report.json", report_identity["volume"],
                    report_identity["file_id_128"], completion["output_sha256"]["report"], read_content=True,
                    max_bytes=512 * 1024 * 1024)
                pair_bytes = secure._metadata_handle(temp / "pairs.json", pair_identity["volume"],
                    pair_identity["file_id_128"], completion["output_sha256"]["pairs"], read_content=True,
                    max_bytes=512 * 1024 * 1024)
                report = secure._json_object(report_bytes)
                if (not report["complete"] or report["completed_sources"] != 576 or completion["source_count"] != 576
                        or verification["source_count"] != 576 or verification["analysis_complete"] is not True):
                    raise AssertionError("synthetic production flow incomplete")
                output = {"schema_version": "b100.guard_receipts_576_synthetic.v1", "input_kind": "synthetic_only",
                          "source_count": 576, "completed_sources": report["completed_sources"],
                          "failed_sources": report["failed_sources"], "pair_count": report["pair_output_count"],
                          "unique_source_receipts_verified": completion["source_count"],
                          "center_bound_receipt_schema": completion["schema_version"],
                          "center_verified_source_receipts": verification["source_count"],
                          "source_receipts_sha256_session_specific": descriptor["sha256"],
                          "completion_sha256_session_specific": publication["sha256"],
                          "same_identity_output_recheck": True,
                          "report_sha256": secure._sha(report_bytes), "pairs_sha256": secure._sha(pair_bytes),
                          "synthetic_manifest_sha256": secure._sha(manifest), "synthetic_protocol_sha256": secure._sha(protocol_bytes),
                          "behavior_producer_path_sha256_after_import": secure._sha(Path(v2.__file__).read_bytes()),
                          "guard_producer_path_sha256_after_import": secure._sha(Path(secure.__file__).read_bytes()),
                          "loaded_code_identity": "trusted_host_assumption_not_verified_from_loaded_bytes",
                          "development_behavior_inspected": False, "heldout_behavior_inspected": False,
                          "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0}
            finally:
                controller.close()
                worker_report.unlink(missing_ok=True)
                worker_pairs.unlink(missing_ok=True)
                output_dir.rmdir()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("xb") as stream:
        stream.write(secure._canonical_json(output))
    print(f"synthetic sources={output['completed_sources']} pairs={output['pair_count']} receipts={output['unique_source_receipts_verified']}")


if __name__ == "__main__":
    main()
