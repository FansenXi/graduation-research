"""Mathematical regressions for the bounded-rational response-game kernel."""
import unittest

import torch
from torch.nn import functional as F

from learned_response_game import (EgoPolicyNetwork, NoFeasibleGameAction,
                                   ResponseCostNetwork, entropy_response,
                                   solve_candidate_game, update_type_belief, weighted_cvar)


def illustrative_game(belief):
    # Analytical costs in arbitrary units; all outcomes are declared feasible here.
    # Ego options are maintain, gentle slowdown and full yield.
    response_cost = torch.tensor([[[0., 2.], [0., 3.]],
                                  [[1.5, 0.], [0., 3.]],
                                  [[3., 0.], [0., 3.]]], dtype=torch.double)
    ego_cost = torch.tensor([[[6., 6.], [0., 0.]],
                             [[7., 1.5], [1., 1.]],
                             [[4., 4.], [4., 4.]]], dtype=torch.double)
    return solve_candidate_game(response_cost, torch.ones_like(response_cost), belief,
                                ego_cost, torch.zeros_like(ego_cost),
                                torch.ones(3, dtype=torch.bool), risk_limit=0.)


class LearnedResponseGameTests(unittest.TestCase):
    def setUp(self):
        torch.manual_seed(17)
        torch.set_num_threads(1)

    def test_entropy_solution_matches_independent_simplex_search(self):
        cost = torch.tensor([2., 0.], dtype=torch.double)
        prior = torch.tensor([.7, .3], dtype=torch.double)
        temperature = .4
        response = entropy_response(cost, prior, temperature)
        grid = torch.linspace(1e-8, 1 - 1e-8, 10001, dtype=torch.double)
        candidates = torch.stack((grid, 1 - grid), -1)
        objective = lambda q: (q * cost).sum(-1) + temperature * (q * (q.log() - prior.log())).sum(-1)
        self.assertLessEqual(float(objective(response)), float(objective(candidates).min()) + 1e-10)
        self.assertLess(float(response[0]), float(prior[0]))

    def test_zero_prior_support_and_invalid_rows(self):
        response = entropy_response(torch.tensor([-100., 1.]), torch.tensor([0., 1.]))
        torch.testing.assert_close(response, torch.tensor([0., 1.]))
        for prior in (torch.tensor([0., 0.]), torch.tensor([1., -1.])):
            with self.assertRaises(ValueError):
                entropy_response(torch.zeros(2), prior)
        with self.assertRaises(ValueError):
            entropy_response(torch.zeros(2), torch.ones(2), 0.)

    def test_response_gradient_matches_finite_differences(self):
        cost = torch.tensor([[.2, -.3, .8]], dtype=torch.double, requires_grad=True)
        prior = torch.tensor([[.2, .5, .3]], dtype=torch.double)
        self.assertTrue(torch.autograd.gradcheck(lambda c: entropy_response(c, prior, .7), (cost,)))

    def test_belief_update_preserves_missing_evidence_and_handles_tiny_values(self):
        prior = torch.tensor([.6, .4], dtype=torch.double)
        posterior = update_type_belief(prior, torch.tensor([.1, .9], dtype=torch.double))
        torch.testing.assert_close(posterior, torch.tensor([1 / 7, 6 / 7], dtype=torch.double))
        torch.testing.assert_close(update_type_belief(prior, torch.ones_like(prior)), prior)
        tiny = update_type_belief(prior, torch.tensor([1e-250, 2e-250], dtype=torch.double))
        torch.testing.assert_close(tiny.sum(), torch.tensor(1., dtype=torch.double))
        with self.assertRaises(ValueError):
            update_type_belief(prior, torch.zeros_like(prior))

    def test_weighted_cvar_uses_tail_probability(self):
        losses = torch.tensor([0., 10.], dtype=torch.double)
        probability = torch.tensor([.9, .1], dtype=torch.double)
        self.assertAlmostEqual(float(weighted_cvar(losses, probability, .9)), 10.)
        self.assertAlmostEqual(float(weighted_cvar(losses, probability, 0.)), 1.)
        self.assertAlmostEqual(float(weighted_cvar(losses, probability, .8)), 5.)

    def test_game_rejects_risk_and_honors_feasibility(self):
        costs = torch.zeros((2, 1, 2), dtype=torch.double)
        ego = torch.tensor([[[0., 0.]], [[2., 2.]]], dtype=torch.double)
        collision = torch.tensor([[[1., 0.]], [[0., 0.]]], dtype=torch.double)
        belief = torch.ones(1, dtype=torch.double)
        args = (costs, torch.ones_like(costs), belief, ego, collision)
        result = solve_candidate_game(*args, torch.tensor([True, True]), risk_limit=0.)
        self.assertEqual(result.selected, 1)
        self.assertEqual(result.eligible.tolist(), [False, True])
        with self.assertRaises(NoFeasibleGameAction):
            solve_candidate_game(*args, torch.tensor([True, False]), risk_limit=0.)
        result = solve_candidate_game(*args, torch.tensor([True, True]), risk_limit=.5)
        self.assertEqual(result.selected, 0)

    def test_belief_changes_the_analytical_game_decision(self):
        prior = torch.tensor([.6, .4], dtype=torch.double)
        posterior = update_type_belief(prior, torch.tensor([.1, .9], dtype=torch.double))
        self.assertEqual(illustrative_game(prior).selected, 1)
        self.assertEqual(illustrative_game(posterior).selected, 0)

    def test_network_prefix_is_unchanged_by_future_context(self):
        model = ResponseCostNetwork(5, 2, 3).double()
        context = torch.randn(6, 5, dtype=torch.double)
        actions = torch.randn(6, 4, 2, dtype=torch.double)
        changed = context.clone()
        changed[3:] += 20.
        original = entropy_response(model(context, actions), torch.ones(3, 4, dtype=torch.double))
        modified = entropy_response(model(changed, actions), torch.ones(3, 4, dtype=torch.double))
        torch.testing.assert_close(original[:3], modified[:3], rtol=0., atol=0.)

    def test_network_gradient_is_correct_without_optimizer_updates(self):
        model = ResponseCostNetwork(5, 2, 3).double()
        original = {key: value.clone() for key, value in model.state_dict().items()}
        context = torch.randn(2, 5, dtype=torch.double)
        actions = torch.randn(2, 4, 2, dtype=torch.double)
        prior = torch.ones(3, 4, dtype=torch.double)
        evaluate = lambda: -entropy_response(model(context, actions), prior)[0, 1, 2].log()
        parameter = model.cost[0].weight
        gradient = torch.autograd.grad(evaluate(), parameter)[0]
        index = tuple(int(v) for v in torch.unravel_index(gradient.abs().argmax(), gradient.shape))
        saved = float(parameter[index])
        epsilon = 1e-6
        with torch.no_grad():
            parameter[index] = saved + epsilon
            plus = float(evaluate())
            parameter[index] = saved - epsilon
            minus = float(evaluate())
            parameter[index] = saved
        self.assertAlmostEqual(float(gradient[index]), (plus - minus) / (2 * epsilon), places=6)
        for key, value in model.state_dict().items():
            torch.testing.assert_close(value, original[key], rtol=0., atol=0.)

    def test_ego_policy_is_differentiable_and_masks_unavailable_actions(self):
        model = EgoPolicyNetwork(5, 3, 4).double()
        context = torch.randn(2, 5, dtype=torch.double)
        belief = torch.full((2, 3), 1 / 3, dtype=torch.double)
        feasible = torch.tensor([[True, False, True, True], [True, False, True, True]])
        logits = model(context, belief, feasible)
        self.assertTrue(torch.isneginf(logits[:, 1]).all())
        loss = F.cross_entropy(logits, torch.tensor([0, 2]))
        gradients = torch.autograd.grad(loss, tuple(model.parameters()))
        self.assertTrue(all(torch.isfinite(value).all() for value in gradients))
        self.assertGreater(sum(float(value.abs().sum()) for value in gradients), 0.)
        with self.assertRaises(NoFeasibleGameAction):
            model(context, belief, torch.zeros_like(feasible))


if __name__ == "__main__":
    unittest.main(verbosity=2)
