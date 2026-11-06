import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np


class ShardMergeTest(unittest.TestCase):
    def build(self, root, duplicate=False):
        for rank in range(4):
            p = root / f"rank_{rank}";(p / "chunks").mkdir(parents=True)
            indices = np.arange(rank, 17, 4)
            if duplicate and rank == 0:indices[0] = 1
            np.savez(p / "chunks/chunk_0000.npz", indices=indices)
            values = np.full((1, 3, 4), indices.mean()).tolist()
            summary = {"windows": len(indices), "expected_global_windows": 17, "model_order": ["test"], "horizons_s": [1, 3, 6],
                       "metric_order": ["ADE", "FDE", "minADE", "minFDE"], "metrics": values, "weights_unchanged": {"test": True},
                       "stratified": {"all": {"count": len(indices), "metrics": values}},
                       "vehicle_date_groups": {"source": {"count": len(indices), "metrics": values}}, "full_manifest": True}
            protocol = {"models": {"test": {"state_sha256_before": "fixed"}}, "config": {"physical_gpus": [0, 1, 2, 3], "visualization_criteria": []}}
            for name, data in [("summary.json", summary), ("protocol.json", protocol), ("cases.json", {"cases": []}), ("status.json", {"status": "COMPLETE"})]:
                (p / name).write_text(json.dumps(data))

    def test_unequal_shard_sizes_produce_sample_weighted_means(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary);self.build(root)
            result = subprocess.run([sys.executable, str(Path(__file__).with_name("merge_zero_shot.py")), "--root", str(root)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            summary = json.loads((root / "summary.json").read_text())
            self.assertEqual(summary["windows"], 17)
            np.testing.assert_allclose(summary["metrics"], 8.)

    def test_duplicate_index_is_rejected_even_when_shard_counts_sum_correctly(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary);self.build(root, duplicate=True)
            result = subprocess.run([sys.executable, str(Path(__file__).with_name("merge_zero_shot.py")), "--root", str(root)], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((root / "summary.json").exists())


if __name__ == "__main__":
    unittest.main()
