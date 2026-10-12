"""Deterministic, heuristic allocation of additional paired tests, without execution."""

from collections import defaultdict
from decimal import Decimal
from fractions import Fraction

from .analysis import cost_summary, require_comparison
from .models import ValidationError, require_number, require_unit


def plan_tests(workspace, parent_id: str, child_id: str, strategy: str, budget: float,
               cost_unit: str = "seconds") -> dict:
    parent, child = require_comparison(workspace, parent_id, child_id)
    require_number(budget, "budget")
    require_unit(cost_unit)
    if strategy not in ("uniform", "drift", "risk-uncertainty"):
        raise ValidationError("strategy must be uniform, drift, or risk-uncertainty")
    # Decimal parses the supplied finite number; Fraction then performs exact arithmetic
    # without Decimal's default precision rounding at widely separated cost scales.
    remaining = Fraction(Decimal(str(budget)))
    spent = Fraction(0)
    p = {r.scenario_key: r for r in workspace.evidence if r.policy_id == parent_id}
    c = {r.scenario_key: r for r in workspace.evidence if r.policy_id == child_id}
    completed = {key for key in p.keys() & c.keys()
                 if p[key].status != "error" and c[key].status != "error"}
    candidates = []
    excluded = []
    for candidate in sorted(workspace.candidates, key=lambda item: item.candidate_id):
        if candidate.parent_policy_id != parent_id or candidate.child_policy_id != child_id:
            excluded.append({"candidate_id": candidate.candidate_id, "reason": "different_policy_update"})
        elif candidate.evidence_kind != parent.evidence_kind:
            excluded.append({"candidate_id": candidate.candidate_id, "reason": "different_evidence_kind"})
        elif candidate.cost_unit != cost_unit:
            excluded.append({"candidate_id": candidate.candidate_id, "reason": "different_cost_unit"})
        elif candidate.scenario_key in completed:
            excluded.append({"candidate_id": candidate.candidate_id, "reason": "already_complete_pair"})
        else:
            candidates.append(candidate)
    selected = []
    group_counts = defaultdict(int)
    while candidates:
        affordable = [candidate for candidate in candidates
                      if Fraction(Decimal(str(candidate.estimated_cost))) <= remaining]
        if not affordable:
            break
        if strategy == "uniform":
            # Deterministic round robin among task/condition strata, balanced by selected counts.
            candidate = min(affordable, key=lambda item: (
                group_counts[(item.task, item.condition)], item.task, item.condition, item.candidate_id))
        elif strategy == "drift":
            candidate = min(affordable, key=lambda item: (-item.drift_score, item.candidate_id))
        else:
            candidate = min(affordable, key=lambda item: (
                -(item.risk_score * item.uncertainty_score), item.candidate_id))
        candidate_cost = Fraction(Decimal(str(candidate.estimated_cost)))
        remaining -= candidate_cost
        spent += candidate_cost
        group_counts[(candidate.task, candidate.condition)] += 1
        selected.append(candidate.to_dict())
        candidates.remove(candidate)
    excluded.extend({"candidate_id": item.candidate_id, "reason": "not_affordable_in_remaining_budget"}
                    for item in candidates)
    return {"schema_version": 1, "parent_policy_id": parent_id, "child_policy_id": child_id,
            "evidence_kind": parent.evidence_kind, "strategy": strategy,
            "budget_scope": "Incremental estimated cost for additional paired tests; historical costs reported separately",
            "cost_unit": cost_unit, "budget": budget,
            "planned_cost": spent.numerator if spent.denominator == 1 else float(spent),
            "remaining_budget": remaining.numerator if remaining.denominator == 1 else float(remaining),
            "selected": selected, "excluded": excluded,
            "historical_costs": cost_summary(workspace, {parent_id, child_id}),
            "execution_performed": False, "decision": "UNDECIDED",
            "limitations": [
                "Candidate estimated_cost covers both parent and child execution including any reuse/retry assumptions",
                "Cost estimates are not runtime caps; this command performs no test execution",
                "Scores default to zero placeholders unless source provenance establishes a measured signal",
                "Uniform balances selected task-condition counts; drift and risk*uncertainty are ranking heuristics",
                "No optimal allocation, statistical acceptance, confidence, or sequential guarantee is claimed",
                "Fresh/retry episodes must use a separate evidence workspace or explicit new execution identity",
            ]}
