"""Differentiable bounded-rational responses and finite candidate-game selection.

Context tensors contain only observations available at the current rollout step.
The rollout adapter supplies full-path costs, collision events and feasibility.
"""
from dataclasses import dataclass
import math

import torch
from torch import Tensor, nn


class NoFeasibleGameAction(RuntimeError):
    """The caller must execute and record its checked backup policy."""


def entropy_response(cost: Tensor, prior: Tensor, temperature: float = 1.0) -> Tensor:
    """Solve min_q E_q[cost] + temperature * KL(q || prior)."""
    if not math.isfinite(temperature) or temperature <= 0:
        raise ValueError("Temperature must be finite and positive")
    if not cost.is_floating_point() or not prior.is_floating_point():
        raise ValueError("Response inputs must use floating-point tensors")
    cost, prior = torch.broadcast_tensors(cost, prior)
    if not torch.isfinite(cost).all() or not torch.isfinite(prior).all():
        raise ValueError("Response inputs must be finite")
    if (prior < 0).any() or (prior.sum(-1) <= 0).any():
        raise ValueError("Every response row needs nonnegative prior mass")
    prior = prior / prior.sum(-1, keepdim=True)
    log_prior = prior.clamp_min(torch.finfo(prior.dtype).tiny).log()
    logits = (log_prior - cost / temperature).masked_fill(prior == 0, -torch.inf)
    return logits.softmax(-1)


def update_type_belief(prior: Tensor, likelihood: Tensor) -> Tensor:
    """Condition latent types on one newly observed transition likelihood."""
    if prior.shape != likelihood.shape or prior.ndim < 1:
        raise ValueError("Belief and likelihood shapes must match")
    if not prior.is_floating_point() or not likelihood.is_floating_point():
        raise ValueError("Belief inputs must use floating-point tensors")
    if not torch.isfinite(prior).all() or not torch.isfinite(likelihood).all():
        raise ValueError("Belief inputs must be finite")
    if (prior < 0).any() or (likelihood < 0).any():
        raise ValueError("Belief inputs must be nonnegative")
    positive = (prior > 0) & (likelihood > 0)
    if not positive.any(-1).all():
        raise ValueError("Observed evidence has no support under the prior")
    tiny = torch.finfo(prior.dtype).tiny
    log_joint = prior.clamp_min(tiny).log() + likelihood.clamp_min(tiny).log()
    return log_joint.masked_fill(~positive, -torch.inf).softmax(-1)


def weighted_cvar(loss: Tensor, probability: Tensor, alpha: float) -> Tensor:
    """Exact upper-tail CVaR for finite, weighted outcomes."""
    if loss.shape != probability.shape or loss.ndim < 1:
        raise ValueError("Losses and probabilities must have the same shape")
    if not loss.is_floating_point() or not probability.is_floating_point():
        raise ValueError("CVaR inputs must use floating-point tensors")
    if not 0 <= alpha < 1 or not torch.isfinite(loss).all():
        raise ValueError("Invalid CVaR level or losses")
    if not torch.isfinite(probability).all() or (probability < 0).any():
        raise ValueError("Probabilities must be finite and nonnegative")
    if (probability.sum(-1) <= 0).any():
        raise ValueError("Every outcome row needs positive probability mass")
    probability = probability / probability.sum(-1, keepdim=True)
    ordered_loss, order = loss.sort(dim=-1)
    ordered_probability = probability.gather(-1, order)
    cumulative = ordered_probability.cumsum(-1)
    threshold = torch.full_like(cumulative[..., :1], alpha)
    index = torch.searchsorted(cumulative.contiguous(), threshold.contiguous()).clamp_max(loss.shape[-1] - 1)
    quantile = ordered_loss.gather(-1, index)
    excess = (probability * (loss - quantile).clamp_min(0)).sum(-1)
    return quantile.squeeze(-1) + excess / (1 - alpha)


class ResponseCostNetwork(nn.Module):
    """Learn relative pedestrian action costs from visible context and latent type."""

    def __init__(self, context_features: int, action_features: int, types: int, hidden: int = 32):
        super().__init__()
        self.type_embedding = nn.Embedding(types, 4)
        self.cost = nn.Sequential(nn.Linear(context_features + action_features + 4, hidden),
                                  nn.Tanh(), nn.Linear(hidden, 1))

    def forward(self, context: Tensor, actions: Tensor) -> Tensor:
        # context [batch, feature], actions [batch, option, feature].
        if context.ndim != 2 or actions.ndim != 3 or context.shape[0] != actions.shape[0]:
            raise ValueError("Invalid response context or action shape")
        batch, options, _ = actions.shape
        types = self.type_embedding.num_embeddings
        type_features = self.type_embedding.weight[None, :, None, :].expand(batch, -1, options, -1)
        features = torch.cat((context[:, None, None, :].expand(-1, types, options, -1),
                              actions[:, None, :, :].expand(-1, types, -1, -1), type_features), -1)
        cost = self.cost(features).squeeze(-1)
        return cost - cost.mean(-1, keepdim=True)


class EgoPolicyNetwork(nn.Module):
    """Learn the selected finite action from belief and visible scene features."""

    def __init__(self, context_features: int, types: int, actions: int, hidden: int = 32):
        super().__init__()
        self.logits = nn.Sequential(nn.Linear(context_features + types, hidden),
                                   nn.Tanh(), nn.Linear(hidden, actions))

    def forward(self, context: Tensor, belief: Tensor, feasible: Tensor) -> Tensor:
        scores = self.logits(torch.cat((context, belief), -1))
        if feasible.shape != scores.shape or feasible.dtype != torch.bool:
            raise ValueError("Policy feasibility must be a matching boolean mask")
        if not feasible.any(-1).all():
            raise NoFeasibleGameAction("No checked ego action is feasible")
        return scores.masked_fill(~feasible, -torch.inf)


@dataclass(frozen=True)
class CandidateGameResult:
    selected: int
    response: Tensor
    expected_cost: Tensor
    tail_cost: Tensor
    collision_probability: Tensor
    eligible: Tensor


def solve_candidate_game(response_cost: Tensor, prior: Tensor, belief: Tensor,
                         ego_cost: Tensor, collision_event: Tensor, feasible: Tensor,
                         risk_limit: float, alpha: float = 0.9, tail_weight: float = 0.0,
                         temperature: float = 1.0) -> CandidateGameResult:
    """Select the lowest-cost admitted ego action in a finite response game.

    Cost/event arrays are [ego option, latent type, pedestrian outcome].
    Events denote collision anywhere in the evaluated full rollout.
    Feasibility is an independently checked dynamics/road/backup mask.
    """
    if response_cost.ndim != 3 or ego_cost.shape != response_cost.shape:
        raise ValueError("Candidate costs must share a three-dimensional shape")
    options, types, _ = response_cost.shape
    if belief.shape != (types,) or feasible.shape != (options,) or feasible.dtype != torch.bool:
        raise ValueError("Invalid type belief or ego feasibility shape")
    if collision_event.shape != response_cost.shape or not torch.isfinite(collision_event).all():
        raise ValueError("Collision events must match the rollout costs")
    if ((collision_event != 0) & (collision_event != 1)).any():
        raise ValueError("Each full-rollout collision event must be binary")
    if not torch.isfinite(ego_cost).all() or not torch.isfinite(belief).all():
        raise ValueError("Game costs and beliefs must be finite")
    if (belief < 0).any() or belief.sum() <= 0:
        raise ValueError("Type belief must have nonnegative positive mass")
    if not math.isfinite(risk_limit) or not 0 <= risk_limit <= 1:
        raise ValueError("Risk limit must be in [0, 1]")
    if not math.isfinite(tail_weight) or tail_weight < 0:
        raise ValueError("Tail weight must be finite and nonnegative")
    response = entropy_response(response_cost, prior, temperature)
    mass = response * (belief / belief.sum())[None, :, None]
    expected = (mass * ego_cost).sum((-1, -2))
    collision = (mass * collision_event).sum((-1, -2))
    tail = weighted_cvar(ego_cost.flatten(1), mass.flatten(1), alpha)
    eligible = feasible & (collision <= risk_limit)
    if not eligible.any():
        raise NoFeasibleGameAction("No candidate passes the checked feasibility and model-risk limits")
    score = (expected + tail_weight * tail).masked_fill(~eligible, torch.inf)
    return CandidateGameResult(int(score.argmin()), response, expected, tail, collision, eligible)
