# Proactive Literature Exploration Prompt — 交给后续 Research Agent

你正在接手一个正在形成中的硕士研究课题。不要重新从零 brainstorm，也不要默认当前方向正确。你的任务是主动检索、验证、攻击并完善当前 research formulation。

## Current Research Question

We study continually updated end-to-end embodied robot policies.

Given an accepted ancestor policy π_t, an updated candidate π', historical capability evidence M_t, and a limited evaluation budget B:

Can low-cost behavioral signals induced by the policy update predict which previously verified capabilities will regress under closed-loop execution, and can those predictions be used to prioritize regression tests and make evidence-gated accept/reject/rollback decisions?

Current working title:
“Predicting Closed-Loop Regression from Behavioral Drift in Continually Updated Embodied Policies”
or
“Budgeted Regression Verification for Continually Updated Embodied Policies.”

## Current Hypothesis — NOT a fact

Regression risk may depend on:
- policy/action/representation drift;
- task/trajectory criticality;
- closed-loop sensitivity / trajectory amplification;
- historical capability evidence / anchors.

A conceptual form is:

R(c | π_t→π') = f(D_policy, C_task, S_closed-loop, H_history)

Do not assume this formula is correct. Search for evidence that supports or falsifies each component.

## Important Existing Neighbors

You MUST inspect direct and adjacent work around:

1. Continual robot learning
   - Continual World
   - Memory Anchors
   - continual VLA forgetting/replay

2. Offline policy evaluation / selection
   - A-OPS / Active Offline Policy Selection
   - robot manipulation OPE
   - checkpoint ranking / policy similarity

3. Critical intervals / offline validation
   - Critical Interval MSE
   - critical states / contact phases / task-progress metrics

4. Sequential distribution shift
   - DAgger / covariate shift
   - continuous-action imitation-learning execution-error theory
   - performance difference lemma
   - occupancy measures

5. Embodied self-improvement
   - RegenHarness
   - What Stops Recursive Self-Improvement in Robotics? Lessons from 123 Rounds...
   - RoboFoundry
   - F4R
   - Fail2Progress
   - SILVR
   - SIME
   - RISE
   - HERO
   - GenSim2
   - Eurekaverse

6. Regression testing
   - regression test selection for updated capability modules / atomic-quality probes
   - ML regression test prioritization
   - software CI/CD analogues
   - safety validation under limited test budgets

## Primary Search Mission

Actively search for papers that could invalidate the novelty of the current idea.

Especially search for work that directly does any of the following:

A. Uses action disagreement/action drift between old and new robot-policy checkpoints to predict rollout performance or regression.

B. Uses representation drift between robot-policy checkpoints to predict forgetting, failure, or fine-tuning regression.

C. Uses trajectory divergence, state-distribution shift, occupancy divergence, or short-horizon rollout divergence to decide which robot tasks/tests should be rerun after a policy update.

D. Performs update-aware regression test prioritization for end-to-end learned manipulation/VLA policies.

E. Uses an ancestor/reference policy explicitly to predict “previously successful → now failed” capability regression.

F. Uses capability memory, behavioral anchors, or historical success trajectories to gate acceptance of autonomous robot-policy updates.

G. Studies the relationship between small offline policy changes and closed-loop trajectory bifurcation/contact-mode changes in manipulation.

## Capability Representation Search

A major open question is how to define a testable robot “capability.”

Search:
- robot capability representation
- robot competency assessment
- skill coverage
- behavioral repertoire
- task-condition taxonomy
- capability graph
- competency boundary
- robot test coverage
- manipulation task coverage
- skill/phase decomposition
- task × condition × phase evaluation

Determine whether we can reuse an existing formalism rather than invent an ontology.

Current provisional unit:
Capability = Task × Operating Condition × Behavioral Phase.

Challenge it.

## Closed-Loop Sensitivity Search

Search for methods that estimate how a small action/policy perturbation changes future robot trajectories:
- local trajectory sensitivity
- action perturbation rollout
- differentiable dynamics sensitivity
- contact-mode sensitivity
- trajectory divergence
- Lyapunov / contraction / incremental stability
- closed-loop Jacobian
- empirical short-horizon perturbation
- occupancy divergence
- reachability / failure boundary
- policy-induced state distribution shift

Question:
Can sensitivity be estimated cheaply enough to improve regression prediction beyond action drift alone?

Do not assume Jacobians are necessary.

## Required Comparison Dimensions

For every highly relevant paper, extract:

- exact problem formulation;
- year/venue;
- robot/task setting;
- policy type;
- whether there is an ancestor/reference policy;
- what changed during update;
- offline signals used;
- whether closed-loop rollout is used;
- whether criticality is modeled;
- whether sensitivity is modeled;
- whether occupancy/trajectory divergence is modeled;
- definition of failure/forgetting/regression;
- whether evaluation budget is explicit;
- whether tests are selected/prioritized;
- whether accept/reject/rollback exists;
- simulation vs real robot;
- key quantitative result;
- assumptions;
- limitations;
- code/data availability if relevant;
- how directly it collides with our proposed novelty.

## Evidence Discipline

For each claim distinguish:

FACT:
Directly supported by the paper.

INTERPRETATION:
What the fact means for our research.

LIMITATION:
What the paper does not establish.

COLLISION:
Which part of our novelty it already covers.

DECISION:
Whether our research formulation should change.

Do not convert our hypothesis into a literature fact.

Do not say “nobody has done X” unless search coverage is unusually strong. Prefer:
“I did not find a work that jointly addresses X, Y, and Z under the searched scope.”

## Adversarial Search Requirement

At least 30–40% of search effort should try to DISPROVE the current direction.

Search terms should include:
- regression
- forgetting
- checkpoint selection
- policy update
- policy disagreement
- behavioral distance
- representation drift
- policy fingerprint
- occupancy shift
- trajectory divergence
- offline evaluation
- test prioritization
- safe policy improvement
- trust region
- failure prediction
- critical states
- continual VLA
- robot deployment validation
- model update testing

Search adjacent fields, not only robotics:
- reinforcement learning
- imitation learning
- continual learning
- safe RL
- control theory
- ML testing
- software regression testing
- autonomous driving validation
- cyber-physical systems

## Preferred Outcome

Do NOT try to protect the current thesis idea.

A good research session may conclude:
1. the current gap survives and becomes more precise;
2. a direct competitor exists and the gap must narrow;
3. one proposed component is unnecessary;
4. a simpler baseline likely solves the problem;
5. the formulation should pivot.

All five are useful.

## Current Scope Constraints

The final master's thesis should ideally contain:
- one defensible scientific method;
- one budgeted verification application;
- one integrated harness/system;
- public reproducible experiments;
- optional anonymized industrial validation.

Avoid expanding into simultaneous invention of:
- a new VLA architecture;
- a new simulator;
- a new continual-learning algorithm;
- a new failure detector;
- a new capability ontology;
- a new world model;
- a new controller.

## Industrial Context

From 2026-10-09, the researcher will work in a real industrial robotics environment with mature robot-control infrastructure, substantial GPU resources, and responsibility for exploring VLA/VLN/Harness directions.

Industrial data and partner identities must be treated as private unless explicitly cleared.

The public thesis must remain independently reproducible without proprietary data.

When industrial workflow information becomes available, use it to refine:
- what an “update” means;
- what evaluation actually costs;
- what capability/test granularity is natural;
- how release/rollback decisions are currently made.

## Output Required After Each Research Round

1. New Evidence
2. Direct Competitors
3. Supporting Ancestors
4. Counterevidence / Negative Results
5. Novelty Collision Assessment
6. Updated Evidence Graph
7. Research State Changes
8. Top 3–5 Next Searches
9. Papers that must be read in full

Keep the process cumulative. Do not restart the literature review every round.
