"""Hand-authored synthetic data for exercising contracts, never real evidence."""

import hashlib

from .models import Candidate, CostEntry, Evidence, Policy, Registry
from .storage import Workspace


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def synthetic_workspace() -> Workspace:
    notice = "SYNTHETIC FIXTURE ONLY: no policy, environment, GPU or training execution occurred"
    parent = Policy("demo-parent", digest("fixture-parent"), evidence_kind="synthetic",
                    metadata={"notice": notice, "source_completed": True, "cost_status": "synthetic_example"})
    child = Policy("demo-child", digest("fixture-child"), parent_policy_id=parent.policy_id,
                   evidence_kind="synthetic",
                   metadata={"notice": notice, "source_completed": True, "cost_status": "synthetic_example"})
    evidence = []
    # Each tuple describes a complete pair; None is an intentionally simulated technical error.
    examples = [
        ("old-task", True, True), ("old-task", True, False), ("old-task", False, True),
        ("old-task", False, False), ("new-task", True, True), ("new-task", False, True),
        ("new-task", True, None),
    ]
    for state, (task, parent_success, child_success) in enumerate(examples):
        for policy, success in ((parent, parent_success), (child, child_success)):
            evidence.append(Evidence(
                evidence_id=f"{policy.policy_id}-{state}", policy_id=policy.policy_id,
                policy_sha256=policy.policy_sha256, task=task, condition="nominal",
                initial_state_id=state, initial_state_sha256=digest(f"fixture-state-{state}"),
                seed=1701 + state, execution_config_sha256=digest("fixture-execution-v1"),
                status="error" if success is None else ("success" if success else "failure"),
                success=success, evidence_kind="synthetic",
                error="Synthetic injected timeout; not an observed task failure" if success is None else None,
                provenance={"notice": notice, "source_completed": True},
            ))
    costs = [CostEntry(
        cost_id=f"fixture-cost-{policy.policy_id}", scope_id=f"fixture-run-{policy.policy_id}",
        category="run_wall", amount=amount, unit="seconds", evidence_kind="synthetic",
        policy_id=policy.policy_id, provenance={"notice": notice, "accounting_basis": "top_level_wall_only"},
    ) for policy, amount in ((parent, 20.0), (child, 25.0))]
    candidates = [Candidate(
        candidate_id=f"fixture-candidate-{state}", parent_policy_id=parent.policy_id,
        child_policy_id=child.policy_id, task="old-task" if state % 2 == 0 else "new-task",
        condition="nominal", initial_state_id=state,
        initial_state_sha256=digest(f"fixture-state-{state}"), seed=1701 + state,
        execution_config_sha256=digest("fixture-execution-v1"), estimated_cost=cost,
        drift_score=drift, risk_score=risk, uncertainty_score=uncertainty,
        evidence_kind="synthetic", provenance={"notice": notice, "score_source": "hand-authored synthetic values"},
    ) for state, cost, drift, risk, uncertainty in [
        (8, 4.0, 0.2, 0.8, 0.5), (9, 3.0, 0.9, 0.3, 0.9),
        (10, 5.0, 0.5, 0.9, 0.8), (11, 2.0, 0.1, 0.2, 0.4),
        (12, 8.0, 0.7, 0.7, 0.6),
    ]]
    return Workspace(Registry(policies=[parent, child]), evidence, costs, candidates)
