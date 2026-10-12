"""Synthetic temporary pilot fixtures; these tests execute no GPU evaluation."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from adapters.pilot_adapter import convert_run, main
from policy_verification.models import ValidationError


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class PilotAdapterTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.run = self.root / "recorded-run"
        self.run.mkdir()
        execution = {"partition": "history", "indices": [0, 1, 2], "config": {"seed": 1701}}
        files = {"weights.safetensors": "a" * 64}
        self.receipt = {"identity": {"sha256": digest(files), "files": files},
            "execution": execution, "execution_sha256": digest(execution),
            "completed": True, "wall_seconds": 15.0, "model_load_seconds": 4.0}
        self.rows = []
        for index, status in enumerate(("success", "failure", "error")):
            self.rows.append({"task": "put_bowl", "initial_state_id": index,
                "initial_state_sha256": "b" * 64, "seed": 1701,
                "policy_sha256": self.receipt["identity"]["sha256"],
                "execution_config_sha256": self.receipt["execution_sha256"],
                "status": status, "success": {"success": True, "failure": False, "error": None}[status],
                "error": "RuntimeError: synthetic environment failed" if status == "error" else None,
                "rollout_seconds": 4.0, "inference_seconds": 3.0, "environment_seconds": 2.0})
        self.save()

    def save(self):
        (self.run / "run.json").write_text(json.dumps(self.receipt), encoding="utf-8")
        (self.run / "episodes.jsonl").write_text("".join(json.dumps(row) + "\n" for row in self.rows), encoding="utf-8")

    def convert(self, **changes):
        kwargs = {"policy_id": "parent-v1", "version_id": "checkpoint-1",
            "conditions": {"put_bowl": "official_nominal_pool"}, "evidence_kind": "synthetic"}
        kwargs.update(changes)
        return convert_run(self.run, **kwargs)

    def manifest(self, runs=None):
        binding = {"run_directory": "recorded-run", "policy_id": "parent-v1",
            "version_id": "checkpoint-1", "conditions": {"put_bowl": "nominal"}, "evidence_kind": "synthetic"}
        path = self.root / "bindings.json"
        path.write_text(json.dumps({"runs": runs if runs is not None else [binding]}), encoding="utf-8")
        return path

    def test_outcomes_errors_and_source_identity_retained_without_source_changes(self):
        before = {p.name: p.read_bytes() for p in self.run.iterdir()}
        imported = self.convert()
        self.assertEqual([r.status for r in imported.evidence], ["success", "failure", "error"])
        self.assertIsNone(imported.evidence[2].success)
        self.assertEqual(imported.evidence[2].error, self.rows[2]["error"])
        self.assertEqual(imported.evidence[0].initial_state_sha256, "b" * 64)
        self.assertEqual(imported.evidence[0].execution_config_sha256, self.receipt["execution_sha256"])
        self.assertEqual(imported.evidence[0].provenance["source_line"], 1)
        self.assertEqual(imported.evidence[0].provenance["episodes_sha256"], hashlib.sha256(before["episodes.jsonl"]).hexdigest())
        self.assertEqual(imported.policy.metadata["version_id"], "checkpoint-1")
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.run.iterdir()})

    def test_only_total_wall_cost_is_counted(self):
        imported = self.convert()
        self.assertEqual(len(imported.costs), 1)
        self.assertEqual(imported.costs[0].amount, 15.0)
        self.assertEqual(imported.costs[0].unit, "seconds")
        self.assertEqual(imported.evidence[0].provenance["pilot_row"]["environment_seconds"], 2.0)

    def test_unfinished_run_and_unavailable_wall_cost_remain_explicit(self):
        self.receipt["completed"] = False
        del self.receipt["wall_seconds"]
        self.save()
        imported = self.convert()
        self.assertFalse(imported.policy.metadata["source_completed"])
        self.assertFalse(imported.evidence[0].provenance["source_completed"])
        self.assertEqual(imported.costs, ())
        self.assertEqual(imported.policy.metadata["wall_cost_status"], "unavailable")

    def test_explicit_version_condition_and_provenance_are_required(self):
        for changes in ({"version_id": ""}, {"policy_id": ""}, {"conditions": {}},
                        {"conditions": {"other": "nominal"}}, {"evidence_kind": "assumed"}):
            with self.subTest(changes=changes), self.assertRaises(ValidationError):
                self.convert(**changes)

    def test_missing_initial_state_hash_is_rejected(self):
        del self.rows[0]["initial_state_sha256"]
        self.save()
        with self.assertRaises(ValidationError):
            self.convert()

    def test_episode_policy_and_execution_hash_must_match_receipt(self):
        for field in ("policy_sha256", "execution_config_sha256"):
            original = self.rows[0][field]
            self.rows[0][field] = "c" * 64
            self.save()
            with self.subTest(field=field), self.assertRaises(ValidationError):
                self.convert()
            self.rows[0][field] = original

    def test_receipt_execution_and_component_hashes_are_checked(self):
        self.receipt["execution"]["partition"] = "changed"
        self.save()
        with self.assertRaises(ValidationError):
            self.convert()
        self.receipt["execution_sha256"] = digest(self.receipt["execution"])
        self.receipt["identity"]["files"]["weights.safetensors"] = "c" * 64
        self.save()
        with self.assertRaises(ValidationError):
            self.convert()

    def test_duplicate_scenarios_and_mislabeled_technical_errors_rejected(self):
        self.rows.append(dict(self.rows[0]))
        self.save()
        with self.assertRaises(ValidationError):
            self.convert()
        self.rows.pop()
        self.rows[2]["success"] = False
        self.save()
        with self.assertRaises(ValidationError):
            self.convert()

    def test_summary_only_cannot_become_episode_evidence(self):
        (self.run / "episodes.jsonl").write_text(json.dumps({"tasks": {"put_bowl": {"n11": 10}}}) + "\n")
        with self.assertRaises(ValidationError):
            self.convert()

    def test_cli_writes_loadable_workspace_and_refuses_overwrite(self):
        from policy_verification.analysis import validate_workspace
        from policy_verification.storage import load_workspace
        output = self.root / "imported"
        manifest = self.manifest()
        self.assertEqual(main(["--manifest", str(manifest), "--output", str(output)]), 0)
        workspace = load_workspace(output)
        validate_workspace(workspace)
        self.assertEqual(len(workspace.evidence), 3)
        before = {p.name: p.read_bytes() for p in output.iterdir()}
        with self.assertRaises(FileExistsError):
            main(["--manifest", str(manifest), "--output", str(output)])
        self.assertEqual(before, {p.name: p.read_bytes() for p in output.iterdir()})

    def test_invalid_lineage_does_not_create_final_output(self):
        binding = {"run_directory": "recorded-run", "policy_id": "child-v1",
            "version_id": "checkpoint-child", "conditions": {"put_bowl": "nominal"},
            "evidence_kind": "synthetic", "parent_policy_id": "unregistered-parent"}
        manifest = self.manifest([binding])
        output = self.root / "invalid-import"
        with self.assertRaises(ValidationError):
            main(["--manifest", str(manifest), "--output", str(output)])
        self.assertFalse(output.exists())

    def test_same_source_run_cannot_supply_both_parent_and_child(self):
        # Even without a cost entry, source duplication must not create a pair.
        del self.receipt["wall_seconds"]
        self.save()
        binding = {"run_directory": "recorded-run", "policy_id": "parent-v1",
            "version_id": "checkpoint-parent", "conditions": {"put_bowl": "nominal"},
            "evidence_kind": "synthetic"}
        child = {**binding, "policy_id": "child-v1", "version_id": "checkpoint-child",
            "parent_policy_id": "parent-v1"}
        output = self.root / "duplicated-import"
        with self.assertRaises(ValidationError):
            main(["--manifest", str(self.manifest([binding, child])), "--output", str(output)])
        self.assertFalse(output.exists())

    def test_separate_recorded_parent_child_runs_load_for_comparison(self):
        from policy_verification.analysis import compare_policies
        from policy_verification.storage import load_workspace
        binding = {"run_directory": "recorded-run", "policy_id": "parent-v1",
            "version_id": "checkpoint-parent", "conditions": {"put_bowl": "nominal"},
            "evidence_kind": "synthetic"}
        child_binding = {**binding, "run_directory": "child-run", "policy_id": "child-v1",
            "version_id": "checkpoint-child", "parent_policy_id": "parent-v1"}
        child_dir = self.root / "child-run"
        child_dir.mkdir()
        child_receipt = json.loads(json.dumps(self.receipt))
        child_receipt["identity"]["files"]["weights.safetensors"] = "c" * 64
        child_receipt["identity"]["sha256"] = digest(child_receipt["identity"]["files"])
        child_rows = json.loads(json.dumps(self.rows))
        for row in child_rows:
            row["policy_sha256"] = child_receipt["identity"]["sha256"]
        child_rows[0].update(status="failure", success=False)
        child_rows[1].update(status="success", success=True)
        (child_dir / "run.json").write_text(json.dumps(child_receipt))
        (child_dir / "episodes.jsonl").write_text("".join(json.dumps(row) + "\n" for row in child_rows))
        output = self.root / "paired-import"
        main(["--manifest", str(self.manifest([binding, child_binding])), "--output", str(output)])
        result = compare_policies(load_workspace(output), "parent-v1", "child-v1")
        self.assertEqual(result["aggregate"]["valid_pairs"], 2)
        self.assertEqual(result["aggregate"]["technical_error_pairs"], 1)
        self.assertEqual(result["aggregate"]["n10"], 1)
        self.assertEqual(result["aggregate"]["n01"], 1)
        self.assertEqual(result["decision"], "UNDECIDED")

    def test_adapter_cli_help_runs_with_standard_python(self):
        result = subprocess.run([sys.executable, "-m", "adapters.pilot_adapter", "--help"],
            capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--manifest", result.stdout)


if __name__ == "__main__":
    unittest.main()
