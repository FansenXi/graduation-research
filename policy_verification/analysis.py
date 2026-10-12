"""Identity checks and fixed-pool descriptive summaries, without inferential claims."""

from collections import defaultdict
from decimal import Decimal
from fractions import Fraction

from .models import Candidate, CostEntry, Evidence, Registry, ValidationError, require_number


def validate_workspace(workspace) -> dict:
    if not isinstance(workspace.registry, Registry):
        raise ValidationError("workspace requires a Registry")
    # Revalidate nested mutable structures even for records constructed directly in Python.
    Registry.from_dict(workspace.registry.to_dict())
    policies = workspace.registry.by_id
    seen_ids, seen_scenarios = set(), set()
    for row in workspace.evidence:
        if not isinstance(row, Evidence):
            raise ValidationError("evidence must contain Evidence records")
        Evidence.from_dict(row.to_dict())
        if row.evidence_id in seen_ids:
            raise ValidationError(f"Duplicate evidence_id: {row.evidence_id}")
        seen_ids.add(row.evidence_id)
        policy = policies.get(row.policy_id)
        if policy is None:
            raise ValidationError(f"Evidence references unknown policy: {row.policy_id}")
        if row.policy_sha256 != policy.policy_sha256:
            raise ValidationError(f"Evidence policy_sha256 mismatch: {row.evidence_id}")
        if row.evidence_kind != policy.evidence_kind:
            raise ValidationError(f"Evidence provenance differs from policy: {row.evidence_id}")
        key = (row.policy_id, row.scenario_key)
        if key in seen_scenarios:
            raise ValidationError(f"Duplicate policy/scenario evidence: {row.evidence_id}")
        seen_scenarios.add(key)
    cost_ids, cost_scopes = set(), set()
    for cost in workspace.costs:
        if not isinstance(cost, CostEntry):
            raise ValidationError("costs must contain CostEntry records")
        CostEntry.from_dict(cost.to_dict())
        if cost.cost_id in cost_ids:
            raise ValidationError(f"Duplicate cost_id: {cost.cost_id}")
        cost_ids.add(cost.cost_id)
        scope = (cost.scope_id, cost.unit)
        if scope in cost_scopes:
            raise ValidationError(f"Overlapping/repeated cost scope: {scope}; use one total per scope/unit")
        cost_scopes.add(scope)
        if cost.policy_id is not None:
            policy = policies.get(cost.policy_id)
            if policy is None or cost.evidence_kind != policy.evidence_kind:
                raise ValidationError(f"Cost references unknown policy or wrong provenance: {cost.cost_id}")
    candidate_ids, candidate_scenarios = set(), set()
    for candidate in workspace.candidates:
        if not isinstance(candidate, Candidate):
            raise ValidationError("candidates must contain Candidate records")
        Candidate.from_dict(candidate.to_dict())
        update_key = (candidate.parent_policy_id, candidate.child_policy_id, candidate.scenario_key)
        if candidate.candidate_id in candidate_ids or update_key in candidate_scenarios:
            raise ValidationError(f"Duplicate candidate identity: {candidate.candidate_id}")
        parent = policies.get(candidate.parent_policy_id)
        child = policies.get(candidate.child_policy_id)
        if parent is None or child is None or child.parent_policy_id != parent.policy_id:
            raise ValidationError(f"Candidate must bind a registered direct update: {candidate.candidate_id}")
        if candidate.evidence_kind != parent.evidence_kind or candidate.evidence_kind != child.evidence_kind:
            raise ValidationError(f"Candidate provenance differs from bound update: {candidate.candidate_id}")
        candidate_ids.add(candidate.candidate_id)
        candidate_scenarios.add(update_key)
    return {"valid": True, "schema_version": 1,
            "counts": {"policies": len(policies), "evidence": len(workspace.evidence),
                       "cost_entries": len(workspace.costs), "candidates": len(workspace.candidates)},
            "scope": "Schema, lineage and identity validation only; no verified release decision"}


def require_comparison(workspace, parent_id: str, child_id: str):
    validate_workspace(workspace)
    policies = workspace.registry.by_id
    if parent_id not in policies or child_id not in policies:
        raise ValidationError("Parent and child must both be registered")
    parent, child = policies[parent_id], policies[child_id]
    if parent_id == child_id or child.parent_policy_id != parent_id:
        raise ValidationError("Comparison requires a child and its explicitly registered direct parent")
    if parent.evidence_kind != child.evidence_kind:
        raise ValidationError("Cannot aggregate real and synthetic policies")
    return parent, child


def cost_summary(workspace, policy_ids=None) -> dict:
    """Do not collapse units or mix synthetic and real costs into a single total."""
    totals = defaultdict(lambda: defaultdict(lambda: Fraction(0)))
    included = []
    for entry in workspace.costs:
        if policy_ids is not None and entry.policy_id not in policy_ids:
            continue
        totals[entry.evidence_kind][entry.unit] += Fraction(Decimal(str(entry.amount)))
        included.append(entry.cost_id)
    numeric_totals = {}
    for kind, units in sorted(totals.items()):
        numeric_totals[kind] = {}
        for unit, amount in units.items():
            try:
                total = amount.numerator if amount.denominator == 1 else float(amount)
            except OverflowError as exc:
                raise ValidationError(f"Aggregate {kind}/{unit} cost exceeds finite numeric range") from exc
            require_number(total, f"aggregate {kind}/{unit} cost")
            numeric_totals[kind][unit] = total
    return {"totals_by_evidence_kind_and_unit": numeric_totals,
            "entry_ids": included,
            "accounting": "One declared nonoverlapping total per scope and unit; source scope disjointness must be audited",
            "coverage": "Recorded entries only; absent categories or receipts are unknown, not zero"}


def _counts() -> dict:
    return {"requested_pairs": 0, "valid_pairs": 0, "technical_error_pairs": 0,
            "unmatched_parent": 0, "unmatched_child": 0,
            "n11": 0, "n10": 0, "n01": 0, "n00": 0}


def _finish(counts: dict) -> dict:
    result = dict(counts)
    n = result["valid_pairs"]
    result.update(
        parent_success=(result["n11"] + result["n10"]) / n if n else None,
        child_success=(result["n11"] + result["n01"]) / n if n else None,
        q_loss=result["n10"] / n if n else None,
        q_gain=result["n01"] / n if n else None,
        delta=(result["n01"] - result["n10"]) / n if n else None,
        complete=(result["requested_pairs"] > 0 and result["technical_error_pairs"] == 0
                  and result["unmatched_parent"] == 0 and result["unmatched_child"] == 0),
    )
    return result


def compare_policies(workspace, parent_id: str, child_id: str) -> dict:
    parent, child = require_comparison(workspace, parent_id, child_id)
    p = {row.scenario_key: row for row in workspace.evidence if row.policy_id == parent_id}
    c = {row.scenario_key: row for row in workspace.evidence if row.policy_id == child_id}
    # A matching logical slot with different hashes is an invalid attempted pair,
    # not an opportunity to report two unrelated rows as independent outcomes.
    p_slots, c_slots = defaultdict(set), defaultdict(set)
    for key, row in p.items():
        p_slots[row.logical_key].add(key)
    for key, row in c.items():
        c_slots[row.logical_key].add(key)
    for slot in p_slots.keys() & c_slots.keys():
        if p_slots[slot] != c_slots[slot]:
            raise ValidationError(f"Pair identity mismatch (state hash/config/kind): {slot}")
    grouped = defaultdict(_counts)
    aggregate = _counts()
    error_rows = []
    unmatched = []
    for key in sorted(p.keys() | c.keys(), key=repr):
        a, b = p.get(key), c.get(key)
        row = a if a is not None else b
        groups = (grouped[(row.task, row.condition)], aggregate)
        for group in groups:
            group["requested_pairs"] += 1
        if a is None or b is None:
            missing = "parent" if a is None else "child"
            for group in groups:
                group["unmatched_child" if a is None else "unmatched_parent"] += 1
            unmatched.append({"evidence_id": row.evidence_id, "missing_policy": missing})
        elif a.status == "error" or b.status == "error":
            for group in groups:
                group["technical_error_pairs"] += 1
        else:
            for group in groups:
                group["valid_pairs"] += 1
                group[f"n{int(a.success)}{int(b.success)}"] += 1
        for record in (a, b):
            if record is not None and record.status == "error":
                error_rows.append({"evidence_id": record.evidence_id, "policy_id": record.policy_id,
                                   "task": record.task, "condition": record.condition, "error": record.error})
    reasons = ["Statistical acceptance/rejection procedure is not implemented; fixed-pool summaries are descriptive"]
    if parent.evidence_kind == "synthetic":
        reasons.append("Synthetic fixture is never real policy evidence")
    if not p or not c:
        reasons.append("No paired evidence is available for one or both policies")
    if aggregate["technical_error_pairs"] or unmatched:
        reasons.append("Technical errors or missing counterparts leave the comparison incomplete")
    source_receipts = [
        {"policy_id": policy.policy_id, "completed": policy.metadata.get("source_completed"),
         "cost_status": policy.metadata.get("wall_cost_status", policy.metadata.get("cost_status", "unknown"))}
        for policy in (parent, child)
    ]
    incomplete_sources = [row.evidence_id for row in workspace.evidence
                          if row.policy_id in {parent_id, child_id}
                          and row.provenance.get("source_completed") is False]
    source_incomplete = any(receipt["completed"] is False for receipt in source_receipts) or bool(incomplete_sources)
    if source_incomplete:
        reasons.append("One or more source run receipts are incomplete; observed rows do not cover the requested pool")
    summary = _finish(aggregate)
    summary["observed_pair_complete"] = summary["complete"]
    receipts_complete = all(receipt["completed"] is True for receipt in source_receipts)
    summary["complete"] = summary["complete"] and receipts_complete and not source_incomplete
    group_summaries = []
    for (task, condition), counts in sorted(grouped.items()):
        group = _finish(counts)
        group["observed_pair_complete"] = group["complete"]
        group["complete"] = group["complete"] and receipts_complete and not source_incomplete
        group_summaries.append({"task": task, "condition": condition, **group})
    return {"schema_version": 1, "parent": parent.to_dict(), "child": child.to_dict(),
            "evidence_kind": parent.evidence_kind, "decision": "UNDECIDED",
            "decision_reasons": reasons,
            "scope": "Observed fixed pool; no iid, confidence, sequential, or deployment guarantee",
            "metric_definition": "q_loss=n10/n, q_gain=n01/n, delta=(n01-n10)/n; n=valid paired episodes",
            "aggregate": summary,
            "groups": group_summaries,
            "technical_errors": error_rows, "unmatched_evidence": unmatched,
            "source_receipts": source_receipts,
            "source_receipt_completeness": "incomplete" if source_incomplete else ("complete" if receipts_complete else "unknown"),
            "incomplete_source_evidence_ids": incomplete_sources,
            "coverage_note": "Observed rows only; receipt completion alone does not verify every protocol-required task/state was exported",
            "historical_costs": cost_summary(workspace, {parent_id, child_id}),
            "uncosted_shared_entries": [entry.cost_id for entry in workspace.costs if entry.policy_id is None]}
