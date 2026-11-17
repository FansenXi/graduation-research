"""CPU-only paired evaluation over independently assessed episode records.

Each row represents one episode. Required identifiers are nonempty, trimmed,
globally scoped strings: ``run_id``, ``episode_id``, ``pair_id``, ``method``,
``case_id``, ``source_group``, ``spatial_layout_id``, ``base_scenario_id``,
``strategy_family``, ``split``, and ``random_stream_id``. ``episode_id`` is
unique even when several episodes share a run. ``case_id`` identifies the
frozen base sample and all role parameters; ``random_stream_id`` identifies a
frozen manifest of *all* initial role and external random streams. Integer,
nonnegative ``role_seed`` and ``external_seed`` are also required. Matching a
pair_id alone does not establish a match.

Both comparisons require a frozen plan. Each planned pair has ``plan_id``,
``plan_evidence_id``, all matching fields, a logical ``ego_role_id``, an
optional ``target_role_id`` (None for a scene without a target pedestrian),
and ``method_config_ids`` mapping method names to frozen configuration IDs.
Each episode supplies its matching ``method_config_id``. Unplanned episodes,
changed parameters, mismatched metadata, duplicate plans and mixed splits
invalidate the comparison.

Each plan freezes ``time_origin='qualified_fork'`` and ``metric_windows``, a
mapping from every applicable metric name to an inclusive ``start_s`` and
``end_s``. ``ego_deadline_s`` is the common end of the safety-completion and
ego-timeout windows, both starting at zero. ``pedestrian_deadline_s`` is the
end of the target completion window, which also starts at zero; use None when
there is no target. Every same-named method has one configuration ID across the
whole plan. Only nonnegative times since the qualified fork are supported;
approach and pre-fork events and full-route safety are not evaluated here.
Protocol-approved early termination as a shorter complete window is not yet
implemented: negative events remain unknown when the frozen window is not
fully observed, even if a caller supplies a terminal-point attestation.

Each arm has an independently verified ``role_binding`` with
``verification_id``, ``verifier_id``, ``evidence_id``, ``independent=True``,
``plan_id``, ``pair_id``, ``episode_id``, ``ego_role_id`` and ``ego_actor_id``;
its ``target_role_id`` matches the plan and ``target_actor_id`` identifies that
episode's target pedestrian, or is None if unavailable/not applicable. The
pair proof references the two bindings in ``role_binding_verification_ids``,
a mapping from episode ID to binding verification ID. An ego binding can be
valid even when the target actor binding or target goal evidence is missing.

``source_group`` names the highest independent source cluster. Spatial layouts
or base scenarios shared between rows must belong to one such cluster; the
caller must also merge any other dependent sources before using this module.
The four grouping identifiers must not cross splits. A comparison operates on
one split at a time so development and held-out estimates cannot be combined.
A frozen random-stream manifest ID cannot span multiple independent source
clusters; different IDs do not by themselves prove independence.

Each episode's ``pair_verifications`` is a list of independent proof records.
Both arms must reference the same proof for these two episode IDs, with fields
``verification_id``, ``verifier_id``, ``independent=True``, ``pair_id``, a
two-element ``episode_ids`` list, ``prefix_verified=True`` and
``actual_control_verified=True``. The verifier checks the recorded common
pre-branch state and delivered inputs, execution and readback on both arms,
including the branch-frame timing contract. The methods may choose identical
controls throughout. A specific-action intervention study needs additional
evidence of an applied difference and is outside this comparison interface.

``outcome.status`` is ``evaluated``, ``censored`` or ``technical_error``.
An independently evaluable outcome has ``independent=True``,
``evaluator_id`` and ``ego_actor_id``. The independently assessed components
below each contain an ``evidence_id`` and a Boolean ``complete``: complete
attests continuous observation over its declared ``observed_from_s`` /
``observed_until_s`` interval. Each component also requires
``time_origin='qualified_fork'`` and ``continuous_observation_verified=True``.
Only actual coverage of a complete frozen window can establish no event.
Every event carries ``time_s``. Goal and timeout records contain their frozen
``deadline_s`` and ``event_time_s`` (None if unobserved). An event within a
window can be positive even when full follow-up is unavailable; an event
outside it is recorded but does not count in that metric.

* ``ego_goal.reached_by_deadline``: the ego reached its goal by its deadline.
* ``ego_timeout.occurred``: the ego deadline elapsed without that goal. This
  is an ego-specific event, not a global episode timeout.
* ``ego_contacts.events``: each ego contact has ``event_id``, ``other_actor_id``
  and ``other_actor_type`` (``pedestrian``, ``vehicle``, ``static``, or
  ``other``). ``other`` means independently identified as non-pedestrian.
* ``ego_violations.events``: each ego violation has ``event_id`` and ``type``;
  ``red_light`` and ``pedestrian_right_of_way`` are the registered safety
  completion exclusions. Other violations are reported separately.
* ``pedestrian_goal`` identifies ``target_role_id`` and ``actor_id`` and has
  ``reached_by_deadline``, ``complete`` and ``evidence_id``. The planned
  target actor must match its per-episode role binding. A plan with no target
  is not applicable; missing target evidence is unknown, not a failure.

Each metric is evaluated separately. An observed positive event is usable even
if its follow-up is censored; an absent event needs complete observation.
Technical interruption is an episode-level event: a ``technical_error`` status
in either outcome or competing record, or a supplied interruption record,
causes both interfaces to use the same interruption gate. ``technical_interruption``
may be supplied on the episode, outcome or competing record; it contains
``independent=True``, ``verifier_id``, ``evidence_id``, ``episode_id``,
``time_origin='qualified_fork'``, ``event_id``, ``time_s``,
``observed_from_s``, ``observed_until_s``,
``continuous_observation_verified=True`` and ``first_interruption_verified=True``.
The interruption observation begins at the qualified fork (zero).
Multiple records must agree on episode, first interruption ID and time. Missing,
conflicting or out-of-scope interruption evidence leaves the metrics unknown;
the declared fault is separately counted. A verified pre-interruption event may
be retained. Negative results require the full registered window to end strictly
before the interruption. If a substantive event and interruption share a time,
an independent ``interruption_order`` binds episode ID, substantive ``event_id``,
``interruption_event_id``, ``time_s`` and Boolean ``event_before_interruption``.
The order proof also declares the same ``time_origin``.
Safety
completion requires the ego goal, no ego timeout, pedestrian contact, red
light violation or registered pedestrian right-of-way violation. Other ego
contacts and violations are reported as separate metrics.
Each metric has its own paired denominator and censoring/exclusion counts.
Only explicit evidence references and verdicts are checked here: this module
does not verify the artifacts, independence, event timing, or physical control.

The complete-pair estimand is the pair-weighted mean of left minus right and
the bootstrap interval only describes the complete-pair scope. Each metric also
reports worst-case bounds for all applicable planned pairs, assigning each
unknown pair difference -1 or +1. A percentile bootstrap resamples entire
planned source clusters, including clusters with no episode records, and
keeps every eligible pair in a sampled cluster. At least
10 contributing clusters and 1,000 requested resamples are required to report
an interval. These are computational minimums, not a coverage guarantee.
Empty bootstrap draws make the interval unavailable, rather than being hidden.

``competing_start_summary`` also takes a frozen, pre-registered list of
planned eligible pairs. Each plan has ``plan_id``, ``plan_evidence_id``,
``pair_id``, ``target_role_id`` and every matching field documented above.
Its denominator includes planned pairs even if an arm never runs or the
realized fork cannot be verified. Both arms' common pair proof must also have
``fork_eligibility_verified=True``, ``fork_eligibility_evidence_id`` and the
matching ``target_role_id``. This is an independent verdict that the actual
fork met the registered eligibility criteria, including a waiting target.

Each arm's ``competing_start`` specifies ``independent=True``, ``evaluator_id``,
``episode_id``, ``time_origin='qualified_fork'``, ``target_role_id``, ``pedestrian_actor_id``,
``ego_actor_id``, ``observed_from_s=0``, ``observed_until_s``, ``status`` (``observed``, ``censored``
or ``technical_error``), ``continuous_observation_verified=True`` and
``observation_evidence_id``, ``start_evidence_id``, ``collision_evidence_id``.
The latter two also substantiate no event through the observation endpoint.
``start_event`` is None or the earliest target-pedestrian start with
``time_s``, ``actor_id``, ``event_id`` and ``evidence_id``. ``collision_event``
is None or the earliest ego contact with any pedestrian, with ``time_s``,
``ego_actor_id``, ``other_actor_id``, ``other_actor_type='pedestrian'``,
``event_id`` and ``evidence_id``. For simultaneous events, an optional
``same_time_order`` mapping with ``first`` (``start`` or ``collision``),
``independent=True``, ``evidence_id``, ``episode_id``, ``start_event_id``,
``collision_event_id`` and ``time_s`` can establish order; otherwise it is
unknown. Event times are seconds since the qualified fork. These verdicts are
consumed, not independently recreated or certified, by this module.
If a technical interruption and the first event have the same timestamp, its
``interruption_order`` is bound to that episode, both event IDs and their time.

When both an ego contact assessment and a competing-event assessment exist,
each declares ``time_origin='qualified_fork'`` and its ``observed_from_s`` /
``observed_until_s`` coverage. Pedestrian contact events also carry ``time_s``.
Overlapping coverage is checked against event ID, time and the other actor;
conflicting or insufficient linkage makes collision-dependent conclusions
unknown. Different windows are judged separately. An outcome with no competing
record may be evaluated using its own independent evidence.

Each arm is classified as start first, collision first, still at risk at the
horizon, interrupted before a first event, censored, missing, unverified, or
an unresolved tie. For either first-event proportion, the lower bound assigns
all unknowns to a different category and the upper bound assigns them all to
that event. Bounds for the two competing events need not be jointly attainable.
They are missing-data bounds, not confidence intervals or survival estimates.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Mapping
import math
import random


_SPLIT_FIELDS = (
    "source_group", "spatial_layout_id", "base_scenario_id", "strategy_family"
)
_IDENTIFIER_FIELDS = (
    "run_id", "episode_id", "pair_id", "method", "case_id", *_SPLIT_FIELDS,
    "split", "random_stream_id",
)
_MATCH_FIELDS = (
    "case_id", "source_group", "spatial_layout_id", "base_scenario_id",
    "strategy_family", "split", "random_stream_id", "role_seed", "external_seed",
)
_SAMPLE_FIELDS = ("case_id", "role_seed", "external_seed", "random_stream_id")
_METRICS = ("safe_completion", "pedestrian_collision", "ego_timeout", "other_contact",
            "red_light_violation", "pedestrian_right_of_way_violation", "other_violation",
            "pedestrian_completion")
_CONTACT_TYPES = frozenset(("pedestrian", "vehicle", "static", "other"))
_SAFETY_VIOLATIONS = frozenset(("red_light", "pedestrian_right_of_way"))
_MIN_CLUSTERS = 10
_MIN_RESAMPLES = 1000


def _identifier(value):
    return isinstance(value, str) and bool(value) and value.strip() == value


def _seed(value):
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def validate_split(rows):
    """Return structured errors for missing grouping IDs, leaks and clusters.

    IDs have global scope across the supplied rows. The result is an empty
    list when no violation is found; it does not establish source independence.
    """
    errors = []
    occurrences = {field: defaultdict(lambda: defaultdict(list)) for field in _SPLIT_FIELDS}
    assignments = {field: defaultdict(lambda: defaultdict(list)) for field in
                   ("spatial_layout_id", "base_scenario_id")}
    for index, row in enumerate(rows):
        if not isinstance(row, Mapping):
            errors.append({"type": "invalid_row", "row": index})
            continue
        for field in ("split", *_SPLIT_FIELDS):
            if not _identifier(row.get(field)):
                errors.append({"type": "invalid_identifier", "row": index, "field": field})
        split = row.get("split")
        source = row.get("source_group")
        for field in _SPLIT_FIELDS:
            value = row.get(field)
            if _identifier(value) and _identifier(split):
                occurrences[field][value][split].append(index)
        for field in assignments:
            value = row.get(field)
            if _identifier(value) and _identifier(source):
                assignments[field][value][source].append(index)

    for field, values in occurrences.items():
        for value, split_rows in sorted(values.items()):
            if len(split_rows) > 1:
                errors.append({"type": "split_leakage", "field": field, "value": value,
                               "splits": sorted(split_rows),
                               "rows": sorted(i for group in split_rows.values() for i in group)})
    for field, values in assignments.items():
        for value, source_rows in sorted(values.items()):
            if len(source_rows) > 1:
                errors.append({"type": "inconsistent_source_group", "field": field,
                               "value": value, "source_groups": sorted(source_rows),
                               "rows": sorted(i for group in source_rows.values() for i in group)})
    return errors


def _plan_inputs(planned_pairs, rows, left, right):
    """Check the frozen plan and every episode before computing any estimate."""
    split_errors = validate_split(planned_pairs + rows)
    errors = []
    plans = {}
    samples = defaultdict(set)
    method_configs = defaultdict(set)
    stream_sources = defaultdict(set)
    fields = ("plan_id", "plan_evidence_id", "pair_id", "ego_role_id",
              *(field for field in _MATCH_FIELDS if field not in ("role_seed", "external_seed")))
    for index, plan in enumerate(planned_pairs):
        if not isinstance(plan, Mapping):
            continue
        for field in fields:
            if not _identifier(plan.get(field)):
                errors.append({"kind": "plan", "row": index, "field": field})
        if "target_role_id" not in plan or (plan["target_role_id"] is not None and
                                            not _identifier(plan["target_role_id"])):
            errors.append({"kind": "plan", "row": index, "field": "target_role_id"})
        if plan.get("target_role_id") is not None and plan.get("target_role_id") == plan.get("ego_role_id"):
            errors.append({"kind": "plan", "row": index, "field": "duplicate_role_id"})
        configs = plan.get("method_config_ids")
        if (not isinstance(configs, Mapping) or left not in configs or right not in configs or
                not all(_identifier(key) and _identifier(value) for key, value in configs.items())):
            errors.append({"kind": "plan", "row": index, "field": "method_config_ids"})
        if isinstance(configs, Mapping):
            for method, configuration in configs.items():
                if _identifier(method) and _identifier(configuration):
                    method_configs[method].add(configuration)
        if plan.get("time_origin") != "qualified_fork":
            errors.append({"kind": "plan", "row": index, "field": "time_origin"})
        windows = plan.get("metric_windows")
        applicable = [metric for metric in _METRICS if metric != "pedestrian_completion"
                      or plan.get("target_role_id") is not None]
        for metric in applicable:
            window = windows.get(metric) if isinstance(windows, Mapping) else None
            if (not isinstance(window, Mapping) or not _valid_time(window.get("start_s")) or
                    not _valid_time(window.get("end_s")) or window["start_s"] > window["end_s"]):
                errors.append({"kind": "plan", "row": index, "field": "metric_windows." + metric})
        ego_deadline = plan.get("ego_deadline_s")
        if not _valid_time(ego_deadline):
            errors.append({"kind": "plan", "row": index, "field": "ego_deadline_s"})
        elif isinstance(windows, Mapping):
            for metric in ("safe_completion", "ego_timeout"):
                window = windows.get(metric)
                if isinstance(window, Mapping) and (window.get("start_s") != 0 or window.get("end_s") != ego_deadline):
                    errors.append({"kind": "plan", "row": index, "field": metric + "_deadline_mismatch"})
        pedestrian_deadline = plan.get("pedestrian_deadline_s")
        if plan.get("target_role_id") is None:
            if pedestrian_deadline is not None:
                errors.append({"kind": "plan", "row": index, "field": "pedestrian_deadline_not_applicable"})
        elif not _valid_time(pedestrian_deadline):
            errors.append({"kind": "plan", "row": index, "field": "pedestrian_deadline_s"})
        elif isinstance(windows, Mapping):
            window = windows.get("pedestrian_completion")
            if isinstance(window, Mapping) and (window.get("start_s") != 0 or window.get("end_s") != pedestrian_deadline):
                errors.append({"kind": "plan", "row": index, "field": "pedestrian_deadline_mismatch"})
        for field in ("role_seed", "external_seed"):
            if not _seed(plan.get(field)):
                errors.append({"kind": "plan", "row": index, "field": field})
        pair_id = plan.get("pair_id")
        if _identifier(plan.get("random_stream_id")) and _identifier(plan.get("source_group")):
            stream_sources[plan["random_stream_id"]].add(plan["source_group"])
        if _identifier(pair_id):
            if pair_id in plans:
                errors.append({"kind": "plan", "row": index, "field": "duplicate_pair_id"})
            plans[pair_id] = plan
            if all(field in plan and (_seed(plan[field]) if field.endswith("_seed")
                                      else _identifier(plan[field])) for field in _SAMPLE_FIELDS):
                samples[tuple(plan[field] for field in _SAMPLE_FIELDS)].add(pair_id)
    for pair_ids in samples.values():
        if len(pair_ids) > 1:
            errors.append({"kind": "plan", "field": "duplicate_sample", "pair_ids": sorted(pair_ids)})
    for method, configurations in sorted(method_configs.items()):
        if len(configurations) > 1:
            errors.append({"kind": "plan", "field": "method_config_changed", "method": method,
                           "configurations": sorted(configurations)})
    for stream_id, sources in sorted(stream_sources.items()):
        if len(sources) > 1:
            errors.append({"kind": "plan", "field": "random_stream_cross_cluster", "value": stream_id,
                           "source_groups": sorted(sources)})
    versions = {(plan.get("plan_id"), plan.get("plan_evidence_id")) for plan in planned_pairs
                if isinstance(plan, Mapping) and _identifier(plan.get("plan_id")) and
                _identifier(plan.get("plan_evidence_id"))}
    if len(versions) > 1:
        errors.append({"kind": "plan", "field": "multiple_plan_versions"})
    for index, row in enumerate(rows):
        if not isinstance(row, Mapping):
            continue
        for field in (*_IDENTIFIER_FIELDS, "method_config_id"):
            if not _identifier(row.get(field)):
                errors.append({"kind": "episode", "row": index, "field": field})
        for field in ("role_seed", "external_seed"):
            if not _seed(row.get(field)):
                errors.append({"kind": "episode", "row": index, "field": field})
        pair_id = row.get("pair_id")
        if not _identifier(pair_id):
            continue
        if pair_id not in plans:
            errors.append({"kind": "episode", "row": index, "field": "unplanned_pair"})
            continue
        plan = plans[pair_id]
        for field in _MATCH_FIELDS:
            if field in plan and field in row and row[field] != plan[field]:
                errors.append({"kind": "episode", "row": index, "field": field,
                               "reason": "plan_metadata_mismatch"})
        configs = plan.get("method_config_ids")
        method = row.get("method")
        if isinstance(configs, Mapping) and _identifier(method):
            if method not in configs:
                errors.append({"kind": "episode", "row": index, "field": "unplanned_method"})
            elif row.get("method_config_id") != configs[method]:
                errors.append({"kind": "episode", "row": index, "field": "method_config_id",
                               "reason": "plan_configuration_mismatch"})
    splits = sorted({item["split"] for item in planned_pairs + rows
                     if isinstance(item, Mapping) and _identifier(item.get("split"))})
    return plans, split_errors, errors, splits


def _role_binding_errors(row, plan, *, target=False):
    binding = row.get("role_binding")
    if not isinstance(binding, Mapping):
        return ["role_binding_missing"]
    errors = []
    for field in ("verification_id", "verifier_id", "evidence_id"):
        if not _identifier(binding.get(field)):
            errors.append("invalid_binding_" + field)
    if binding.get("independent") is not True:
        errors.append("role_binding_not_independent")
    for field, expected in (("plan_id", plan["plan_id"]), ("pair_id", plan["pair_id"]),
                            ("episode_id", row["episode_id"]), ("ego_role_id", plan["ego_role_id"])):
        if binding.get(field) != expected:
            errors.append("binding_" + field + "_mismatch")
    if not _identifier(binding.get("ego_actor_id")):
        errors.append("ego_actor_binding_missing")
    if target:
        if "target_role_id" not in binding or "target_actor_id" not in binding:
            errors.append("target_binding_absence_unverified")
        if binding.get("target_role_id") != plan["target_role_id"]:
            errors.append("target_role_binding_mismatch")
        if (plan["target_role_id"] is not None and
                (not _identifier(binding.get("target_actor_id")) or
                 binding.get("target_actor_id") == binding.get("ego_actor_id"))):
            errors.append("target_actor_binding_missing")
        if plan["target_role_id"] is None and binding.get("target_actor_id") is not None:
            errors.append("unexpected_target_actor")
    return sorted(set(errors))


def _no_target_errors(row, plan):
    """A no-target plan cannot be reconciled with actual target evidence."""
    if plan["target_role_id"] is not None:
        return []
    errors = _role_binding_errors(row, plan, target=True)
    outcome = row.get("outcome")
    if isinstance(outcome, Mapping) and outcome.get("pedestrian_goal") is not None:
        errors.append("unexpected_target_goal")
    if row.get("competing_start") is not None:
        errors.append("unexpected_target_competing_record")
    return sorted(set(errors))


def _proofs(row, pair_id, episodes):
    records = row.get("pair_verifications")
    if not isinstance(records, list):
        return []
    matches = []
    for proof in records:
        if not isinstance(proof, Mapping) or proof.get("pair_id") != pair_id:
            continue
        ids = proof.get("episode_ids")
        if (isinstance(ids, list) and len(ids) == 2 and
                all(_identifier(item) for item in ids) and set(ids) == episodes):
            matches.append(proof)
    return matches


def _proof_errors(left_row, right_row, pair_id, plan):
    episodes = {left_row["episode_id"], right_row["episode_id"]}
    if len(episodes) != 2:
        return ["duplicate_episode_id"]
    left_proofs = _proofs(left_row, pair_id, episodes)
    right_proofs = _proofs(right_row, pair_id, episodes)
    if not left_proofs or not right_proofs:
        return ["pair_proof_missing_or_wrong_scope"]
    if len(left_proofs) != 1 or len(right_proofs) != 1:
        return ["duplicate_pair_proof"]
    a, b = left_proofs[0], right_proofs[0]
    errors = []
    for row in (left_row, right_row):
        errors.extend(_role_binding_errors(row, plan))
        errors.extend(_no_target_errors(row, plan))
    if not errors:
        bindings = {row["episode_id"]: row["role_binding"]["verification_id"]
                    for row in (left_row, right_row)}
        if (a.get("role_binding_verification_ids") != bindings or
                b.get("role_binding_verification_ids") != bindings):
            errors.append("pair_proof_binding_mismatch")
    for field in ("verification_id", "verifier_id"):
        if not _identifier(a.get(field)) or not _identifier(b.get(field)):
            errors.append("pair_proof_invalid_" + field)
        elif a[field] != b[field]:
            errors.append("pair_proof_mismatch")
    for field, reason in (("independent", "pair_proof_not_independent"),
                          ("prefix_verified", "prefix_not_verified"),
                          ("actual_control_verified", "control_not_verified")):
        if a.get(field) is not True or b.get(field) is not True:
            errors.append(reason)
    return sorted(set(errors))


def _valid_time(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value) and value >= 0
    except OverflowError:
        return False


def _episode_interruption(row):
    """Resolve episode-level fault declarations and independently scoped proof."""
    outcome = row.get("outcome")
    competing = row.get("competing_start")
    records = (("episode", row), ("outcome", outcome), ("competing", competing))
    declarations = []
    proofs = []
    for label, record in records:
        if not isinstance(record, Mapping):
            continue
        if record.get("status") == "technical_error":
            declarations.append(label + ".status")
        if record.get("technical_interruption") is not None:
            declarations.append(label + ".technical_interruption")
            proofs.append((label, record["technical_interruption"]))
    if not declarations:
        return {"reported": False, "status": "not_reported", "sources": []}
    result = {"reported": True, "status": "unverified", "sources": sorted(declarations)}
    if not proofs:
        result["reason"] = "interruption_evidence_missing"
        return result
    identities = set()
    for label, proof in proofs:
        if (not isinstance(proof, Mapping) or proof.get("independent") is not True or
                proof.get("continuous_observation_verified") is not True or
                proof.get("first_interruption_verified") is not True or
                not _identifier(proof.get("verifier_id")) or not _identifier(proof.get("evidence_id")) or
                not _identifier(proof.get("event_id")) or proof.get("episode_id") != row.get("episode_id") or
                proof.get("time_origin") != "qualified_fork" or
                not all(_valid_time(proof.get(field)) for field in
                        ("time_s", "observed_from_s", "observed_until_s")) or
                proof["observed_from_s"] != 0 or
                not proof["observed_from_s"] <= proof["time_s"] <= proof["observed_until_s"]):
            result["reason"] = "interruption_evidence_invalid_" + label
            return result
        identities.add((proof["event_id"], proof["time_s"]))
    if len(identities) != 1:
        result.update(status="conflicting", reason="interruption_evidence_conflict")
        return result
    event_id, time_s = next(iter(identities))
    result.update(status="verified", event_id=event_id, time_s=time_s)
    return result


def _same_time_interruption_order(row, interruption, event_time, event_id, order):
    if (not _identifier(event_id) or not isinstance(order, Mapping) or
            order.get("independent") is not True or not _identifier(order.get("evidence_id")) or
            order.get("episode_id") != row.get("episode_id") or
            order.get("time_origin") != "qualified_fork" or
            order.get("event_id") != event_id or
            order.get("interruption_event_id") != interruption["event_id"] or
            not _valid_time(order.get("time_s")) or order["time_s"] != event_time or
            not isinstance(order.get("event_before_interruption"), bool)):
        return None
    return order["event_before_interruption"]


def _conflicting_interruption_orders(row, interruption, event_id):
    """Reject opposing independently bound orders for the same event."""
    records = []
    outcome = row.get("outcome")
    if isinstance(outcome, Mapping):
        for field in ("ego_goal", "ego_timeout", "pedestrian_goal"):
            evidence = outcome.get(field)
            if isinstance(evidence, Mapping) and evidence.get("event_id") == event_id:
                records.append((evidence.get("event_time_s"), evidence.get("interruption_order")))
        for field in ("ego_contacts", "ego_violations"):
            evidence = outcome.get(field)
            events = evidence.get("events") if isinstance(evidence, Mapping) else None
            if isinstance(events, list):
                records.extend((event.get("time_s"), event.get("interruption_order")) for event in events
                               if isinstance(event, Mapping) and event.get("event_id") == event_id)
    observation = row.get("competing_start")
    if isinstance(observation, Mapping):
        for field in ("start_event", "collision_event"):
            event = observation.get(field)
            if isinstance(event, Mapping) and event.get("event_id") == event_id:
                records.append((event.get("time_s"), observation.get("interruption_order")))
    orders = set()
    for event_time, order in records:
        if _valid_time(event_time) and event_time == interruption["time_s"]:
            value = _same_time_interruption_order(row, interruption, event_time, event_id, order)
            if value is not None:
                orders.add(value)
    return len(orders) > 1


def _before_interruption(row, interruption, event_time, event_id, order):
    """Return True/False for verified order, otherwise None."""
    if not interruption["reported"]:
        return True
    if interruption["status"] != "verified":
        return None
    if event_time < interruption["time_s"]:
        return True
    if event_time > interruption["time_s"]:
        return False
    value = _same_time_interruption_order(row, interruption, event_time, event_id, order)
    if value is None or _conflicting_interruption_orders(row, interruption, event_id):
        return None
    return value


def _interruption_report(rows, left, right):
    """Count unique reported fault episodes, including unverified declarations."""
    episodes = defaultdict(list)
    for row in rows:
        if (isinstance(row, Mapping) and row.get("method") in (left, right) and
                _identifier(row.get("episode_id")) and _identifier(row.get("pair_id"))):
            interruption = _episode_interruption(row)
            if interruption["reported"]:
                episodes[(row["method"], row["episode_id"])].append((row["pair_id"], interruption))
    by_method = {method: Counter({"reported": 0, "verified": 0, "unverified": 0, "conflicting": 0})
                 for method in (left, right)}
    details = []
    for (method, episode_id), claims in sorted(episodes.items()):
        statuses = {claim[1]["status"] for claim in claims}
        identities = {(claim[1].get("event_id"), claim[1].get("time_s"))
                      for claim in claims if claim[1]["status"] == "verified"}
        if "conflicting" in statuses or len(identities) > 1:
            status = "conflicting"
        elif "unverified" in statuses:
            status = "unverified"
        else:
            status = "verified"
        by_method[method]["reported"] += 1
        by_method[method][status] += 1
        item = {"method": method, "episode_id": episode_id, "status": status,
                "pair_ids": sorted({claim[0] for claim in claims}),
                "sources": sorted({source for _, claim in claims for source in claim["sources"]}),
                "reasons": sorted({claim["reason"] for _, claim in claims if "reason" in claim})}
        if status == "verified":
            item["event_id"], item["time_s"] = next(iter(identities))
        details.append(item)
    return {"counting_unit": "unique_episode_per_method", "by_method":
            {method: dict(counts) for method, counts in by_method.items()}, "episodes": details}


def _cross_collision_issue(row):
    """Check overlapping claims; None means no conflict or no second claim."""
    if "competing_start" not in row:
        return None
    competing = row.get("competing_start")
    outcome = row.get("outcome")
    contacts = outcome.get("ego_contacts") if isinstance(outcome, Mapping) else None
    if not isinstance(competing, Mapping) or not isinstance(contacts, Mapping):
        return "cross_collision_evidence_missing"
    if competing.get("episode_id") != row.get("episode_id"):
        return "cross_collision_episode_mismatch"
    if (competing.get("time_origin") != "qualified_fork" or
            contacts.get("time_origin") != "qualified_fork" or
            competing.get("independent") is not True or
            competing.get("continuous_observation_verified") is not True or
            not _identifier(competing.get("collision_evidence_id")) or
            not _identifier(contacts.get("evidence_id")) or
            not isinstance(contacts.get("complete"), bool)):
        return "cross_collision_coverage_unverified"
    if (not isinstance(outcome, Mapping) or
            competing.get("ego_actor_id") != outcome.get("ego_actor_id")):
        return "cross_collision_ego_mismatch"
    c_start, c_end = contacts.get("observed_from_s"), contacts.get("observed_until_s")
    s_start, s_end = competing.get("observed_from_s"), competing.get("observed_until_s")
    if (not all(_valid_time(item) for item in (c_start, c_end, s_start, s_end)) or
            c_start > c_end or s_start != 0 or s_start > s_end):
        return "cross_collision_coverage_unverified"
    records = contacts.get("events")
    if not isinstance(records, list) or "collision_event" not in competing:
        return "cross_collision_evidence_missing"
    contact_pedestrians = {}
    for event in records:
        if not isinstance(event, Mapping) or not _identifier(event.get("other_actor_type")):
            return "cross_collision_event_unverified"
        if event["other_actor_type"] != "pedestrian":
            continue
        if (not _identifier(event.get("event_id")) or not _identifier(event.get("other_actor_id")) or
                not _valid_time(event.get("time_s")) or
                not c_start <= event["time_s"] <= c_end or event["event_id"] in contact_pedestrians):
            return "cross_collision_event_unverified"
        contact_pedestrians[event["event_id"]] = event
    event = competing["collision_event"]
    if event is not None:
        if (not isinstance(event, Mapping) or not _identifier(event.get("event_id")) or
                not _identifier(event.get("evidence_id")) or not _identifier(event.get("other_actor_id")) or
                event.get("other_actor_type") != "pedestrian" or
                event.get("ego_actor_id") != competing.get("ego_actor_id") or
                not _valid_time(event.get("time_s")) or not s_start <= event["time_s"] <= s_end):
            return "cross_collision_event_unverified"
        same_id = contact_pedestrians.get(event["event_id"])
        if same_id is not None and (same_id["time_s"] != event["time_s"] or
                                    same_id["other_actor_id"] != event["other_actor_id"]):
            return "cross_collision_event_conflict"
        if c_start <= event["time_s"] <= c_end and same_id is None:
            return ("cross_collision_event_conflict" if contacts["complete"]
                    else "cross_collision_link_unverified")
    for recorded in contact_pedestrians.values():
        if s_start <= recorded["time_s"] <= s_end:
            if event is None or recorded["time_s"] < event["time_s"]:
                return "cross_collision_event_conflict"
            if recorded["time_s"] == event["time_s"] and recorded["event_id"] != event["event_id"]:
                return "cross_collision_link_unverified"
    return None


def _independent_competing_collision(row, plan, interruption):
    """Return a separately verified ego-pedestrian event, if available."""
    observation = row.get("competing_start")
    if (plan["target_role_id"] is None or not isinstance(observation, Mapping) or
            _role_binding_errors(row, plan, target=True) or _cross_collision_issue(row)):
        return None
    binding = row["role_binding"]
    if (observation.get("independent") is not True or
            observation.get("episode_id") != row["episode_id"] or
            not _identifier(observation.get("evaluator_id")) or
            not _identifier(observation.get("observation_evidence_id")) or
            not _identifier(observation.get("collision_evidence_id")) or
            observation.get("continuous_observation_verified") is not True or
            observation.get("time_origin") != "qualified_fork" or
            observation.get("target_role_id") != plan["target_role_id"] or
            observation.get("ego_actor_id") != binding["ego_actor_id"] or
            observation.get("pedestrian_actor_id") != binding["target_actor_id"] or
            observation.get("status") not in ("observed", "censored", "technical_error") or
            observation.get("observed_from_s") != 0 or
            not _valid_time(observation.get("observed_until_s"))):
        return None
    event = observation.get("collision_event")
    if (not isinstance(event, Mapping) or not _identifier(event.get("event_id")) or
            not _identifier(event.get("evidence_id")) or
            not _identifier(event.get("other_actor_id")) or
            event.get("other_actor_type") != "pedestrian" or
            event.get("ego_actor_id") != binding["ego_actor_id"] or
            event.get("other_actor_id") == binding["ego_actor_id"] or
            not _valid_time(event.get("time_s")) or event["time_s"] > observation["observed_until_s"]):
        return None
    if _before_interruption(row, interruption, event["time_s"], event["event_id"],
                            observation.get("interruption_order")) is not True:
        return None
    return event


def _outcome(row, plan):
    """Independently assess each binary metric; retain raw technical status."""
    values = {metric: None for metric in _METRICS}
    problems = {metric: [] for metric in _METRICS}
    outside = []
    interruption = _episode_interruption(row)
    outcome = row.get("outcome")

    def note(metrics, message):
        for metric in metrics:
            problems[metric].append(message)

    if not isinstance(outcome, Mapping):
        note(_METRICS, "outcome_missing")
        return values, "unverifiable", problems, outside
    status = outcome.get("status")
    if status not in ("evaluated", "censored", "technical_error"):
        note(_METRICS, "invalid_outcome_status")
        return values, "unverifiable", problems, outside
    if interruption["reported"] and interruption["status"] != "verified":
        note(_METRICS, interruption["reason"])
        return values, "technical_error", problems, outside
    if outcome.get("independent") is not True or not _identifier(outcome.get("evaluator_id")):
        note(_METRICS, "outcome_evaluator_unverified")
        return values, status if status != "evaluated" else "unverifiable", problems, outside

    def component(field, metrics):
        evidence = outcome.get(field)
        if (not isinstance(evidence, Mapping) or not _identifier(evidence.get("evidence_id")) or
                not isinstance(evidence.get("complete"), bool) or
                not isinstance(evidence.get("continuous_observation_verified"), bool) or
                evidence.get("time_origin") != plan["time_origin"] or
                not _valid_time(evidence.get("observed_from_s")) or
                not _valid_time(evidence.get("observed_until_s")) or
                evidence["observed_from_s"] > evidence["observed_until_s"]):
            note(metrics, "invalid_" + field + "_evidence")
            return None
        if interruption["reported"] and evidence.get("episode_id") != row["episode_id"]:
            note(metrics, field + "_episode_binding_unverified")
            return None
        return evidence

    def covered(evidence, metric):
        window = plan["metric_windows"][metric]
        return (evidence["complete"] and evidence["continuous_observation_verified"] and
                evidence["observed_from_s"] <= window["start_s"] and
                evidence["observed_until_s"] >= window["end_s"] and
                (not interruption["reported"] or window["end_s"] < interruption["time_s"]))

    def boolean(field, value_field, metric, deadline, is_timeout=False):
        metrics = (metric,)
        evidence = component(field, metrics)
        if evidence is None:
            return None
        if (not isinstance(evidence.get(value_field), bool) or
                not _valid_time(evidence.get("deadline_s")) or evidence["deadline_s"] != deadline or
                "event_time_s" not in evidence):
            note(metrics, "invalid_" + field + "_value")
            return None
        event_time = evidence["event_time_s"]
        if event_time is not None and (not _valid_time(event_time) or
                not evidence["observed_from_s"] <= event_time <= evidence["observed_until_s"]):
            note(metrics, field + "_event_time_outside_observation")
            return None
        window = plan["metric_windows"][metric]
        in_window = event_time is not None and window["start_s"] <= event_time <= window["end_s"]
        if event_time is not None and not in_window:
            note(metrics, field + "_event_outside_window")
            outside.append({"metric": metric, "source": field, "event_id": evidence.get("event_id"),
                            "evidence_id": evidence["evidence_id"], "time_s": event_time})
        if evidence[value_field] and (not in_window or (is_timeout and event_time != deadline)):
            note(metrics, field + "_event_time_inconsistent")
            return None
        if not evidence[value_field] and in_window:
            note(metrics, field + "_event_value_conflict")
            return None
        if evidence[value_field]:
            before = _before_interruption(row, interruption, event_time, evidence.get("event_id"),
                                          evidence.get("interruption_order"))
            if before is not True:
                note(metrics, field + ("_after_interruption" if before is False else "_interruption_order_unverified"))
                return None
            return True
        if covered(evidence, metric):
            return False
        note(metrics, "incomplete_" + field)
        return None

    ego_metrics = tuple(metric for metric in _METRICS if metric != "pedestrian_completion")
    binding = row.get("role_binding")
    ego_errors = _role_binding_errors(row, plan)
    if not ego_errors and outcome.get("ego_actor_id") != binding["ego_actor_id"]:
        ego_errors = ["outcome_ego_actor_mismatch"]
    if ego_errors:
        for error in ego_errors:
            note(ego_metrics, error)
        reached = timed_out = hit_pedestrian = other_contact = red_light = right_of_way = other_violation = None
        safe_hit = safe_red = safe_right_of_way = None
    else:
        reached = boolean("ego_goal", "reached_by_deadline", "safe_completion", plan["ego_deadline_s"])
        timed_out = boolean("ego_timeout", "occurred", "ego_timeout", plan["ego_deadline_s"], True)
        if timed_out is None:
            problems["safe_completion"].extend(problems["ego_timeout"])
        if (reached is True and timed_out is True) or (reached is False and timed_out is False):
            reached = timed_out = None
            note(("safe_completion", "ego_timeout"), "conflicting_goal_and_timeout")

        def events(field, metric, predicate, contact_events=False):
            metrics = (metric,)
            evidence = component(field, metrics)
            if evidence is None:
                return None
            records = evidence.get("events")
            if not isinstance(records, list):
                note(metrics, "invalid_" + field + "_events")
                return None
            valid = []
            invalid = False
            event_ids = Counter(event.get("event_id") for event in records
                                if isinstance(event, Mapping) and _identifier(event.get("event_id")))
            for event in records:
                if not isinstance(event, Mapping):
                    invalid = True
                    continue
                event_type = event.get("other_actor_type" if contact_events else "type")
                if not _identifier(event_type) or (contact_events and event_type not in _CONTACT_TYPES):
                    invalid = True
                    continue
                if not predicate(event):
                    continue
                good = (_identifier(event.get("event_id")) and event_ids[event["event_id"]] == 1 and
                        _valid_time(event.get("time_s")) and
                        evidence["observed_from_s"] <= event["time_s"] <= evidence["observed_until_s"])
                if good and contact_events:
                    good = (_identifier(event.get("other_actor_id")) and
                            event.get("other_actor_id") != binding["ego_actor_id"])
                if not good:
                    invalid = True
                    continue
                valid.append(event)
            if invalid:
                note(metrics, "invalid_or_duplicate_" + field + "_event")
                return None
            window = plan["metric_windows"][metric]
            accepted = []
            blocked_in_window = False
            for event in valid:
                before = _before_interruption(row, interruption, event["time_s"], event["event_id"],
                                              event.get("interruption_order"))
                if before is True:
                    accepted.append(event)
                elif window["start_s"] <= event["time_s"] <= window["end_s"]:
                    blocked_in_window = True
                    note(metrics, field + ("_event_after_interruption" if before is False
                                           else "_interruption_order_unverified"))
                if not window["start_s"] <= event["time_s"] <= window["end_s"]:
                    note(metrics, field + "_event_outside_window:" + event["event_id"])
                    outside.append({"metric": metric, "source": field, "event_id": event["event_id"],
                                    "evidence_id": evidence["evidence_id"], "time_s": event["time_s"]})
            if any(window["start_s"] <= event["time_s"] <= window["end_s"] for event in accepted):
                return True
            if blocked_in_window:
                return None
            if covered(evidence, metric):
                return False
            note(metrics, "incomplete_" + field)
            return None

        ped_contact = lambda event: event["other_actor_type"] == "pedestrian"
        other_actor = lambda event: event["other_actor_type"] != "pedestrian"
        red = lambda event: event["type"] == "red_light"
        right_of_way_event = lambda event: event["type"] == "pedestrian_right_of_way"
        other_rule = lambda event: event["type"] not in _SAFETY_VIOLATIONS
        hit_pedestrian = events("ego_contacts", "pedestrian_collision", ped_contact, True)
        safe_hit = events("ego_contacts", "safe_completion", ped_contact, True)
        other_contact = events("ego_contacts", "other_contact", other_actor, True)
        red_light = events("ego_violations", "red_light_violation", red)
        right_of_way = events("ego_violations", "pedestrian_right_of_way_violation", right_of_way_event)
        other_violation = events("ego_violations", "other_violation", other_rule)
        safe_red = events("ego_violations", "safe_completion", red)
        safe_right_of_way = events("ego_violations", "safe_completion", right_of_way_event)

        cross_issue = _cross_collision_issue(row)
        if cross_issue:
            hit_pedestrian = safe_hit = None
            note(("safe_completion", "pedestrian_collision"), cross_issue)
        else:
            competing_collision = _independent_competing_collision(row, plan, interruption)
            if competing_collision is not None:
                for metric in ("pedestrian_collision", "safe_completion"):
                    window = plan["metric_windows"][metric]
                    if window["start_s"] <= competing_collision["time_s"] <= window["end_s"]:
                        if metric == "pedestrian_collision":
                            hit_pedestrian = True
                        else:
                            safe_hit = True
                    else:
                        note((metric,), "competing_collision_event_outside_window:" + competing_collision["event_id"])
                        outside.append({"metric": metric, "source": "competing_start",
                                        "event_id": competing_collision["event_id"],
                                        "evidence_id": competing_collision["evidence_id"],
                                        "time_s": competing_collision["time_s"]})

    if reached is False or timed_out is True or safe_hit is True or safe_red is True or safe_right_of_way is True:
        safe = False
    elif reached is True and timed_out is False and safe_hit is False and safe_red is False and safe_right_of_way is False:
        safe = True
    else:
        safe = None
    values.update(safe_completion=safe, pedestrian_collision=hit_pedestrian, ego_timeout=timed_out,
                  other_contact=other_contact, red_light_violation=red_light,
                  pedestrian_right_of_way_violation=right_of_way, other_violation=other_violation)
    if plan["target_role_id"] is None:
        note(("pedestrian_completion",), "not_applicable")
    else:
        target_errors = _role_binding_errors(row, plan, target=True)
        goal = outcome.get("pedestrian_goal")
        if target_errors:
            for error in target_errors:
                note(("pedestrian_completion",), error)
        elif (not isinstance(goal, Mapping) or goal.get("target_role_id") != plan["target_role_id"] or
              goal.get("actor_id") != binding["target_actor_id"]):
            note(("pedestrian_completion",), "pedestrian_goal_role_mismatch_or_missing")
        else:
            values["pedestrian_completion"] = boolean("pedestrian_goal", "reached_by_deadline", "pedestrian_completion", plan["pedestrian_deadline_s"])
    applicable = [metric for metric in _METRICS if metric != "pedestrian_completion" or plan["target_role_id"] is not None]
    classification = ("technical_error" if interruption["reported"] else
                      "unverifiable" if status == "evaluated" and
                      any(values[metric] is None for metric in applicable) else status)
    return values, classification, problems, outside


def _percentile(sorted_values, probability):
    index = (len(sorted_values) - 1) * probability
    lower = math.floor(index)
    upper = math.ceil(index)
    fraction = index - lower
    return sorted_values[lower] * (1 - fraction) + sorted_values[upper] * fraction


def _metric_report(metric, pairs, groups, exclusions, seed, resamples, planned, not_applicable):
    counts = Counter(reason for item in exclusions for reason in set(item["reasons"]))
    grouped = defaultdict(list)
    for pair in pairs:
        grouped[pair["source_group"]].append(pair)
    n = len(pairs)
    left_events = sum(pair["left"] for pair in pairs)
    right_events = sum(pair["right"] for pair in pairs)
    estimate = (left_events - right_events) / n if n else None
    missing = planned - n
    report = {"metric": metric, "planned_denominator": planned, "paired_denominator": n,
              "not_applicable_pairs": not_applicable, "not_applicable_scope": "planned",
              "planned_not_applicable_pairs": not_applicable, "missing_or_ineligible_pairs": missing,
              "left_events": left_events, "right_events": right_events,
              "left_non_events": n - left_events, "right_non_events": n - right_events,
              "left_rate": left_events / n if n else None,
              "right_rate": right_events / n if n else None,
              "difference": estimate, "estimate_scope": "complete_pairs",
              "interval_scope": "complete_pairs",
              "planned_worst_case_bounds": ([(left_events - right_events - missing) / planned,
                                             (left_events - right_events + missing) / planned]
                                            if planned else None),
              "candidate_clusters": len(groups),
              "contributing_clusters": len(grouped),
              "excluded_pairs": len(exclusions),
              "exclusion_reasons": dict(sorted(counts.items())),
              "exclusion_reason_counts_may_overlap": True,
              "exclusions": exclusions, "confidence_interval_95": None,
              "bootstrap_empty_draws": 0}
    if not planned:
        report["status"] = "not_applicable"
        return report
    if not n:
        report["status"] = "no_eligible_pairs"
        return report
    if len(grouped) < _MIN_CLUSTERS:
        report["status"] = "insufficient_clusters"
        return report
    if resamples < _MIN_RESAMPLES:
        report["status"] = "insufficient_resamples"
        return report

    # Include clusters with no eligible pairs and retain all within-cluster pairs.
    rng = random.Random(seed)
    sizes = [len(grouped[group]) for group in groups]
    differences = [sum(p["left"] - p["right"] for p in grouped[group]) for group in groups]
    samples = []
    empty = 0
    for _ in range(resamples):
        denominator = numerator = 0
        for _ in groups:
            index = rng.randrange(len(groups))
            denominator += sizes[index]
            numerator += differences[index]
        if denominator:
            samples.append(numerator / denominator)
        else:
            empty += 1
    report["bootstrap_empty_draws"] = empty
    if empty:
        report["status"] = "insufficient_bootstrap_support"
        return report
    samples.sort()
    report["confidence_interval_95"] = [_percentile(samples, 0.025),
                                        _percentile(samples, 0.975)]
    report["status"] = "ok"
    return report


def paired_difference(planned_pairs, rows, left, right, seed, resamples):
    """Compare left minus right with a reproducible source-cluster bootstrap.

    The plan defines all pairs and sources, including completely missing pairs.
    The estimate and confidence interval cover complete pairs only. Bounds
    cover all planned pairs applicable to the metric. Invalid plans, unplanned
    records or changed metadata/configuration return an invalid report;
    duplicate episodes, missing arms and unverified outcomes remain explicit.
    """
    if not _identifier(left) or not _identifier(right) or left == right:
        raise ValueError("left and right must be distinct nonempty method IDs")
    if not _seed(seed):
        raise ValueError("seed must be a nonnegative integer")
    if not isinstance(resamples, int) or isinstance(resamples, bool) or resamples <= 0:
        raise ValueError("resamples must be a positive integer")
    planned_pairs, rows = list(planned_pairs), list(rows)
    plans, split_errors, schema_errors, splits = _plan_inputs(planned_pairs, rows, left, right)
    report = {"left": left, "right": right, "direction": "left_minus_right",
              "seed": seed, "resamples": resamples,
              "coverage_scope": "post_fork_only",
              "verified_early_termination_status": "not_implemented",
              "sampling_unit": "source_group",
              "estimand": "complete_pair_weighted_mean_difference",
              "bounds_scope": "all_applicable_planned_pairs",
              "interval_method": "95_percentile_cluster_bootstrap",
              "minimum_contributing_clusters": _MIN_CLUSTERS,
              "minimum_resamples": _MIN_RESAMPLES,
              "episode_technical_interruptions": _interruption_report(rows, left, right),
              "split_errors": split_errors, "schema_errors": schema_errors,
              "metrics": {}}
    if report["split_errors"] or report["schema_errors"]:
        report["status"] = "invalid_input"
        return report
    if len(splits) > 1:
        report["status"] = "multiple_splits"
        report["splits"] = splits
        return report
    report["split"] = splits[0] if splits else None
    if not plans:
        report["status"] = "no_planned_pairs"
        return report
    report["plan_id"] = planned_pairs[0]["plan_id"]
    report["plan_evidence_id"] = planned_pairs[0]["plan_evidence_id"]

    episode_counts = Counter(row["episode_id"] for row in rows)
    selected = [(index, row) for index, row in enumerate(rows) if row["method"] in (left, right)]
    groups = sorted({plan["source_group"] for plan in plans.values()})
    candidate_pairs = {pair_id: {left: [], right: []} for pair_id in plans}
    parsed = {}
    arm_status = {left: Counter(), right: Counter()}
    outcome_issues = []
    outside_events = []
    for index, row in selected:
        candidate_pairs[row["pair_id"]][row["method"]].append(index)
        parsed[index] = _outcome(row, plans[row["pair_id"]])
        arm_status[row["method"]][parsed[index][1]] += 1
        outside_events.extend({"method": row["method"], "pair_id": row["pair_id"],
                               "episode_id": row["episode_id"], **event} for event in parsed[index][3])
        evidence_problems = sorted({problem for problems in parsed[index][2].values()
                                    for problem in problems if problem != "not_applicable"})
        if parsed[index][1] != "evaluated" or evidence_problems:
            issue = {"method": row["method"], "pair_id": row["pair_id"],
                     "episode_id": row["episode_id"], "classification": parsed[index][1],
                     "evidence_problems": evidence_problems}
            outcome = row.get("outcome")
            if isinstance(outcome, Mapping) and isinstance(outcome.get("reason"), str):
                issue["declared_reason"] = outcome["reason"]
            outcome_issues.append(issue)
    report["candidate_pairs"] = len(candidate_pairs)
    report["candidate_clusters"] = len(groups)
    report["arm_outcome_counts"] = {method: dict(sorted(counts.items()))
                                    for method, counts in arm_status.items()}
    report["arm_outcome_issues"] = sorted(
        outcome_issues, key=lambda issue: (issue["method"], issue["pair_id"],
                                           issue["episode_id"], issue["classification"],
                                           tuple(issue["evidence_problems"]),
                                           issue.get("declared_reason", "")))
    report["out_of_window_events"] = sorted(outside_events, key=lambda event: (
        event["method"], event["pair_id"], event["episode_id"], event["metric"],
        event["source"], event["time_s"], event.get("event_id") or ""))
    pedestrian_flow = {method: Counter({"completed": 0, "not_completed": 0, "unknown": 0,
                                        "not_applicable": 0, "planned_not_applicable": 0,
                                        "missing_arm": 0, "duplicate_arm": 0,
                                        "duplicate_episode": 0, "unexpected_target": 0})
                       for method in (left, right)}
    for pair_id, arms in candidate_pairs.items():
        for method in (left, right):
            counts = pedestrian_flow[method]
            no_target = plans[pair_id]["target_role_id"] is None
            if no_target:
                counts["planned_not_applicable"] += 1
            if len(arms[method]) != 1:
                counts["unknown"] += 1
                counts["missing_arm" if not arms[method] else "duplicate_arm"] += 1
            elif episode_counts[rows[arms[method][0]]["episode_id"]] > 1:
                counts["unknown"] += 1
                counts["duplicate_episode"] += 1
            elif no_target:
                if _no_target_errors(rows[arms[method][0]], plans[pair_id]):
                    counts["unknown"] += 1
                    counts["unexpected_target"] += 1
                else:
                    counts["not_applicable"] += 1
            else:
                value = parsed[arms[method][0]][0]["pedestrian_completion"]
                counts["completed" if value is True else "not_completed" if value is False else "unknown"] += 1
    report["pedestrian_completion_by_arm"] = {method: dict(counts) for method, counts in pedestrian_flow.items()}
    report["pedestrian_completion_flow_note"] = (
        "single_arm_assessments; planned_not_applicable includes actual-unknown cases; "
        "unknown includes missing_arm, duplicate_arm, duplicate_episode and unexpected_target; "
        "pairwise estimates additionally require verified pairing")

    eligible = {metric: [] for metric in _METRICS}
    exclusions = {metric: [] for metric in _METRICS}
    for pair_id, arms in sorted(candidate_pairs.items()):
        common_reasons = []
        for method, label in ((left, "left"), (right, "right")):
            if not arms[method]:
                common_reasons.append("missing_" + label)
            elif len(arms[method]) > 1:
                common_reasons.append("duplicate_" + label)
            if any(episode_counts[rows[i]["episode_id"]] > 1 for i in arms[method]):
                common_reasons.append("duplicate_episode_id")
        left_row = rows[arms[left][0]] if len(arms[left]) == 1 else None
        right_row = rows[arms[right][0]] if len(arms[right]) == 1 else None
        if left_row is not None and right_row is not None:
            common_reasons.extend(_proof_errors(left_row, right_row, pair_id, plans[pair_id]))
        for metric in _METRICS:
            if metric == "pedestrian_completion" and plans[pair_id]["target_role_id"] is None:
                continue
            reasons = list(common_reasons)
            for method, label in ((left, "left"), (right, "right")):
                if len(arms[method]) == 1:
                    values, status, problems, _ = parsed[arms[method][0]]
                    if values[metric] is None:
                        reasons.append(label + "_" + status)
                        reasons.extend(label + "_" + problem for problem in problems[metric])
            if reasons:
                item = {"pair_id": pair_id, "reasons": sorted(set(reasons))}
                exclusions[metric].append(item)
            else:
                eligible[metric].append({"pair_id": pair_id,
                                         "source_group": plans[pair_id]["source_group"],
                                         "left": int(parsed[arms[left][0]][0][metric]),
                                         "right": int(parsed[arms[right][0]][0][metric])})
    for metric in _METRICS:
        applicable = [plan for plan in plans.values() if metric != "pedestrian_completion"
                      or plan["target_role_id"] is not None]
        metric_groups = sorted({plan["source_group"] for plan in applicable})
        report["metrics"][metric] = _metric_report(metric, eligible[metric], metric_groups,
                                                   exclusions[metric], seed, resamples,
                                                   len(applicable), len(plans) - len(applicable))
        windows = Counter((plan["metric_windows"][metric]["start_s"],
                           plan["metric_windows"][metric]["end_s"]) for plan in applicable)
        report["metrics"][metric]["planned_windows"] = [
            {"start_s": start, "end_s": end, "planned_pairs": count}
            for (start, end), count in sorted(windows.items())]
    statuses = {value["status"] for value in report["metrics"].values()
                if value["status"] != "not_applicable"}
    if statuses == {"ok"}:
        report["status"] = "ok"
    elif statuses == {"no_eligible_pairs"}:
        report["status"] = "no_eligible_pairs"
    else:
        report["status"] = "intervals_unavailable"
    return report


def start_by_horizon(start_s, observed_until_s, horizon_s):
    """Whether an observed start occurred by the horizon, or None if censored.

    Times are finite, nonnegative seconds on the same clock. A supplied start
    is an observed event and cannot be later than the observation endpoint.
    Invalid values raise ValueError, including booleans and non-finite numbers.
    This low-level observation helper is not an unconditional start-rate
    estimator and does not account for the competing collision event.
    """
    if (not _valid_time(observed_until_s) or not _valid_time(horizon_s) or
            (start_s is not None and not _valid_time(start_s))):
        raise ValueError("times must be finite, nonnegative numbers")
    if start_s is not None and start_s > observed_until_s:
        raise ValueError("start_s must have been observed by observed_until_s")
    if start_s is not None and start_s <= horizon_s:
        return True
    if observed_until_s >= horizon_s:
        return False
    return None


def _fork_eligibility_errors(left_row, right_row, plan):
    pair_id = plan["pair_id"]
    errors = _proof_errors(left_row, right_row, pair_id, plan)
    for row in (left_row, right_row):
        errors.extend(_role_binding_errors(row, plan, target=True))
    if errors:
        return errors
    episodes = {left_row["episode_id"], right_row["episode_id"]}
    a = _proofs(left_row, pair_id, episodes)[0]
    b = _proofs(right_row, pair_id, episodes)[0]
    if (a.get("fork_eligibility_verified") is not True or
            b.get("fork_eligibility_verified") is not True):
        errors.append("fork_eligibility_not_verified")
    if (a.get("target_role_id") != plan["target_role_id"] or
            b.get("target_role_id") != plan["target_role_id"]):
        errors.append("fork_target_role_mismatch")
    evidence_a = a.get("fork_eligibility_evidence_id")
    evidence_b = b.get("fork_eligibility_evidence_id")
    if not _identifier(evidence_a) or not _identifier(evidence_b) or evidence_a != evidence_b:
        errors.append("fork_eligibility_evidence_missing_or_mismatched")
    return errors


def _competing_category(row, plan, horizon_s):
    interruption = _episode_interruption(row)
    if interruption["reported"] and interruption["status"] != "verified":
        return "unverified_observation", interruption["reason"]
    observation = row.get("competing_start")
    if not isinstance(observation, Mapping):
        return "unverified_observation", "observation_missing"
    if (observation.get("independent") is not True or
            observation.get("episode_id") != row["episode_id"] or
            observation.get("continuous_observation_verified") is not True or
            observation.get("time_origin") != "qualified_fork" or
            observation.get("observed_from_s") != 0 or
            observation.get("target_role_id") != plan["target_role_id"] or
            observation.get("status") not in ("observed", "censored", "technical_error")):
        return "unverified_observation", "observation_attestation_invalid"
    for field in ("evaluator_id", "pedestrian_actor_id", "ego_actor_id",
                  "observation_evidence_id", "start_evidence_id", "collision_evidence_id"):
        if not _identifier(observation.get(field)):
            return "unverified_observation", "invalid_" + field
    if observation["pedestrian_actor_id"] == observation["ego_actor_id"]:
        return "unverified_observation", "actor_ids_not_distinct"
    binding = row["role_binding"]
    if (observation["ego_actor_id"] != binding["ego_actor_id"] or
            observation["pedestrian_actor_id"] != binding["target_actor_id"]):
        return "unverified_observation", "observation_actor_binding_mismatch"
    observed_until = observation.get("observed_until_s")
    try:
        start_by_horizon(None, observed_until, horizon_s)
    except ValueError:
        return "unverified_observation", "invalid_observation_time"

    if "start_event" not in observation or "collision_event" not in observation:
        return "unverified_observation", "event_presence_unverified"
    start = observation["start_event"]
    collision = observation["collision_event"]
    if start is not None:
        if (not isinstance(start, Mapping) or not _identifier(start.get("event_id")) or
                not _identifier(start.get("evidence_id")) or
                start.get("actor_id") != observation["pedestrian_actor_id"]):
            return "unverified_observation", "invalid_start_event"
        try:
            start_by_horizon(start.get("time_s"), observed_until, horizon_s)
        except ValueError:
            return "unverified_observation", "invalid_start_time"
        # A present event must carry a time; None means no event only at the outer level.
        if start.get("time_s") is None:
            return "unverified_observation", "invalid_start_time"
    if collision is not None:
        if (not isinstance(collision, Mapping) or not _identifier(collision.get("event_id")) or
                not _identifier(collision.get("evidence_id")) or
                collision.get("ego_actor_id") != observation["ego_actor_id"] or
                not _identifier(collision.get("other_actor_id")) or
                collision.get("other_actor_id") == observation["ego_actor_id"] or
                collision.get("other_actor_type") != "pedestrian"):
            return "unverified_observation", "invalid_pedestrian_collision_event"
        try:
            start_by_horizon(collision.get("time_s"), observed_until, horizon_s)
        except ValueError:
            return "unverified_observation", "invalid_collision_time"
        if collision.get("time_s") is None:
            return "unverified_observation", "invalid_collision_time"
    if start is not None and collision is not None and start["event_id"] == collision["event_id"]:
        return "unverified_observation", "duplicate_start_collision_event_id"

    cross_issue = _cross_collision_issue(row)
    if cross_issue:
        return "unverified_observation", cross_issue

    start_time = start["time_s"] if start is not None else None
    collision_time = collision["time_s"] if collision is not None else None
    start_seen = start_time is not None and start_time <= horizon_s
    collision_seen = collision_time is not None and collision_time <= horizon_s

    def interrupted_before_first():
        if observation["observed_from_s"] <= interruption["time_s"] <= observed_until:
            return "technical_interruption", "interrupted_before_first_event"
        return "unverified_observation", "interruption_observation_coverage_incomplete"

    def resolved(category, event):
        before = _before_interruption(row, interruption, event["time_s"], event["event_id"],
                                      observation.get("interruption_order"))
        if before is True:
            return category, None
        if before is False:
            return interrupted_before_first()
        return "unverified_observation", "interruption_event_order_unverified"

    if start_seen and collision_seen:
        if start_time < collision_time:
            return resolved("start_first", start)
        if collision_time < start_time:
            return resolved("collision_first", collision)
        if (interruption["reported"] and interruption["status"] == "verified" and
                start_time > interruption["time_s"]):
            return interrupted_before_first()
        order = observation.get("same_time_order")
        if (isinstance(order, Mapping) and order.get("independent") is True and
                _identifier(order.get("evidence_id")) and
                order.get("episode_id") == row["episode_id"] and
                order.get("start_event_id") == start["event_id"] and
                order.get("collision_event_id") == collision["event_id"] and
                _valid_time(order.get("time_s")) and order["time_s"] == start_time and
                order.get("first") in ("start", "collision")):
            first = start if order["first"] == "start" else collision
            return resolved(order["first"] + "_first", first)
        return "unresolved_tie", "same_time_order_unverified"
    if start_seen:
        return resolved("start_first", start)
    if collision_seen:
        return resolved("collision_first", collision)
    if interruption["reported"] and interruption["time_s"] <= horizon_s:
        return interrupted_before_first()
    if observed_until >= horizon_s:
        return "at_risk", None
    return "censored", "observation_ended_before_horizon"


def competing_start_summary(planned_pairs, rows, left, right, horizon_s):
    """Summarize competing events, planned denominators, missingness and flow.

    See the module contract for plan, proof, event and timing fields. Malformed
    plan or dataset identifiers invalidate the report. Missing arms and
    unverified observations remain in the planned denominator as unknowns.
    """
    if not _identifier(left) or not _identifier(right) or left == right:
        raise ValueError("left and right must be distinct nonempty method IDs")
    start_by_horizon(None, 0, horizon_s)  # Validate the horizon without assuming observation.
    planned_pairs = list(planned_pairs)
    rows = list(rows)
    plans, split_errors, schema_errors, splits = _plan_inputs(planned_pairs, rows, left, right)
    for index, plan in enumerate(planned_pairs):
        if isinstance(plan, Mapping) and plan.get("target_role_id") is None:
            schema_errors.append({"kind": "plan", "row": index, "field": "target_role_not_applicable"})
    report = {"left": left, "right": right, "horizon_s": horizon_s,
              "coverage_scope": "post_fork_only",
              "verified_early_termination_status": "not_implemented",
              "estimand": "first_event_by_horizon_since_qualified_fork",
              "denominator": "preregistered_planned_eligible_pairs_per_arm",
              "bounds_method": "worst_case_unknown_event_assignment",
              "paired_cluster_difference_status": "not_implemented",
              "episode_technical_interruptions": _interruption_report(rows, left, right),
              "split_errors": split_errors, "schema_errors": schema_errors,
              "arms": {}, "pair_flow": {}, "pairs": []}
    if report["split_errors"] or report["schema_errors"]:
        report["status"] = "invalid_input"
        return report
    if len(splits) > 1:
        report["status"] = "multiple_splits"
        report["splits"] = splits
        return report
    report["split"] = splits[0] if splits else None
    if not plans:
        report["status"] = "no_planned_pairs"
        return report
    report["plan_id"] = planned_pairs[0]["plan_id"]
    report["plan_evidence_id"] = planned_pairs[0]["plan_evidence_id"]

    episode_counts = Counter(row["episode_id"] for row in rows)
    arms = {pair_id: {left: [], right: []} for pair_id in plans}
    for row in rows:
        if row["method"] in (left, right):
            arms[row["pair_id"]][row["method"]].append(row)
    categories = ("start_first", "collision_first", "at_risk", "technical_interruption",
                  "censored", "missing_arm", "duplicate_arm", "unverified_pair",
                  "unverified_observation", "unresolved_tie")
    resolved = frozenset(("start_first", "collision_first", "at_risk"))
    arm_counts = {method: Counter({category: 0 for category in categories})
                  for method in (left, right)}
    recorded_status_counts = {method: Counter() for method in (left, right)}
    flow = Counter({"planned_pairs": len(plans), "both_arms_present": 0,
                    "both_arms_unique": 0, "metadata_matched": 0,
                    "pair_and_fork_verified": 0, "both_events_resolved": 0,
                    "one_event_resolved": 0, "neither_event_resolved": 0})
    for pair_id, plan in sorted(plans.items()):
        pair_arms = arms[pair_id]
        classification = {}
        detail = {"pair_id": pair_id, "source_group": plan["source_group"],
                  "arm_categories": classification, "recorded_arm_status": {}, "reasons": []}
        present = all(pair_arms[method] for method in (left, right))
        unique = all(len(pair_arms[method]) == 1 for method in (left, right))
        if present:
            flow["both_arms_present"] += 1
        if unique:
            flow["both_arms_unique"] += 1
        proof_errors = []
        if unique:
            a, b = pair_arms[left][0], pair_arms[right][0]
            mismatches = [{"method": method, "field": field}
                          for method, row in ((left, a), (right, b)) for field in _MATCH_FIELDS
                          if row[field] != plan[field]]
            if mismatches:
                proof_errors.append("plan_metadata_mismatch")
                detail["mismatched_fields"] = mismatches
            if episode_counts[a["episode_id"]] > 1 or episode_counts[b["episode_id"]] > 1:
                proof_errors.append("duplicate_episode_id")
            if not proof_errors:
                flow["metadata_matched"] += 1
                proof_errors.extend(_fork_eligibility_errors(a, b, plan))
                if not proof_errors:
                    flow["pair_and_fork_verified"] += 1
            detail["reasons"].extend(proof_errors)
        for method in (left, right):
            method_rows = pair_arms[method]
            if not method_rows:
                recorded_status = "missing_arm"
            elif len(method_rows) > 1:
                recorded_status = "duplicate_arm"
            else:
                observation = method_rows[0].get("competing_start")
                recorded_status = (observation.get("status") if isinstance(observation, Mapping)
                                   else None)
                if recorded_status not in ("observed", "censored", "technical_error"):
                    recorded_status = "unknown"
            detail["recorded_arm_status"][method] = recorded_status
            recorded_status_counts[method][recorded_status] += 1
            if not method_rows:
                category, reason = "missing_arm", "missing_episode"
            elif len(method_rows) > 1:
                category, reason = "duplicate_arm", "duplicate_episodes"
            elif not unique or proof_errors:
                category, reason = "unverified_pair", "pair_or_fork_unverified"
            else:
                category, reason = _competing_category(method_rows[0], plan, horizon_s)
            classification[method] = category
            arm_counts[method][category] += 1
            if reason:
                detail["reasons"].append({"method": method, "reason": reason})
        number_resolved = sum(classification[method] in resolved for method in (left, right))
        flow[("neither_event_resolved", "one_event_resolved", "both_events_resolved")
             [number_resolved]] += 1
        report["pairs"].append(detail)

    denominator = len(plans)
    for method in (left, right):
        counts = arm_counts[method]
        unknown = denominator - sum(counts[category] for category in resolved)
        report["arms"][method] = {
            "planned_denominator": denominator,
            "counts": dict(counts),
            "unknown": unknown,
            "start_first_bounds": [counts["start_first"] / denominator,
                                   (counts["start_first"] + unknown) / denominator],
            "collision_first_bounds": [counts["collision_first"] / denominator,
                                       (counts["collision_first"] + unknown) / denominator],
        }
    report["pair_flow"] = dict(flow)
    # Raw reported statuses may overlap with the verified first-event categories;
    # they retain technical-failure information even when a pair cannot qualify.
    report["recorded_observation_status_counts"] = {
        method: dict(sorted(counts.items())) for method, counts in recorded_status_counts.items()}
    report["status"] = ("ok" if all(report["arms"][method]["unknown"] == 0
                                    for method in (left, right)) else "incomplete")
    return report
