import hashlib
import json
from pathlib import Path
import pickle
import tempfile
import unittest

import numpy as np
import torch
from torch import nn

from data_and_metrics import (ExactEvalSampler, PedestrianDataset, index_manifest,
                              initialize_from_checkpoint, metric_sums)


class TrainingContractTest(unittest.TestCase):
    def test_distributed_validation_covers_every_sample_once_without_padding(self):
        dataset = list(range(17))
        shards = [list(ExactEvalSampler(dataset, rank, 7)) for rank in range(7)]
        self.assertEqual(sorted(sum(shards, [])), list(range(17)))
        self.assertEqual(sum(map(len, shards)), 17)

    def test_top1_metrics_follow_confidence_while_oracle_follows_distance(self):
        xy = torch.zeros(2, 6, 10, 2)
        xy[:, 0, :, 0] = 3
        logits = torch.zeros(2, 6);logits[:, 0] = 2
        gt = torch.zeros(2, 10, 2)
        result = metric_sums(logits, xy, gt, torch.ones(2, 10), 10)
        torch.testing.assert_close(result, torch.tensor([6., 6., 0., 0., 2.], dtype=torch.float64))

    def test_incomplete_future_is_rejected_by_continuous_horizon_evaluation(self):
        mask = torch.ones(1, 10);mask[:, 4] = 0
        with self.assertRaises(ValueError):
            metric_sums(torch.zeros(1, 6), torch.zeros(1, 6, 10, 2), torch.zeros(1, 10, 2), mask, 10)

    def test_manifest_hash_guard_rejects_an_unreleased_or_modified_list(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary);p = root / "list.txt";p.write_text("raw/a.npz\n")
            with self.assertRaises(ValueError):
                index_manifest(p, root / "index", {"samples": 1, "sha256": "wrong", "released": True})

    def test_memory_mapped_dataset_survives_worker_serialization(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary);(root / "raw").mkdir();manifest = root / "list.txt";manifest.write_text("raw/a.npz\n")
            values = {k: np.ones((2, 2), dtype=np.float32) for k in PedestrianDataset.fields}
            np.savez(root / "raw/a.npz", **values)
            expected = {"samples": 1, "sha256": hashlib.sha256(manifest.read_bytes()).hexdigest(), "released": True}
            dataset = PedestrianDataset(root, index_manifest(manifest, root / "index", expected))
            self.assertEqual(dataset.path_at(0), root / "raw/a.npz")
            restored = pickle.loads(pickle.dumps(dataset))
            self.assertEqual(len(restored[0]), 10)

    def test_warm_start_resets_epoch_and_only_reinitializes_output_layer(self):
        model = nn.Module();model.encoder = nn.Linear(2, 2);model.trajectory_decoder = nn.Module()
        model.trajectory_decoder.regression_layer = nn.Linear(2, 400)
        source = {key: torch.full_like(value, 7) for key, value in model.state_dict().items()}
        source["trajectory_decoder.regression_layer.weight"] = torch.ones(325, 2)
        source["trajectory_decoder.regression_layer.bias"] = torch.ones(325)
        report = initialize_from_checkpoint(model, {"state_dict": {"module." + k: v for k, v in source.items()}, "epoch": 33})
        self.assertEqual(report["start_epoch"], 0)
        self.assertEqual(len(report["reinitialized"]), 2)
        torch.testing.assert_close(model.encoder.weight, torch.full_like(model.encoder.weight, 7))
        source["encoder.weight"] = torch.ones(3, 3)
        with self.assertRaises(ValueError):
            initialize_from_checkpoint(model, {"state_dict": source})


if __name__ == "__main__":
    unittest.main()
