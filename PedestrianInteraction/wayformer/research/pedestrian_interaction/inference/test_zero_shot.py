import unittest
import torch

from evaluate_zero_shot import adapt_history, history_cv, individual_metrics


class ZeroShotContractTest(unittest.TestCase):
    def test_one_second_checkpoint_receives_recent_history_in_all_temporal_modalities(self):
        batch = [torch.arange(20).view(1, 20, 1).float() for _ in range(8)]
        result = adapt_history(batch, 10)
        for i in [0, 1, 2, 3, 6, 7]:
            self.assertEqual(result[i].shape[1], 10)
            torch.testing.assert_close(result[i][0, :, 0], torch.arange(10, 20).float())
        self.assertEqual(result[4].shape[1], 20)
        self.assertEqual(result[5].shape[1], 20)

    def test_causal_history_fit_has_correct_physical_time_scale(self):
        history = torch.zeros(1, 20, 1, 12)
        times = torch.arange(-20, 1).float() * .1
        history[0, :, 0, 0] = times[:-1] * 1.5
        history[0, :, 0, 2] = times[1:] * 1.5
        trajectory = history_cv(history, torch.ones(1, 20, 1), 60, .1)
        self.assertAlmostEqual(trajectory[0, 0, -1, 0].item(), 9, places=5)
        self.assertAlmostEqual(trajectory[0, 0, -1, 1].item(), 0, places=5)

    def test_native_65_step_outputs_cover_six_second_metrics(self):
        prediction = torch.zeros(2, 6, 65, 2);prediction[:, 0, :, 0] = 3
        logits = torch.zeros(2, 6);logits[:, 0] = 1
        result = individual_metrics(logits, prediction, torch.zeros(2, 80, 2), [1, 3, 6], .1)
        self.assertEqual(result.shape, (2, 3, 4))
        torch.testing.assert_close(result[:, :, :2], torch.full((2, 3, 2), 3.))
        torch.testing.assert_close(result[:, :, 2:], torch.zeros(2, 3, 2))


if __name__ == "__main__":
    unittest.main()
