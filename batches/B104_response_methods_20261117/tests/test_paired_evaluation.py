"""Synthetic CPU-only tests for provenance, pairing, outcomes and inference."""

import copy
import math
from pathlib import Path
import random
import sys
import unittest


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from paired_evaluation import (
    competing_start_summary, paired_difference, start_by_horizon, validate_split,
)


LEFT = "candidate_response"
RIGHT = "shared_response"
METRICS = ("safe_completion", "pedestrian_collision", "ego_timeout", "other_contact",
           "red_light_violation", "pedestrian_right_of_way_violation", "other_violation",
           "pedestrian_completion")


def assessed(*, goal=True, timeout=False, contacts=(), violations=(), status="evaluated",
             complete=True):
    coverage = {"time_origin": "qualified_fork", "observed_from_s": 0,
                "observed_until_s": 5, "continuous_observation_verified": True,
                "complete": complete}
    contact_events = [{**event, "time_s": event.get("time_s", 1)} for event in contacts]
    violation_events = [{**event, "time_s": event.get("time_s", 2)} for event in violations]
    return {
        "status": status,
        "independent": True,
        "evaluator_id": "independent-evaluator",
        "ego_actor_id": "ego",
        "ego_goal": {**coverage, "complete": complete and (goal or timeout),
                     "reached_by_deadline": goal, "deadline_s": 5,
                     "event_time_s": 1 if goal else None, "evidence_id": "goal"},
        "ego_timeout": {**coverage, "occurred": timeout, "deadline_s": 5,
                        "event_time_s": 5 if timeout else None, "evidence_id": "deadline"},
        "ego_contacts": {**coverage, "events": contact_events, "evidence_id": "contacts"},
        "ego_violations": {**coverage, "events": violation_events, "evidence_id": "violations"},
        "pedestrian_goal": {"target_role_id": "target-role", "actor_id": "ped-1",
                            **coverage, "reached_by_deadline": True, "deadline_s": 5,
                            "event_time_s": 1,
                            "evidence_id": "pedestrian-goal"},
    }


def contact(kind="pedestrian", actor="ped-1"):
    return {"event_id": "contact-1", "other_actor_id": actor, "other_actor_type": kind}


def pair(number, *, cluster=None, left_outcome=None, right_outcome=None):
    cluster = str(number if cluster is None else cluster)
    pair_id = f"pair-{number}"
    left_episode = f"left-{number}"
    right_episode = f"right-{number}"
    proof = {"verification_id": f"proof-{number}", "verifier_id": "independent-verifier",
             "independent": True, "pair_id": pair_id,
             "episode_ids": [left_episode, right_episode], "prefix_verified": True,
             "actual_control_verified": True,
             "role_binding_verification_ids": {left_episode: f"binding-{left_episode}",
                                                right_episode: f"binding-{right_episode}"}}
    common = {"run_id": "batch-run", "pair_id": pair_id, "case_id": f"case-{number}",
              "source_group": f"source-{cluster}", "spatial_layout_id": f"layout-{cluster}",
              "base_scenario_id": f"base-{cluster}", "strategy_family": "family-1",
              "split": "held-out", "random_stream_id": f"streams-{number}",
              "role_seed": 101, "external_seed": 202, "pair_verifications": [proof]}
    result = []
    for method, episode, outcome in ((LEFT, left_episode, left_outcome),
                                     (RIGHT, right_episode, right_outcome)):
        row = copy.deepcopy(common)
        row.update(method=method, episode_id=episode,
                   method_config_id=f"config-{method}",
                   role_binding={"verification_id": f"binding-{episode}",
                                 "verifier_id": "role-verifier", "evidence_id": "role-evidence",
                                 "independent": True, "plan_id": "frozen-plan", "pair_id": pair_id,
                                 "episode_id": episode, "ego_role_id": "ego-role", "ego_actor_id": "ego",
                                 "target_role_id": "target-role", "target_actor_id": "ped-1"},
                   outcome=copy.deepcopy(assessed() if outcome is None else outcome))
        result.append(row)
    return result


def plan_for(row):
    fields = ("pair_id", "case_id", "source_group", "spatial_layout_id", "base_scenario_id",
              "strategy_family", "split", "random_stream_id", "role_seed", "external_seed")
    plan = {field: row[field] for field in fields if field in row}
    plan.update(plan_id="frozen-plan", plan_evidence_id="plan-sha256",
                ego_role_id="ego-role", target_role_id="target-role",
                time_origin="qualified_fork", ego_deadline_s=5, pedestrian_deadline_s=5,
                metric_windows={metric: {"start_s": 0, "end_s": 5} for metric in METRICS},
                method_config_ids={LEFT: f"config-{LEFT}", RIGHT: f"config-{RIGHT}"})
    return plan


def compare(rows, seed=31, resamples=1000, planned_pairs=None):
    if planned_pairs is None:
        plans = {}
        for row in rows:
            if isinstance(row, dict) and isinstance(row.get("pair_id"), str):
                plans.setdefault(row["pair_id"], plan_for(row))
        planned_pairs = list(plans.values())
    return paired_difference(planned_pairs, rows, LEFT, RIGHT, seed, resamples)


def reasons(report, metric="safe_completion"):
    return report["metrics"][metric]["exclusion_reasons"]


def competing_record(*, start=None, collision=None, until=5.0, status="observed"):
    start_event = (None if start is None else
                   {"time_s": start, "actor_id": "ped-1", "event_id": "start",
                    "evidence_id": "start-event-evidence"})
    collision_event = (None if collision is None else
                       {"time_s": collision, "ego_actor_id": "ego", "other_actor_id": "ped-1",
                        "other_actor_type": "pedestrian", "event_id": "collision",
                        "evidence_id": "collision-event-evidence"})
    return {"independent": True, "evaluator_id": "event-evaluator",
            "time_origin": "qualified_fork", "target_role_id": "target-role",
            "pedestrian_actor_id": "ped-1", "ego_actor_id": "ego", "observed_from_s": 0,
            "observed_until_s": until,
            "status": status, "continuous_observation_verified": True,
            "observation_evidence_id": "observation-log", "start_evidence_id": "start-log",
            "collision_evidence_id": "contact-log", "start_event": start_event,
            "collision_event": collision_event}


def attach_interruption(row, time_s, *, event_id="technical-fault"):
    row["technical_interruption"] = {
        "independent": True, "verifier_id": "fault-verifier", "evidence_id": "fault-evidence",
        "episode_id": row["episode_id"], "time_origin": "qualified_fork", "event_id": event_id,
        "time_s": time_s, "observed_from_s": 0, "observed_until_s": max(time_s, 5),
        "continuous_observation_verified": True, "first_interruption_verified": True,
    }
    outcome = row.get("outcome")
    if isinstance(outcome, dict):
        for field in ("ego_goal", "ego_timeout", "ego_contacts", "ego_violations", "pedestrian_goal"):
            if isinstance(outcome.get(field), dict):
                outcome[field]["episode_id"] = row["episode_id"]
    return row


def planned_pair(number, left_record=None, right_record=None):
    rows = pair(number)
    plan = plan_for(rows[0])
    for row, observation in zip(rows, (left_record, right_record)):
        row["pair_verifications"][0].update(fork_eligibility_verified=True,
                                            fork_eligibility_evidence_id="fork-evidence",
                                            target_role_id="target-role")
        row["competing_start"] = copy.deepcopy(observation if observation is not None
                                               else competing_record())
        competing = row["competing_start"]
        competing["episode_id"] = row["episode_id"]
        contacts = row["outcome"]["ego_contacts"]
        contacts.update(time_origin="qualified_fork", observed_from_s=0,
                        observed_until_s=competing["observed_until_s"])
        if competing["collision_event"] is not None:
            event = competing["collision_event"]
            contacts["events"] = [{"event_id": event["event_id"],
                                   "other_actor_id": event["other_actor_id"],
                                   "other_actor_type": "pedestrian", "time_s": event["time_s"]}]
        if competing["status"] == "technical_error":
            attach_interruption(row, competing["observed_until_s"])
    return plan, rows


class SplitTests(unittest.TestCase):
    def test_each_leakage_dimension_is_checked(self):
        for field in ("source_group", "spatial_layout_id", "base_scenario_id",
                      "strategy_family"):
            with self.subTest(field=field):
                first = pair("a")[0]
                second = pair("b")[0]
                second["split"] = "development"
                second["strategy_family"] = "family-2"
                second[field] = first[field]
                errors = validate_split([first, second])
                self.assertTrue(any(e["type"] == "split_leakage" and e["field"] == field
                                    for e in errors), errors)
                self.assertEqual(compare([first, second])["status"], "invalid_input")

    def test_layout_and_base_scenario_must_share_one_source_cluster(self):
        for field in ("spatial_layout_id", "base_scenario_id"):
            with self.subTest(field=field):
                first, second = pair("a")[0], pair("b")[0]
                second[field] = first[field]
                errors = validate_split([first, second])
                self.assertTrue(any(e["type"] == "inconsistent_source_group" and
                                    e["field"] == field for e in errors))

    def test_disjoint_splits_are_valid_but_not_mixed_in_one_estimate(self):
        rows = pair("a") + pair("b")
        for row in rows[2:]:
            row["split"] = "development"
            row["strategy_family"] = "family-2"
        self.assertEqual(validate_split(rows), [])
        self.assertEqual(compare(rows)["status"], "multiple_splits")

    def test_missing_or_malformed_identifiers_fail_closed(self):
        row = pair(1)[0]
        row["source_group"] = ""
        row["role_seed"] = True
        report = compare([row, {"split": "held-out"}, None])
        self.assertEqual(report["status"], "invalid_input")
        self.assertTrue(any(e.get("field") == "source_group" for e in report["split_errors"]))
        self.assertTrue(any(e.get("field") == "role_seed" for e in report["schema_errors"]))
        self.assertTrue(any(e["type"] == "invalid_row" for e in report["split_errors"]))


class PairingTests(unittest.TestCase):
    def test_method_configuration_cannot_vary_across_ten_planned_clusters(self):
        records = [pair(f"configuration-{i}") for i in range(10)]
        plans = [plan_for(pair_rows[0]) for pair_rows in records]
        plans[-1]["method_config_ids"][LEFT] = "other-config"
        records[-1][0]["method_config_id"] = "other-config"
        report = compare(sum(records, []), planned_pairs=plans)
        self.assertEqual(report["status"], "invalid_input")
        self.assertTrue(any(error.get("field") == "method_config_changed" and
                            error.get("method") == LEFT for error in report["schema_errors"]))

    def test_same_random_stream_cannot_be_counted_in_two_independent_clusters(self):
        first, second = pair("stream-a"), pair("stream-b")
        plans = [plan_for(first[0]), plan_for(second[0])]
        plans[1]["random_stream_id"] = plans[0]["random_stream_id"]
        for row in second:
            row["random_stream_id"] = plans[0]["random_stream_id"]
        report = compare(first + second, planned_pairs=plans)
        self.assertEqual(report["status"], "invalid_input")
        self.assertTrue(any(error.get("field") == "random_stream_cross_cluster" for error in report["schema_errors"]))

    def test_plan_includes_completely_missing_pair_and_worst_case_bounds(self):
        rows = pair("known", left_outcome=assessed(),
                    right_outcome=assessed(goal=False, contacts=[contact()]))
        missing_left = pair("one")[1:]
        unobserved = pair("none")
        plans = [plan_for(rows[0]), plan_for(missing_left[0]), plan_for(unobserved[0])]
        report = compare(rows + missing_left, planned_pairs=plans)
        metric = report["metrics"]["safe_completion"]
        self.assertEqual(report["candidate_pairs"], 3)
        self.assertEqual(report["candidate_clusters"], 3)
        self.assertEqual(metric["planned_denominator"], 3)
        self.assertEqual(metric["paired_denominator"], 1)
        self.assertEqual(metric["difference"], 1.0)
        self.assertEqual(metric["estimate_scope"], "complete_pairs")
        self.assertEqual(metric["interval_scope"], "complete_pairs")
        self.assertEqual(metric["planned_worst_case_bounds"], [-1 / 3, 1.0])
        self.assertEqual(metric["exclusion_reasons"]["missing_left"], 2)
        self.assertEqual(metric["exclusion_reasons"]["missing_right"], 1)

    def test_plan_and_method_parameters_are_checked_before_any_estimate(self):
        rows = pair("first")
        plan = plan_for(rows[0])
        rows[1]["method_config_id"] = "different-frozen-config"
        report = compare(rows, planned_pairs=[plan])
        self.assertEqual(report["status"], "invalid_input")
        self.assertTrue(any(e.get("reason") == "plan_configuration_mismatch" for e in report["schema_errors"]))
        report = compare(rows + pair("unplanned"), planned_pairs=[plan])
        self.assertEqual(report["status"], "invalid_input")
        self.assertTrue(any(e.get("field") == "unplanned_pair" for e in report["schema_errors"]))

    def test_matching_proof_allows_identical_actions(self):
        report = compare(pair(1))
        metric = report["metrics"]["safe_completion"]
        self.assertEqual(metric["paired_denominator"], 1)
        self.assertEqual(metric["difference"], 0)
        self.assertEqual(metric["status"], "insufficient_clusters")
        self.assertIsNone(metric["confidence_interval_95"])

    def test_pair_metadata_mismatches_are_never_joined(self):
        for field, bad_value in (("case_id", "different-case"),
                                 ("random_stream_id", "different-streams"),
                                 ("role_seed", 103), ("external_seed", 203)):
            with self.subTest(field=field):
                rows = pair(1)
                rows[1][field] = bad_value
                report = compare(rows)
                self.assertEqual(report["status"], "invalid_input")
                self.assertTrue(any(e.get("field") == field and e.get("reason") ==
                                    "plan_metadata_mismatch" for e in report["schema_errors"]))

    def test_duplicates_and_missing_arm_are_reported(self):
        duplicated = pair("dup")
        duplicated.append(copy.deepcopy(duplicated[0]))
        missing = pair("missing")[:1]
        report = compare(duplicated + missing)
        self.assertEqual(report["candidate_pairs"], 2)
        self.assertEqual(reasons(report)["duplicate_left"], 1)
        self.assertEqual(reasons(report)["duplicate_episode_id"], 1)
        self.assertEqual(reasons(report)["missing_right"], 1)

    def test_duplicate_episode_across_other_pairs_is_rejected(self):
        rows = pair("a") + pair("b")
        rows[2]["episode_id"] = rows[0]["episode_id"]
        report = compare(rows)
        self.assertEqual(reasons(report)["duplicate_episode_id"], 2)

    def test_same_frozen_sample_cannot_be_counted_as_two_pairs(self):
        rows = pair("a") + pair("b")
        for row in rows[2:]:
            for field in ("case_id", "role_seed", "external_seed", "random_stream_id"):
                row[field] = rows[0][field]
        report = compare(rows)
        self.assertEqual(report["status"], "invalid_input")
        self.assertTrue(any(error.get("field") == "duplicate_sample" for error in report["schema_errors"]))

    def test_verification_is_independent_scoped_and_covers_prefix_and_control(self):
        for field, value, reason in (("prefix_verified", False, "prefix_not_verified"),
                                     ("actual_control_verified", False, "control_not_verified"),
                                     ("independent", False, "pair_proof_not_independent"),
                                     ("verification_id", "different", "pair_proof_mismatch")):
            with self.subTest(field=field):
                rows = pair(1)
                rows[1]["pair_verifications"][0][field] = value
                report = compare(rows)
                self.assertIn(reason, reasons(report))
                self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 0)
        rows = pair(2)
        rows[1]["pair_verifications"][0]["episode_ids"] = ["left-2", "elsewhere"]
        self.assertIn("pair_proof_missing_or_wrong_scope", reasons(compare(rows)))

    def test_invalid_call_arguments_raise(self):
        for left, right, seed, samples in ((LEFT, LEFT, 0, 1000), (LEFT, RIGHT, -1, 1000),
                                           (LEFT, RIGHT, True, 1000), (LEFT, RIGHT, 0, 0),
                                           (LEFT, RIGHT, 0, True)):
            with self.subTest(left=left, right=right, seed=seed, samples=samples):
                with self.assertRaises(ValueError):
                    paired_difference([], [], left, right, seed, samples)


class OutcomeTests(unittest.TestCase):
    def test_outcome_event_must_be_within_actual_observation(self):
        rows = pair("impossible-event")
        rows[0]["outcome"]["ego_contacts"]["events"] = [{**contact(), "time_s": 10}]
        report = compare(rows)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 0)
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 0)
        self.assertEqual(report["metrics"]["ego_timeout"]["paired_denominator"], 1)
        self.assertEqual(report["metrics"]["pedestrian_completion"]["paired_denominator"], 1)

    def test_invalid_unrelated_contact_does_not_change_pedestrian_collision(self):
        rows = pair("unrelated-contact")
        rows[0]["outcome"]["ego_contacts"]["events"] = [
            {**contact("vehicle", "other-vehicle"), "time_s": 10}]
        report = compare(rows)
        self.assertEqual(report["metrics"]["other_contact"]["paired_denominator"], 0)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 1)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["left_events"], 0)
        self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 1)

    def test_window_boundaries_and_documented_outside_events(self):
        for event_time in (0, 5):
            with self.subTest(event_time=event_time):
                rows = pair(f"boundary-{event_time}")
                rows[0]["outcome"]["ego_contacts"]["events"] = [{**contact(), "time_s": event_time}]
                report = compare(rows)
                self.assertEqual(report["metrics"]["pedestrian_collision"]["left_events"], 1)
                self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 0)
        rows = pair("outside-window")
        contacts = rows[0]["outcome"]["ego_contacts"]
        contacts["observed_until_s"] = 10
        contacts["events"] = [{**contact(), "time_s": 6}]
        report = compare(rows)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["left_events"], 0)
        self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 1)
        self.assertTrue(any("ego_contacts_event_outside_window:contact-1" in issue["evidence_problems"]
                            for issue in report["arm_outcome_issues"]))
        self.assertTrue(any(event["metric"] == "pedestrian_collision" and
                            event["event_id"] == "contact-1" and event["time_s"] == 6 and
                            event["evidence_id"] == "contacts" for event in report["out_of_window_events"]))
        self.assertEqual(report["coverage_scope"], "post_fork_only")

    def test_confirmed_positive_in_partial_coverage_still_counts(self):
        rows = pair("partial-positive")
        contacts = rows[0]["outcome"]["ego_contacts"]
        contacts.update(observed_from_s=1, observed_until_s=2, complete=False,
                        events=[{**contact(), "time_s": 1.5}])
        report = compare(rows)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["left_events"], 1)
        self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 0)
        self.assertEqual(report["metrics"]["other_contact"]["paired_denominator"], 0)

    def test_missing_or_mismatched_deadline_is_not_used(self):
        rows = pair("deadline")
        plan = plan_for(rows[0])
        plan.pop("ego_deadline_s")
        self.assertEqual(compare(rows, planned_pairs=[plan])["status"], "invalid_input")
        rows[0]["outcome"]["ego_goal"].pop("deadline_s")
        rows[0]["outcome"]["ego_timeout"]["deadline_s"] = 6
        rows[0]["outcome"]["pedestrian_goal"]["deadline_s"] = 6
        report = compare(rows)
        for metric in ("safe_completion", "ego_timeout", "pedestrian_completion"):
            self.assertEqual(report["metrics"][metric]["paired_denominator"], 0)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 1)

    def test_safety_uses_its_own_window_instead_of_shorter_component_windows(self):
        rows = pair("long-safety")
        plan = plan_for(rows[0])
        plan["ego_deadline_s"] = 30
        for metric in ("safe_completion", "ego_timeout"):
            plan["metric_windows"][metric] = {"start_s": 0, "end_s": 30}
        for metric in ("pedestrian_collision", "red_light_violation",
                       "pedestrian_right_of_way_violation"):
            plan["metric_windows"][metric] = {"start_s": 10, "end_s": 20}
        for row in rows:
            outcome = row["outcome"]
            for field in ("ego_goal", "ego_timeout", "ego_contacts", "ego_violations"):
                outcome[field]["observed_until_s"] = 30
            outcome["ego_goal"]["deadline_s"] = outcome["ego_timeout"]["deadline_s"] = 30
        rows[0]["outcome"]["ego_contacts"]["events"] = [{**contact(), "time_s": 5}]
        report = compare(rows, planned_pairs=[plan])
        self.assertEqual(report["metrics"]["pedestrian_collision"]["left_events"], 0)
        self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 0)
        rows[0]["outcome"]["ego_contacts"].update(events=[], observed_from_s=10, observed_until_s=20)
        report = compare(rows, planned_pairs=[plan])
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 1)
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 0)

    def test_no_target_plan_requires_actual_no_target_binding(self):
        rows = pair("contradictory-target")
        plan = plan_for(rows[0])
        plan.update(target_role_id=None, pedestrian_deadline_s=None)
        report = compare(rows, planned_pairs=[plan])
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 0)
        self.assertIn("unexpected_target_actor", reasons(report))
        self.assertEqual(report["pedestrian_completion_by_arm"][LEFT]["planned_not_applicable"], 1)
        self.assertEqual(report["pedestrian_completion_by_arm"][LEFT]["unknown"], 1)
        self.assertEqual(report["pedestrian_completion_by_arm"][LEFT]["not_applicable"], 0)
        self.assertEqual(report["metrics"]["pedestrian_completion"]["planned_not_applicable_pairs"], 1)
        self.assertEqual(report["metrics"]["pedestrian_completion"]["not_applicable_scope"], "planned")

        for arm in rows:
            arm["role_binding"].update(target_role_id=None, target_actor_id=None)
        report = compare(rows, planned_pairs=[plan])
        self.assertIn("unexpected_target_goal", reasons(report))

        row = rows[0]
        row["role_binding"].update(target_role_id=None, target_actor_id=None)
        row["outcome"].pop("pedestrian_goal")
        report = compare([row], planned_pairs=[plan])
        self.assertEqual(report["pedestrian_completion_by_arm"][LEFT]["not_applicable"], 1)
        self.assertEqual(report["pedestrian_completion_by_arm"][RIGHT]["planned_not_applicable"], 1)
        self.assertEqual(report["pedestrian_completion_by_arm"][RIGHT]["unknown"], 1)
        self.assertEqual(report["pedestrian_completion_by_arm"][RIGHT]["missing_arm"], 1)

        other = pair("missing-target-binding")
        other_plan = plan_for(other[0])
        other_plan.update(target_role_id=None, pedestrian_deadline_s=None)
        for arm in other:
            arm["role_binding"].update(target_role_id=None, target_actor_id=None)
            arm["outcome"].pop("pedestrian_goal")
        other[0]["role_binding"].pop("target_actor_id")
        report = compare(other, planned_pairs=[other_plan])
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 0)
        self.assertIn("target_binding_absence_unverified", reasons(report))

    def test_verified_early_termination_remains_unimplemented_and_unknown(self):
        rows = pair("early-terminated")
        rows[0]["outcome"]["ego_contacts"]["observed_until_s"] = 2
        rows[0]["outcome"]["legitimate_termination"] = {
            "independent": True, "evidence_id": "terminal-proof", "time_s": 2,
            "episode_id": rows[0]["episode_id"], "reason": "protocol_goal"}
        report = compare(rows)
        self.assertEqual(report["verified_early_termination_status"], "not_implemented")
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 0)
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 0)

    def test_incompatible_goal_and_timeout_do_not_form_a_known_outcome(self):
        rows = pair("contradictory-deadline")
        rows[0]["outcome"]["ego_goal"].update(reached_by_deadline=False,
                                              event_time_s=None, complete=True)
        report = compare(rows)
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 0)
        self.assertEqual(report["metrics"]["ego_timeout"]["paired_denominator"], 0)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 1)

    def test_positive_collision_before_technical_error_survives_missing_goal(self):
        interrupted = assessed(goal=False, contacts=[contact()], status="technical_error", complete=False)
        interrupted.pop("ego_goal")
        interrupted["ego_contacts"].update(verified_before_interruption=True,
                                           interruption_order_evidence_id="timing-proof")
        rows = pair("technical-hit", left_outcome=interrupted)
        attach_interruption(rows[0], 2)
        report = compare(rows)
        human = report["metrics"]["pedestrian_collision"]
        self.assertEqual((human["paired_denominator"], human["left_events"]), (1, 1))
        self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 0)
        self.assertEqual(report["metrics"]["ego_timeout"]["paired_denominator"], 0)
        self.assertEqual(report["arm_outcome_counts"][LEFT]["technical_error"], 1)

        rows[0].pop("technical_interruption")
        without_order = compare(rows)
        self.assertEqual(without_order["metrics"]["pedestrian_collision"]["paired_denominator"], 0)

    def test_incomplete_contact_coverage_cannot_establish_no_collision(self):
        truncated = assessed(goal=True, contacts=[], status="censored", complete=False)
        report = compare(pair("early", left_outcome=truncated))
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 0)
        self.assertIn("left_incomplete_ego_contacts", reasons(report, "pedestrian_collision"))

    def test_pedestrian_completion_has_its_own_identity_and_applicability(self):
        rows = pair("target")
        rows[0]["outcome"].pop("pedestrian_goal")
        report = compare(rows)
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 1)
        self.assertEqual(report["metrics"]["pedestrian_completion"]["paired_denominator"], 0)
        self.assertEqual(report["pedestrian_completion_by_arm"][LEFT]["unknown"], 1)
        self.assertEqual(report["pedestrian_completion_by_arm"][RIGHT]["completed"], 1)

        rows = pair("no-target")
        plan = plan_for(rows[0])
        plan["target_role_id"] = None
        plan["pedestrian_deadline_s"] = None
        for row in rows:
            row["role_binding"]["target_role_id"] = None
            row["role_binding"]["target_actor_id"] = None
            row["outcome"].pop("pedestrian_goal")
        report = compare(rows, planned_pairs=[plan])
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 1)
        self.assertEqual(report["metrics"]["pedestrian_completion"]["status"], "not_applicable")
        self.assertEqual(report["metrics"]["pedestrian_completion"]["not_applicable_pairs"], 1)
        self.assertEqual(report["pedestrian_completion_by_arm"][LEFT]["not_applicable"], 1)

    def test_target_binding_missing_affects_target_not_ego_metrics(self):
        rows = pair("missing-target-binding")
        rows[0]["role_binding"]["target_actor_id"] = None
        report = compare(rows)
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 1)
        self.assertEqual(report["metrics"]["pedestrian_completion"]["paired_denominator"], 0)
        self.assertIn("left_target_actor_binding_missing", reasons(report, "pedestrian_completion"))

    def test_ego_role_binding_conflicts_are_not_accepted_as_pair_evidence(self):
        rows = pair("bad-binding")
        rows[0]["role_binding"]["episode_id"] = "different-episode"
        report = compare(rows)
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 0)
        self.assertIn("binding_episode_id_mismatch", reasons(report))

    def test_technical_error_missing_and_censored_are_separate(self):
        rows = pair("ok")
        technical = pair("technical")
        technical[0]["outcome"] = {"status": "technical_error", "reason": "sensor failure"}
        censored = pair("censored")
        censored[0]["outcome"] = {"status": "censored", "reason": "early stop"}
        missing = pair("missing")[:1]
        report = compare(rows + technical + censored + missing)
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 1)
        self.assertEqual(report["arm_outcome_counts"][LEFT]["technical_error"], 1)
        self.assertEqual(report["arm_outcome_counts"][LEFT]["censored"], 1)
        for reason in ("left_technical_error", "left_censored", "missing_right"):
            self.assertEqual(reasons(report)[reason], 1)
        self.assertTrue(any(issue.get("declared_reason") == "sensor failure" for issue in
                            report["arm_outcome_issues"]))

    def test_censored_known_collision_is_counted_but_unknown_timeout_is_not(self):
        collision = assessed(goal=False, contacts=[contact()], status="censored", complete=False)
        rows = pair("partial", left_outcome=collision)
        report = compare(rows)
        safety = report["metrics"]["safe_completion"]
        human = report["metrics"]["pedestrian_collision"]
        timeout = report["metrics"]["ego_timeout"]
        self.assertEqual((safety["paired_denominator"], safety["left_events"]), (1, 0))
        self.assertEqual((human["paired_denominator"], human["left_events"]), (1, 1))
        self.assertEqual(timeout["paired_denominator"], 0)
        self.assertEqual(timeout["exclusion_reasons"]["left_censored"], 1)

    def test_global_timeout_and_non_pedestrian_contact_are_not_relabelled(self):
        static_contact = assessed(goal=True, contacts=[contact("static", "barrier")],
                                  violations=[{"event_id": "other-v", "type": "speeding"}])
        rows = pair(1, left_outcome=static_contact)
        rows[1]["outcome"]["global_timeout"] = True
        report = compare(rows)
        self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 1)
        self.assertEqual(report["metrics"]["safe_completion"]["right_events"], 1)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["left_events"], 0)
        self.assertEqual(report["metrics"]["other_contact"]["left_events"], 1)
        self.assertEqual(report["metrics"]["other_violation"]["left_events"], 1)
        self.assertEqual(report["metrics"]["ego_timeout"]["right_events"], 0)

    def test_per_role_events_are_required_and_conflicts_fail_closed(self):
        mutations = (
            (lambda o: o.pop("ego_goal"), ("safe_completion",), ("pedestrian_collision", "ego_timeout")),
            (lambda o: o["ego_contacts"].update(events=[{"other_actor_type": "pedestrian"}]),
             ("safe_completion", "pedestrian_collision"), ("ego_timeout", "pedestrian_completion")),
            (lambda o: o["ego_contacts"].update(events=[contact("unknown")]),
             ("safe_completion", "pedestrian_collision"), ("ego_timeout", "pedestrian_completion")),
            (lambda o: o["ego_contacts"].update(events=[contact(["pedestrian"])]),
             ("safe_completion", "pedestrian_collision"), ("ego_timeout", "pedestrian_completion")),
            (lambda o: o["ego_contacts"].update(events=[contact("vehicle", "ego")]),
             ("other_contact",), ("safe_completion", "pedestrian_collision", "ego_timeout")),
            (lambda o: o["ego_violations"].pop("evidence_id"),
             ("safe_completion", "red_light_violation"), ("ego_timeout", "pedestrian_completion")),
            (lambda o: o["ego_timeout"].update(occurred=True),
             ("safe_completion", "ego_timeout"), ("pedestrian_collision", "pedestrian_completion")),
            (lambda o: o.update(independent=False),
             ("safe_completion", "pedestrian_collision", "pedestrian_completion"), ()),
        )
        for mutation, unknown, known in mutations:
            with self.subTest(mutation=mutation):
                rows = pair(1)
                mutation(rows[0]["outcome"])
                report = compare(rows)
                for metric in unknown:
                    self.assertEqual(report["metrics"][metric]["paired_denominator"], 0)
                for metric in known:
                    self.assertEqual(report["metrics"][metric]["paired_denominator"], 1)
                self.assertEqual(report["arm_outcome_counts"][LEFT]["unverifiable"], 1)

    def test_ego_timeout_and_violation_are_failures_with_independent_evidence(self):
        timed_out = assessed(goal=False, timeout=True)
        violation = assessed(violations=[{"event_id": "v1", "type": "red_light"}])
        report = compare(pair("timeout", left_outcome=timed_out) +
                         pair("violation", left_outcome=violation))
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 2)
        self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 0)
        self.assertEqual(report["metrics"]["ego_timeout"]["left_events"], 1)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["left_events"], 0)

    def test_registered_pedestrian_right_of_way_violation_precludes_safety_completion(self):
        violation = assessed(violations=[{"event_id": "right-of-way", "type": "pedestrian_right_of_way"}])
        report = compare(pair("ped-right", left_outcome=violation))
        self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 0)
        self.assertEqual(report["metrics"]["pedestrian_right_of_way_violation"]["left_events"], 1)


class BootstrapTests(unittest.TestCase):
    def test_resamples_clusters_with_all_pairs_and_excluded_clusters(self):
        rows = []
        # One source has ten successes; nine have one failure each.
        for j in range(10):
            rows.extend(pair(f"large-{j}", cluster="00", right_outcome=assessed(
                goal=False, contacts=[contact()])))
        for j in range(1, 10):
            rows.extend(pair(f"small-{j}", cluster=f"{j:02d}", left_outcome=assessed(
                goal=False, contacts=[contact()])))
        rows.extend(pair("missing", cluster="10")[:1])
        plans = {row["pair_id"]: plan_for(row) for row in rows}
        both_missing = pair("both-missing", cluster="11")
        plans[both_missing[0]["pair_id"]] = plan_for(both_missing[0])
        plans = list(plans.values())
        seed, n_resamples = 123, 1200
        report = compare(rows, seed=seed, resamples=n_resamples, planned_pairs=plans)
        metric = report["metrics"]["safe_completion"]
        self.assertEqual(metric["paired_denominator"], 19)
        self.assertEqual(metric["candidate_clusters"], 12)
        self.assertEqual(metric["contributing_clusters"], 10)
        self.assertAlmostEqual(metric["difference"], 1 / 19)
        self.assertEqual(metric["status"], "ok")
        self.assertEqual(metric["exclusion_reasons"]["missing_left"], 1)
        self.assertEqual(metric["exclusion_reasons"]["missing_right"], 2)

        rng = random.Random(seed)
        sizes = [10] + [1] * 9 + [0, 0]
        sums = [10] + [-1] * 9 + [0, 0]
        values = []
        for _ in range(n_resamples):
            draw = [rng.randrange(len(sizes)) for _ in sizes]
            values.append(sum(sums[i] for i in draw) / sum(sizes[i] for i in draw))
        values.sort()

        def percentile(p):
            index = (len(values) - 1) * p
            lo, hi = math.floor(index), math.ceil(index)
            return values[lo] * (hi - index) + values[hi] * (index - lo) if lo != hi else values[lo]

        self.assertEqual(metric["confidence_interval_95"], [percentile(0.025), percentile(0.975)])
        self.assertEqual(report, compare(list(reversed(rows)), seed=seed, resamples=n_resamples,
                                         planned_pairs=plans))
        self.assertEqual(report, compare(rows, seed=seed, resamples=n_resamples, planned_pairs=plans))

    def test_insufficient_clusters_or_resamples_do_not_produce_intervals(self):
        rows = sum((pair(i) for i in range(10)), [])
        low_clusters = compare(rows[:-2])["metrics"]["safe_completion"]
        low_resamples = compare(rows, resamples=999)["metrics"]["safe_completion"]
        self.assertEqual(low_clusters["status"], "insufficient_clusters")
        self.assertEqual(low_resamples["status"], "insufficient_resamples")
        self.assertIsNone(low_clusters["confidence_interval_95"])
        self.assertIsNone(low_resamples["confidence_interval_95"])

    def test_empty_cluster_draw_is_reported_without_a_fabricated_interval(self):
        rows = []
        for i in range(100):
            records = pair(f"case-{i}", cluster=f"{i:03d}")
            rows.extend(records if i < 10 else records[:1])
        metric = compare(rows, seed=33)["metrics"]["safe_completion"]
        self.assertEqual(metric["contributing_clusters"], 10)
        self.assertEqual(metric["candidate_clusters"], 100)
        self.assertEqual(metric["status"], "insufficient_bootstrap_support")
        self.assertGreater(metric["bootstrap_empty_draws"], 0)
        self.assertIsNone(metric["confidence_interval_95"])


class HorizonTests(unittest.TestCase):
    def test_observed_start_precedes_censoring_and_horizon(self):
        self.assertIs(start_by_horizon(2.0, 2.1, 5.0), True)
        self.assertIs(start_by_horizon(5.0, 5.0, 5.0), True)
        self.assertIs(start_by_horizon(0.0, 0.0, 0.0), True)
        self.assertIs(start_by_horizon(6.0, 6.0, 5.0), False)
        self.assertIs(start_by_horizon(None, 5.0, 5.0), False)
        self.assertIsNone(start_by_horizon(None, 4.9, 5.0))

    def test_invalid_time_is_rejected(self):
        for start, observed, horizon in ((-1, 5, 5), (None, -1, 5), (None, 5, -1),
                                         (6, 5, 5), (float("nan"), 5, 5),
                                         (None, float("inf"), 5), (None, 5, True),
                                         ("1", 5, 5)):
            with self.subTest(start=start, observed=observed, horizon=horizon):
                with self.assertRaises(ValueError):
                    start_by_horizon(start, observed, horizon)


class EpisodeInterruptionTests(unittest.TestCase):
    def test_technical_fault_in_outcome_cannot_be_hidden_by_observed_start(self):
        plan, rows = planned_pair("hidden-fault", competing_record(start=2), competing_record())
        rows[0]["outcome"]["status"] = "technical_error"
        competing = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(competing["arms"][LEFT]["counts"]["start_first"], 0)
        self.assertEqual(competing["arms"][LEFT]["counts"]["unverified_observation"], 1)
        self.assertEqual(competing["episode_technical_interruptions"]["by_method"][LEFT]["reported"], 1)
        self.assertEqual(competing["episode_technical_interruptions"]["by_method"][LEFT]["unverified"], 1)
        paired = compare(rows, planned_pairs=[plan])
        self.assertEqual(paired["metrics"]["pedestrian_collision"]["paired_denominator"], 0)
        self.assertEqual(paired["episode_technical_interruptions"]["by_method"][LEFT]["reported"], 1)

    def test_first_event_before_after_or_without_fault_coverage(self):
        cases = (
            ("before", competing_record(start=2), 3, 5, "start_first"),
            ("after", competing_record(start=2), 1, 5, "technical_interruption"),
            ("later-fault", competing_record(), 6, 5, "at_risk"),
            ("fault-at-horizon", competing_record(), 5, 5, "technical_interruption"),
            ("coverage-gap", competing_record(until=2), 3, 5, "unverified_observation"),
        )
        for name, observation, fault_time, horizon, category in cases:
            with self.subTest(name=name):
                plan, rows = planned_pair(name, observation, competing_record())
                rows[0]["outcome"]["status"] = "technical_error"
                attach_interruption(rows[0], fault_time)
                report = competing_start_summary([plan], rows, LEFT, RIGHT, horizon)
                self.assertEqual(report["arms"][LEFT]["counts"][category], 1)
                counts = report["episode_technical_interruptions"]["by_method"][LEFT]
                self.assertEqual((counts["reported"], counts["verified"]), (1, 1))

    def test_interruption_same_time_order_must_bind_both_events(self):
        plan, rows = planned_pair("fault-order", competing_record(start=2), competing_record())
        rows[0]["outcome"]["status"] = "technical_error"
        attach_interruption(rows[0], 2)
        report = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(report["arms"][LEFT]["counts"]["unverified_observation"], 1)
        order = {"independent": True, "evidence_id": "order", "episode_id": rows[0]["episode_id"],
                 "event_id": "start", "interruption_event_id": "technical-fault",
                 "time_origin": "qualified_fork", "time_s": 2, "event_before_interruption": True}
        rows[0]["competing_start"]["interruption_order"] = order
        report = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(report["arms"][LEFT]["counts"]["start_first"], 1)
        for field, value in (("episode_id", "other"), ("event_id", "other"),
                             ("interruption_event_id", "other"), ("time_origin", "wall_clock"), ("time_s", 3)):
            with self.subTest(field=field):
                wrong = copy.deepcopy(rows)
                wrong[0]["competing_start"]["interruption_order"][field] = value
                report = competing_start_summary([plan], wrong, LEFT, RIGHT, 5)
                self.assertEqual(report["arms"][LEFT]["counts"]["unverified_observation"], 1)
        order["event_before_interruption"] = False
        report = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(report["arms"][LEFT]["counts"]["technical_interruption"], 1)

    def test_fault_proofs_must_match_episode_clock_and_observation_coverage(self):
        plan, rows = planned_pair("bad-fault-proof", competing_record(start=2), competing_record())
        rows[0]["outcome"]["status"] = "technical_error"
        attach_interruption(rows[0], 3)
        for field, value in (("episode_id", "other"), ("time_origin", "wall_clock"),
                             ("time_s", 9), ("observed_from_s", 1), ("continuous_observation_verified", False),
                             ("first_interruption_verified", False)):
            with self.subTest(field=field):
                wrong = copy.deepcopy(rows)
                wrong[0]["technical_interruption"][field] = value
                report = competing_start_summary([plan], wrong, LEFT, RIGHT, 5)
                self.assertEqual(report["arms"][LEFT]["counts"]["unverified_observation"], 1)
                self.assertEqual(report["episode_technical_interruptions"]["by_method"][LEFT]["unverified"], 1)
        missing_time = copy.deepcopy(rows)
        missing_time[0]["technical_interruption"].pop("time_s")
        report = competing_start_summary([plan], missing_time, LEFT, RIGHT, 5)
        self.assertEqual(report["arms"][LEFT]["counts"]["unverified_observation"], 1)
        self.assertEqual(report["episode_technical_interruptions"]["by_method"][LEFT]["unverified"], 1)

    def test_competing_evidence_must_belong_to_same_episode_as_fault(self):
        plan, rows = planned_pair("fault-episode", competing_record(start=2), competing_record())
        rows[0]["outcome"]["status"] = "technical_error"
        attach_interruption(rows[0], 3)
        rows[0]["competing_start"]["episode_id"] = "other-episode"
        report = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(report["arms"][LEFT]["counts"]["unverified_observation"], 1)
        self.assertEqual(report["episode_technical_interruptions"]["by_method"][LEFT]["reported"], 1)
        paired = compare(rows, planned_pairs=[plan])
        self.assertEqual(paired["metrics"]["pedestrian_collision"]["paired_denominator"], 0)
        self.assertIn("left_cross_collision_episode_mismatch", reasons(paired, "pedestrian_collision"))

    def test_independent_fault_record_is_not_overridden_by_both_observed_statuses(self):
        plan, rows = planned_pair("unreported-status", competing_record(start=2), competing_record())
        attach_interruption(rows[0], 1)
        report = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(report["arms"][LEFT]["counts"]["technical_interruption"], 1)
        self.assertEqual(report["episode_technical_interruptions"]["by_method"][LEFT]["reported"], 1)
        self.assertEqual(rows[0]["outcome"]["status"], "evaluated")
        self.assertEqual(rows[0]["competing_start"]["status"], "observed")

    def test_conflicting_interruption_records_are_unknown_and_counted(self):
        plan, rows = planned_pair("conflicting-fault", competing_record(start=2), competing_record())
        rows[0]["outcome"]["status"] = "technical_error"
        attach_interruption(rows[0], 3)
        other = copy.deepcopy(rows[0]["technical_interruption"])
        other["time_s"] = 4
        rows[0]["competing_start"]["technical_interruption"] = other
        report = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(report["arms"][LEFT]["counts"]["unverified_observation"], 1)
        self.assertEqual(report["episode_technical_interruptions"]["by_method"][LEFT]["conflicting"], 1)
        paired = compare(rows, planned_pairs=[plan])
        self.assertEqual(paired["metrics"]["safe_completion"]["paired_denominator"], 0)
        self.assertEqual(paired["episode_technical_interruptions"]["by_method"][LEFT]["conflicting"], 1)

    def test_same_collision_has_conflicting_interruption_order_across_records(self):
        plan, rows = planned_pair("conflicting-order", competing_record(collision=2), competing_record())
        rows[0]["outcome"]["status"] = "technical_error"
        attach_interruption(rows[0], 2)
        order = {"independent": True, "evidence_id": "order", "episode_id": rows[0]["episode_id"],
                 "event_id": "collision", "interruption_event_id": "technical-fault",
                 "time_origin": "qualified_fork", "time_s": 2, "event_before_interruption": True}
        rows[0]["competing_start"]["interruption_order"] = copy.deepcopy(order)
        order["event_before_interruption"] = False
        rows[0]["outcome"]["ego_contacts"]["events"][0]["interruption_order"] = order
        competing = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(competing["arms"][LEFT]["counts"]["unverified_observation"], 1)
        paired = compare(rows, planned_pairs=[plan])
        self.assertEqual(paired["metrics"]["pedestrian_collision"]["paired_denominator"], 0)
        self.assertEqual(paired["episode_technical_interruptions"]["by_method"][LEFT]["verified"], 1)

    def test_fault_from_competing_record_also_gates_outcome(self):
        plan, rows = planned_pair("collision-before-fault", competing_record(collision=1, until=4,
                                                                               status="technical_error"),
                                 competing_record())
        report = compare(rows, planned_pairs=[plan])
        self.assertEqual(report["metrics"]["pedestrian_collision"]["left_events"], 1)
        self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 0)
        self.assertEqual(report["episode_technical_interruptions"]["by_method"][LEFT]["reported"], 1)
        self.assertEqual(report["arm_outcome_counts"][LEFT]["technical_error"], 1)

        plan, rows = planned_pair("collision-after-fault", competing_record(collision=3),
                                 competing_record())
        rows[0]["outcome"]["status"] = "technical_error"
        attach_interruption(rows[0], 2)
        report = compare(rows, planned_pairs=[plan])
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 0)
        self.assertEqual(report["episode_technical_interruptions"]["by_method"][LEFT]["verified"], 1)

    def test_same_time_outcome_collision_requires_bound_order(self):
        fault_outcome = assessed(goal=False, contacts=[{**contact(), "time_s": 2}],
                                 status="technical_error", complete=False)
        rows = pair("same-time-collision", left_outcome=fault_outcome)
        attach_interruption(rows[0], 2)
        report = compare(rows)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 0)
        event = rows[0]["outcome"]["ego_contacts"]["events"][0]
        event["interruption_order"] = {
            "independent": True, "evidence_id": "event-order", "episode_id": rows[0]["episode_id"],
            "event_id": event["event_id"], "interruption_event_id": "technical-fault",
            "time_origin": "qualified_fork", "time_s": 2,
            "event_before_interruption": True}
        report = compare(rows)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["left_events"], 1)
        event["interruption_order"]["interruption_event_id"] = "wrong-fault"
        report = compare(rows)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 0)

    def test_technical_fault_after_metric_window_preserves_negative_and_is_counted(self):
        rows = pair("fault-after-window")
        rows[0]["outcome"]["status"] = "technical_error"
        attach_interruption(rows[0], 6)
        report = compare(rows)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 1)
        self.assertEqual(report["metrics"]["safe_completion"]["left_events"], 1)
        self.assertEqual(report["episode_technical_interruptions"]["by_method"][LEFT]["reported"], 1)
        rows[0]["technical_interruption"]["time_s"] = 5
        report = compare(rows)
        self.assertEqual(report["metrics"]["pedestrian_collision"]["paired_denominator"], 0)

    def test_repeated_episode_fault_is_counted_once(self):
        rows = pair("duplicate-fault")
        rows[0]["outcome"]["status"] = "technical_error"
        attach_interruption(rows[0], 3)
        rows.append(copy.deepcopy(rows[0]))
        report = compare(rows)
        self.assertEqual(report["episode_technical_interruptions"]["by_method"][LEFT]["reported"], 1)
        self.assertEqual(report["metrics"]["safe_completion"]["paired_denominator"], 0)


class CompetingEventTests(unittest.TestCase):
    def test_same_time_interruption_needs_explicit_event_order(self):
        plan, rows = planned_pair("interrupt-tie",
                                 competing_record(start=2, until=2, status="technical_error"),
                                 competing_record())
        unknown = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(unknown["arms"][LEFT]["counts"]["unverified_observation"], 1)
        rows[0]["competing_start"]["interruption_order"] = {
            "event_id": "start", "event_before_interruption": True,
            "episode_id": rows[0]["episode_id"], "time_s": 2,
            "interruption_event_id": "technical-fault",
            "time_origin": "qualified_fork",
            "independent": True, "evidence_id": "ordering-evidence"}
        known = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(known["arms"][LEFT]["counts"]["start_first"], 1)
        for field, value in (("episode_id", "other-episode"), ("event_id", "other-event"),
                             ("interruption_event_id", "other-fault"), ("time_s", 3)):
            with self.subTest(field=field):
                wrong = copy.deepcopy(rows)
                wrong[0]["competing_start"]["interruption_order"][field] = value
                result = competing_start_summary([plan], wrong, LEFT, RIGHT, 5)
                self.assertEqual(result["arms"][LEFT]["counts"]["unverified_observation"], 1)

    def test_collision_claims_are_cross_checked_only_in_overlapping_windows(self):
        plan, rows = planned_pair("conflict", competing_record(collision=1), competing_record())
        rows[0]["outcome"]["ego_contacts"]["events"] = []
        paired = compare(rows, planned_pairs=[plan])
        self.assertEqual(paired["metrics"]["pedestrian_collision"]["paired_denominator"], 0)
        self.assertIn("left_cross_collision_event_conflict", reasons(paired, "pedestrian_collision"))
        competing = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(competing["arms"][LEFT]["counts"]["unverified_observation"], 1)
        self.assertEqual(competing["paired_cluster_difference_status"], "not_implemented")

        rows[0]["outcome"]["ego_contacts"]["observed_from_s"] = 2
        separate = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(separate["arms"][LEFT]["counts"]["collision_first"], 1)
        separate_pair = compare(rows, planned_pairs=[plan])
        self.assertEqual(separate_pair["metrics"]["pedestrian_collision"]["left_events"], 1)
        self.assertEqual(separate_pair["metrics"]["safe_completion"]["left_events"], 0)

        rows[0]["outcome"]["ego_contacts"].pop("observed_from_s")
        unknown = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(unknown["arms"][LEFT]["counts"]["unverified_observation"], 1)

    def test_competing_actor_ids_must_match_independent_binding(self):
        plan, rows = planned_pair("actor", competing_record(collision=1), competing_record())
        rows[0]["competing_start"]["ego_actor_id"] = "different-ego"
        report = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(report["arms"][LEFT]["counts"]["unverified_observation"], 1)
        self.assertEqual(report["arms"][RIGHT]["counts"]["at_risk"], 1)

    def test_planned_denominator_missingness_bounds_and_pair_flow(self):
        specs = [
            ("a", competing_record(start=2), competing_record(collision=1)),
            ("b", competing_record(collision=1), competing_record()),
            ("c", competing_record(until=2, status="technical_error"),
             competing_record(start=1, until=2, status="technical_error")),
            ("d", competing_record(until=2, status="censored"), competing_record()),
            ("e", competing_record(), competing_record()),
            ("f", competing_record(), competing_record()),
        ]
        plans, episodes = [], []
        for name, left_record, right_record in specs:
            plan, rows = planned_pair(name, left_record, right_record)
            if name == "e":
                rows.pop()
            if name == "f":
                for row in rows:
                    row["pair_verifications"][0]["prefix_verified"] = False
            plans.append(plan)
            episodes.extend(rows)
        report = competing_start_summary(plans, episodes, LEFT, RIGHT, 5)
        self.assertEqual(report["status"], "incomplete")
        left, right = report["arms"][LEFT], report["arms"][RIGHT]
        self.assertEqual(left["planned_denominator"], 6)
        self.assertEqual(right["planned_denominator"], 6)
        self.assertEqual({k: left["counts"][k] for k in
                          ("start_first", "collision_first", "at_risk", "technical_interruption",
                           "censored", "unverified_pair")},
                         {"start_first": 1, "collision_first": 1, "at_risk": 0,
                          "technical_interruption": 1, "censored": 1, "unverified_pair": 2})
        self.assertEqual({k: right["counts"][k] for k in
                          ("start_first", "collision_first", "at_risk", "missing_arm",
                           "unverified_pair")},
                         {"start_first": 1, "collision_first": 1, "at_risk": 2,
                          "missing_arm": 1, "unverified_pair": 1})
        self.assertEqual(left["start_first_bounds"], [1 / 6, 5 / 6])
        self.assertEqual(right["start_first_bounds"], [1 / 6, 3 / 6])
        self.assertEqual(left["collision_first_bounds"], [1 / 6, 5 / 6])
        self.assertEqual(right["collision_first_bounds"], [1 / 6, 3 / 6])
        self.assertEqual(report["pair_flow"], {"planned_pairs": 6, "both_arms_present": 5,
            "both_arms_unique": 5, "metadata_matched": 5, "pair_and_fork_verified": 4,
            "both_events_resolved": 2, "one_event_resolved": 2, "neither_event_resolved": 2})

    def test_first_event_and_same_time_evidence(self):
        plan, rows = planned_pair("ties", competing_record(start=2, collision=2),
                                 competing_record(start=3, collision=2))
        unknown = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(unknown["arms"][LEFT]["counts"]["unresolved_tie"], 1)
        self.assertEqual(unknown["arms"][RIGHT]["counts"]["collision_first"], 1)
        rows[0]["competing_start"]["same_time_order"] = {
            "first": "start", "independent": True, "evidence_id": "frame-order",
            "episode_id": rows[0]["episode_id"], "start_event_id": "start",
            "collision_event_id": "collision", "time_s": 2}
        known = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(known["status"], "ok")
        self.assertEqual(known["arms"][LEFT]["counts"]["start_first"], 1)
        self.assertEqual(known["arms"][LEFT]["start_first_bounds"], [1.0, 1.0])
        duplicate = copy.deepcopy(rows)
        duplicate[0]["competing_start"]["collision_event"]["event_id"] = "start"
        result = competing_start_summary([plan], duplicate, LEFT, RIGHT, 5)
        self.assertEqual(result["arms"][LEFT]["counts"]["unverified_observation"], 1)
        for field, value in (("episode_id", "other-episode"), ("start_event_id", "other-start"),
                             ("collision_event_id", "other-collision"), ("time_s", 3)):
            with self.subTest(field=field):
                wrong = copy.deepcopy(rows)
                wrong[0]["competing_start"]["same_time_order"][field] = value
                result = competing_start_summary([plan], wrong, LEFT, RIGHT, 5)
                self.assertEqual(result["arms"][LEFT]["counts"]["unresolved_tie"], 1)

    def test_start_or_collision_after_horizon_leaves_risk_set_at_horizon(self):
        plan, rows = planned_pair("time", competing_record(start=3, collision=4),
                                 competing_record(collision=3))
        one = competing_start_summary([plan], rows, LEFT, RIGHT, 1)
        three = competing_start_summary([plan], rows, LEFT, RIGHT, 3)
        self.assertEqual(one["arms"][LEFT]["counts"]["at_risk"], 1)
        self.assertEqual(one["arms"][RIGHT]["counts"]["at_risk"], 1)
        self.assertEqual(three["arms"][LEFT]["counts"]["start_first"], 1)
        self.assertEqual(three["arms"][RIGHT]["counts"]["collision_first"], 1)

    def test_missing_fork_evidence_and_inconsistent_event_objects_are_unknown(self):
        plan, rows = planned_pair("fork", competing_record(until=1, status="technical_error"))
        rows[0]["pair_verifications"][0].pop("fork_eligibility_verified")
        report = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
        self.assertEqual(report["arms"][LEFT]["counts"]["unverified_pair"], 1)
        self.assertEqual(report["arms"][RIGHT]["counts"]["unverified_pair"], 1)
        self.assertIn("fork_eligibility_not_verified", report["pairs"][0]["reasons"])
        self.assertEqual(report["recorded_observation_status_counts"][LEFT]["technical_error"], 1)

        for mutation in (
            lambda o: o.pop("start_event"),
            lambda o: o.update(continuous_observation_verified=False),
            lambda o: o.update(start_event={"time_s": 6, "actor_id": "ped-1",
                                           "event_id": "s", "evidence_id": "s"}),
            lambda o: o.update(collision_event={"time_s": 1, "ego_actor_id": "ego",
                                               "other_actor_id": "wall", "other_actor_type": "static",
                                               "event_id": "c", "evidence_id": "c"}),
            lambda o: o.update(target_role_id="other-role"),
        ):
            with self.subTest(mutation=mutation):
                plan, rows = planned_pair("invalid")
                mutation(rows[0]["competing_start"])
                report = competing_start_summary([plan], rows, LEFT, RIGHT, 5)
                self.assertEqual(report["arms"][LEFT]["counts"]["unverified_observation"], 1)
                self.assertEqual(report["arms"][LEFT]["start_first_bounds"], [0.0, 1.0])

    def test_plan_is_frozen_unique_and_covers_all_selected_episodes(self):
        plan_a, rows_a = planned_pair("a")
        plan_b, rows_b = planned_pair("b")
        self.assertEqual(competing_start_summary([plan_a, copy.deepcopy(plan_a)], rows_a,
                                                 LEFT, RIGHT, 5)["status"], "invalid_input")
        self.assertEqual(competing_start_summary([plan_a], rows_a + rows_b,
                                                 LEFT, RIGHT, 5)["status"], "invalid_input")
        plan_b["plan_evidence_id"] = "different-plan"
        self.assertEqual(competing_start_summary([plan_a, plan_b], rows_a + rows_b,
                                                 LEFT, RIGHT, 5)["status"], "invalid_input")
        self.assertEqual(competing_start_summary([], [], LEFT, RIGHT, 5)["status"],
                         "no_planned_pairs")
        with self.assertRaises(ValueError):
            competing_start_summary([], [], LEFT, RIGHT, float("inf"))

    def test_duplicate_planned_sample_is_rejected(self):
        first, first_rows = planned_pair("a")
        second, second_rows = planned_pair("b")
        for field in ("case_id", "role_seed", "external_seed", "random_stream_id"):
            second[field] = first[field]
            for row in second_rows:
                row[field] = first[field]
        report = competing_start_summary([first, second], first_rows + second_rows, LEFT, RIGHT, 5)
        self.assertEqual(report["status"], "invalid_input")
        self.assertTrue(any(e.get("field") == "duplicate_sample" for e in report["schema_errors"]))


if __name__ == "__main__":
    unittest.main()
