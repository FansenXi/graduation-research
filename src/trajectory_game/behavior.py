"""Rule and belief policies producing one versioned intent per decision."""
from __future__ import annotations
from collections.abc import Mapping
from dataclasses import replace
import math
from .contracts import ActionCandidate, BehaviorIntent, CandidateScore, DecisionRecord, GoalSpec, PreviewTiming
from .merge import assess_merge, observed_merge_bodies
from .motion import preview_candidate
from .policy_models import FrozenPpo, SpeedPrior, TemporalPolicyModel, temporal_features
from .response import ResponseModel
from .scenario import inside_goal, clearance_m
from .role_decision import make_role_request
from .role_vision import make_pure_visual_request
from .role_memory import ActionMemory, _audit_snapshot
__all__=['RulePolicy','BeliefPolicy','PpoPolicy','TemporalPolicy','MobilMergePolicy','VisualRolePolicy','PureVisualRolePolicy']

def _m05_query_history(choices,*,deduplicate=False):
    records=[{'action':item['action'],'frame':item['frame'],'origin':'query'} for item in tuple(choices)[-5:]]
    if deduplicate:
        reduced=[]
        for item in records:
            if reduced and reduced[-1]['action']==item['action']:reduced[-1]=item
            else:reduced.append(item)
        records=reduced
    return tuple(records)

def _shift_polygon(poly,center,future,heading_delta=0.):
    c=math.cos(heading_delta);s=math.sin(heading_delta)
    return tuple((future[0]+c*(p[0]-center[0])-s*(p[1]-center[1]),future[1]+s*(p[0]-center[0])+c*(p[1]-center[1])) for p in poly)

class _Policy:
    def __init__(self,clock):self.clock=clock
    def reset(self,actor_spec,rng,response_model):
        self.actor=actor_spec;self.rng=rng;self.response=response_model
        self.intent=BehaviorIntent(actor_spec.actor_id,f'{actor_spec.actor_id}.intent.0',0,'WAIT',actor_spec.task.final_goal.goal_ref,0.,0)
        self.blocked_temporary_goals = set()
    def _candidate(self,action,goal,speed=0.,prefix=''):
        return ActionCandidate(f'{prefix}{action}.{goal.goal_ref}.{speed:.4f}',action,goal,speed)
    def _navigation(self,context):
        if (context.active_intent is not None and context.active_plan is not None
                and context.active_plan.phase == 'BLOCKED'
                and context.active_plan.intent_id == context.active_intent.intent.intent_id):
            blocked = context.active_intent.intent.goal_ref
            if any(goal.goal_ref == blocked for goal in context.task.allowed_temporary_goals):
                self.blocked_temporary_goals.add(blocked)
        goal=next((g for g in context.task.allowed_temporary_goals if g.goal_ref==self.intent.goal_ref
                   and g.goal_ref not in self.blocked_temporary_goals),context.task.final_goal)
        committed=goal.kind=='temporary' and (not inside_goal(context.own_feedback.own_state.position_sl_m,goal) or math.hypot(*context.own_feedback.own_state.velocity_sl_m)>self.actor.motion.stop_speed_epsilon)
        return goal,committed
    def _candidates(self,context):
        goal,committed=self._navigation(context)
        candidates=[self._candidate('WAIT',goal),self._candidate('STOP',goal)]
        if not committed:
            for speed in self.actor.behavior['candidate_speeds_mps']:candidates.append(self._candidate('PROCEED',context.task.final_goal,speed))
        for temporary in context.task.allowed_temporary_goals:
            if temporary.goal_ref in self.blocked_temporary_goals:continue
            if committed and temporary.goal_ref!=goal.goal_ref:continue
            if not inside_goal(context.own_feedback.own_state.position_sl_m,temporary) or self.intent.action=='RETREAT' and self.intent.goal_ref==temporary.goal_ref:
                candidates.append(self._candidate('RETREAT',temporary,self.actor.motion.desired_speed_mps))
        return tuple(candidates)
    def _fallback(self,context):
        speed=math.hypot(*context.own_feedback.own_state.velocity_sl_m)
        action='STOP' if speed>self.actor.motion.stop_speed_epsilon else 'WAIT'
        goal,_=self._navigation(context)
        return self._candidate(action,goal,prefix='perception_stale.')
    def _is_stale(self,context):
        return context.observation is None or context.frame-context.observation.observed_frame>self.actor.feature_spec.max_age_frames
    def _record(self,context,candidates,selected,scores,responses=None,evidence=None,purpose='behavior_action'):
        last=self.intent;tol=self.actor.behavior['semantic_speed_tolerance_mps']
        changed=last.action!=selected.action or last.goal_ref!=selected.goal.goal_ref or abs(last.desired_speed_mps-selected.desired_speed_mps)>tol
        if changed:
            sequence=last.sequence+1
            snapshot=selected.goal if selected.action in ('SIDE_LEFT','SIDE_RIGHT') else None
            self.intent=BehaviorIntent(context.actor_id,f'{context.actor_id}.intent.{sequence}',sequence,selected.action,selected.goal.goal_ref,selected.desired_speed_mps,context.frame,last.intent_id,snapshot)
        return DecisionRecord(context.actor_id,context.frame,tuple(candidates),responses,tuple(scores),selected.candidate_id,self.intent,
            (self.rng.episode_seed,context.actor_id,context.frame,purpose),self._version,evidence or {})
    def _fallback_record(self,context,evidence=None):
        selected=self._fallback(context)
        return self._record(context,(selected,),selected,(CandidateScore(selected.candidate_id,True,0.,0.,0.,0.,0.,0.),),evidence=evidence)
    def _terminal_record(self,context):
        action='STOP' if math.hypot(*context.own_feedback.own_state.velocity_sl_m)>self.actor.motion.stop_speed_epsilon else 'WAIT'
        selected=self._candidate(action,context.task.final_goal,prefix='task_'+context.task.own_task_status+'.')
        return self._record(context,(selected,),selected,(CandidateScore(selected.candidate_id,True,0.,0.,0.,0.,0.,0.),))

class MobilMergePolicy(_Policy):
    _version = 'mobil_merge.v2.2'

    def decide(self, context):
        if context.task.own_task_status in ('complete', 'terminated'):
            return self._terminal_record(context)
        cfg = self.actor.behavior['mobil']
        own, neighbors = observed_merge_bodies(context.own_feedback, context.observation,
                                               cfg['required_neighbor_id'], cfg['max_observation_age_frames'],
                                               context.frame)
        if neighbors is None:
            stop = self._candidate('STOP', context.task.final_goal)
            score = CandidateScore(stop.candidate_id, True, 0., 0., 0., 0., 0., 0.)
            return self._record(context, (stop,), stop, (score,), evidence={'reason': 'missing_fresh_neighbor'})

        observation = context.observation
        geometry = observation.public_map.merge
        assessment = assess_merge(own, neighbors, geometry, cfg)
        committed = context.active_plan is not None and context.active_plan.evidence.get('commit_frame') is not None
        eligible = (context.frame >= cfg['decision_start_frame'] and geometry.start_s_m <= own.s_m
                    and own.s_m+cfg['merge_length_m'] <= geometry.end_s_m)
        allowed = committed or (eligible and assessment['safe'] and assessment['incentive_satisfied'])
        speed = self.actor.motion.desired_speed_mps
        keep = self._candidate('HOLD_LANE', context.task.final_goal, speed)
        merge = self._candidate('MERGE', context.task.final_goal, speed)
        selected = merge if allowed else keep
        scores = (CandidateScore(keep.candidate_id, not committed, 0., float(allowed), 0., 0., 0., float(allowed)),
                  CandidateScore(merge.candidate_id, allowed, 0., 0., float(not allowed), 0., 0., float(not allowed)))
        evidence = {'observation_id': observation.observation_id, 'observed_frame': observation.observed_frame,
                    'available_frame': observation.available_frame, 'eligible': eligible, 'committed': committed,
                    'assessment': assessment}
        return self._record(context, (keep, merge), selected, scores, evidence=evidence)


class RulePolicy(_Policy):
    _version='rule_gap.v2.1'

    def reset(self, actor_spec, rng, response_model):
        super().reset(actor_spec, rng, response_model)
        self._version = type(self)._version
        self.crossing_style = None
        self.ready_frame = self.actor.behavior.get('decision_start_frame', 0)
        self.safe_since = None
        self.hesitation_frames = 0
        variation = self.actor.behavior.get('crossing_variation')
        if variation is None:
            return
        self._version = 'rule_gap.variation.v1'
        u = rng.uniform(self.actor.actor_id, 0, 'crossing_style')
        for style in ('responsive', 'hesitant', 'self_timed'):
            weight = variation['style_weights'][style]
            if weight > 0.:
                self.crossing_style = style
                if u < weight:
                    break
                u -= weight
        low, high = variation['start_jitter_frames']
        offset = min(high, low+int((high-low+1)*rng.uniform(self.actor.actor_id, 0, 'crossing_start')))
        self.ready_frame += offset
        if self.crossing_style == 'hesitant':
            low, high = variation['hesitation_frames']
            self.hesitation_frames = min(high, low+int((high-low+1)*rng.uniform(self.actor.actor_id, 0, 'crossing_hesitation')))

    def _gap_safe(self, context, proceed):
        model=self.actor.response;delay=self.actor.reaction_delay.frames
        timing=PreviewTiming(context.frame,delay,1,model.horizon_frames,model.step_frames,self.clock.physics_step_ns)
        path=preview_candidate(proceed,context,self.actor.motion,timing)
        own=context.own_feedback.own_state;safe=True;margin=context.observation.public_map.conflict_margin_m
        for other in context.observation.observed_actors:
            half_length=max(abs(p[0]-other.position_sl_m[0]) for p in other.box_vertices_sl_m)
            if other.position_sl_m[0]-half_length>context.observation.public_map.conflict_s_m:continue
            speed=max(0.,other.velocity_sl_m[0])
            if speed<=self.actor.motion.stop_speed_epsilon and other.position_sl_m[0]+half_length<context.observation.public_map.conflict_s_m-margin:continue
            eta=max(0.,context.observation.public_map.conflict_s_m-half_length-other.position_sl_m[0])/max(.01,speed)
            threshold=other.position_sl_m[1]-max(abs(p[1]-other.position_sl_m[1]) for p in other.box_vertices_sl_m)-max(abs(p[1]-own.position_sl_m[1]) for p in own.box_vertices_sl_m)-margin
            clear=next(((s.frame-context.frame)*self.clock.physics_step_ns/1e9 for s in path.samples if s.position_sl_m[1]<threshold),math.inf)
            safe=safe and eta>clear+self.actor.behavior['rule_time_margin_s']
        return safe

    def decide(self,context):
        if context.task.own_task_status in ['complete','terminated']:return self._terminal_record(context)
        evidence = ({'crossing_style': self.crossing_style, 'ready_frame': self.ready_frame,
                     'hesitation_frames': self.hesitation_frames} if self.crossing_style is not None else None)
        if context.frame < self.ready_frame:
            return self._fallback_record(context, evidence=dict(evidence or {}, reason='before_decision_start'))
        if self._is_stale(context):
            self.safe_since = None
            return self._fallback_record(context, evidence=evidence)
        candidates=self._candidates(context);desired=self.actor.motion.desired_speed_mps
        proceed=min((c for c in candidates if c.action=='PROCEED'),key=lambda c:abs(c.desired_speed_mps-desired))
        gap_safe = self._gap_safe(context, proceed)
        allowed = gap_safe or self.crossing_style == 'self_timed'
        if self.crossing_style == 'hesitant':
            if not gap_safe:
                self.safe_since = None
            elif self.safe_since is None:
                self.safe_since = context.frame
            allowed = gap_safe and context.frame-self.safe_since >= self.hesitation_frames
        if evidence is not None:
            evidence.update(gap_safe=gap_safe, safe_since=self.safe_since)
        if allowed:selected=proceed
        else:selected=next(c for c in candidates if c.action==('STOP' if math.hypot(*context.own_feedback.own_state.velocity_sl_m)>self.actor.motion.stop_speed_epsilon else 'WAIT'))
        scores=tuple(CandidateScore(c.candidate_id,True,0.,0.,0. if c==selected else 1.,0.,0.,0. if c==selected else 1.) for c in candidates)
        return self._record(context,candidates,selected,scores,evidence=evidence)

class VisualRolePolicy(_Policy):
    _version = 'visual_role.internvl2_1b.v2'

    def __init__(self, clock, inference_port):
        super().__init__(clock)
        self.inference_port = inference_port

    def reset(self, actor_spec, rng, response_model):
        super().reset(actor_spec, rng, response_model)
        self.last_query_frame = None
        self.last_result = None
        self.recent_choices = []

    def decide(self, context):
        if context.task.own_task_status in ('complete', 'terminated'):
            return self._terminal_record(context)
        if context.frame < self.actor.behavior.get('decision_start_frame', 0):
            return self._fallback_record(context, {'reason':'before_decision_start'})
        if self._is_stale(context):
            return self._fallback_record(context, {'reason':'observation_stale'})
        candidates = self._candidates(context)
        ids = {candidate.candidate_id for candidate in candidates}
        period = self.actor.behavior['visual_model']['query_period_frames']
        query = (self.last_query_frame is None or context.frame-self.last_query_frame >= period
                 or self.last_result.candidate_id not in ids)
        if query:
            delay=self.actor.reaction_delay
            limits=self.actor.motion
            action_contract={'physics_step_s':self.clock.physics_step_ns/1e9,
                'next_periodic_query_frame':context.frame+period,
                'reaction_delay_frames_range':([delay.frames,delay.frames] if delay.kind=='fixed' else [min(delay.values),max(delay.values)]),
                'control_application_lag_frames':self.clock.control_application_lag_frames,
                'maximum_speed_mps':limits.max_speed_mps,'acceleration_limit_mps2':limits.acceleration_limit,
                'deceleration_limit_mps2':limits.deceleration_limit,'turn_rate_limit_radps':limits.heading_rate_limit,
                'turn_speed_mps':limits.turn_speed_mps}
            request = make_role_request(context, candidates, self.recent_choices,action_contract=action_contract)
            self.last_result = self.inference_port(request)
            self.last_query_frame = context.frame
            self.recent_choices.append({'frame':context.frame,'candidate_id':self.last_result.candidate_id})
            self.recent_choices = self.recent_choices[-4:]
        result = self.last_result
        evidence = dict(result.evidence, query_frame=self.last_query_frame, queried=query,
                        raw_response=result.raw_response)
        selected = next((c for c in candidates if c.candidate_id == result.candidate_id), None)
        if selected is None:
            return self._fallback_record(context, dict(evidence, reason='invalid_model_output'))
        scores = tuple(CandidateScore(c.candidate_id,True,0.,0.,0. if c==selected else 1.,
                                      0.,0.,0. if c==selected else 1.) for c in candidates)
        return self._record(context,candidates,selected,scores,evidence=evidence)


class PureVisualRolePolicy(_Policy):
    _version='pure_visual_role.v1'

    def __init__(self,clock,inference_port):
        super().__init__(clock);self.inference_port=inference_port

    def reset(self,actor_spec,rng,response_model):
        super().reset(actor_spec,rng,response_model)
        self.last_query_frame=None;self.last_result=None;self.recent_choices=[];self.cached_candidates=()
        self._evidence_capture_enabled=False
        self.action_memory=ActionMemory(actor_spec.actor_id,self.clock,actor_spec.motion.stop_speed_epsilon)

    def set_evidence_capture_enabled(self,enabled):
        if type(enabled) is not bool:raise ValueError('role evidence capture flag must be boolean')
        self._evidence_capture_enabled=enabled

    def _not_queried(self,record):
        if not self._evidence_capture_enabled:return record
        return replace(record,policy_evidence=dict(record.policy_evidence,
                       model_query_status='not_queried',consumed_evidence_ref=None))

    def _m05_no_query(self,record):
        cfg=self.actor.behavior.get('pure_visual_model',{})
        if cfg.get('memory_mode')!='m05':return record
        return replace(record,policy_evidence=dict(record.policy_evidence,m05_arm=cfg.get('m05_arm'),
                                                   m05_initialization_status=None))

    def observe_frame(self,context,*,episode_end=False):
        self.action_memory.observe(context,episode_end=episode_end)

    def evidence_memory_snapshot(self,frame):
        if self.action_memory.actor_id!=self.actor.actor_id:
            raise ValueError('role audit memory actor mismatch')
        return _audit_snapshot(self.action_memory,frame,self.recent_choices)

    def _visual_candidates(self,context):
        cfg=self.actor.behavior['pure_visual_model'];enabled=cfg['enabled_actions']
        desired=self.actor.motion.desired_speed_mps;goal=context.task.final_goal
        result=[]
        if 'PROCEED' in enabled:result.append(self._candidate('PROCEED',goal,desired))
        if 'STOP' in enabled:result.append(self._candidate('STOP',goal))
        if 'RETREAT' in enabled and context.task.allowed_temporary_goals:
            result.append(self._candidate('RETREAT',context.task.allowed_temporary_goals[0],desired))
        state=context.own_feedback.own_state
        for action,sign in (('SIDE_LEFT',1),('SIDE_RIGHT',-1)):
            if action not in enabled:continue
            previous=self.intent.goal_snapshot if self.intent.action==action else None
            if previous is not None:
                side_goal=previous
            else:
                s,l=state.position_sl_m;heading=state.body_heading_rad;distance=cfg['side_step_distance_m']
                center=(s+sign*distance*math.sin(heading),l-sign*distance*math.cos(heading))
                side_goal=GoalSpec(f'{context.actor_id}.{action.lower()}.{context.frame}',context.actor_id,
                                   {'center_sl_m':center,'radius_m':cfg['side_step_radius_m']},'temporary')
            result.append(self._candidate(action,side_goal,desired))
        return tuple(result)

    def decide(self,context):
        if context.task.own_task_status in ('complete','terminated'):
            return self._m05_no_query(self._not_queried(self._terminal_record(context)))
        if context.frame<self.actor.behavior.get('decision_start_frame',0):
            return self._m05_no_query(self._not_queried(self._fallback_record(context,{'reason':'before_decision_start'})))
        cfg=self.actor.behavior['pure_visual_model'];period=cfg['query_period_frames']
        arm=cfg.get('m05_arm') if cfg['memory_mode']=='m05' else None
        if cfg['memory_mode']=='m05' and arm not in ('A','B','C','D','E','F'):
            raise ValueError('invalid M05 arm')
        initialization_status=None
        query=self.last_query_frame is None or context.frame-self.last_query_frame>=period
        if query:
            self.cached_candidates=self._visual_candidates(context)
            delay=self.actor.reaction_delay;limits=self.actor.motion
            contract={'physics_step_s':self.clock.physics_step_ns/1e9,'next_periodic_query_frame':context.frame+period,
                      'reaction_delay_frames_range':([delay.frames,delay.frames] if delay.kind=='fixed' else [min(delay.values),max(delay.values)]),
                      'control_application_lag_frames':self.clock.control_application_lag_frames,
                      'maximum_speed_mps':limits.max_speed_mps,'acceleration_limit_mps2':limits.acceleration_limit,
                      'deceleration_limit_mps2':limits.deceleration_limit,'turn_rate_limit_radps':limits.heading_rate_limit}
            own_state,events=(self.action_memory.snapshot(context.frame) if cfg['memory_mode']=='executed' else (None,()))
            m05_records=()
            if arm is not None:
                if arm!='A':own_state,_=self.action_memory.snapshot(context.frame)
                if arm in ('C','D'):
                    m05_records=_m05_query_history(self.recent_choices,deduplicate=arm=='D')
                elif arm in ('E','F'):
                    history=self.action_memory.m05_history(context.frame)
                    initialization_status=history['initialization_status']
                    if arm=='F' and initialization_status=='unknown':
                        raise ValueError(f'M05 F initialization source unknown for {context.actor_id} at frame {context.frame}')
                    m05_records=history['policy_events']
                    if arm=='F' and initialization_status=='completed':
                        m05_records=(history['initialization'],*m05_records)
            request=make_pure_visual_request(context,self.cached_candidates,() if arm is not None else self.recent_choices,
                                             cfg,action_contract=contract,
                                             own_action_state=own_state,executed_action_history=events,m05_arm=arm,
                                             m05_history=m05_records,m05_initialization_status=initialization_status)
            self.last_result=self.inference_port(request);self.last_query_frame=context.frame
            if self.last_result.action in {candidate.action for candidate in self.cached_candidates}:
                self.recent_choices.append({'frame':context.frame,'action':self.last_result.action})
                self.recent_choices=self.recent_choices[-5:]
        result=self.last_result
        evidence=dict(result.evidence,query_frame=self.last_query_frame,queried=query,raw_response=result.raw_response)
        if arm is not None:evidence.update(m05_arm=arm,m05_initialization_status=initialization_status)
        if self._evidence_capture_enabled:
            status=result.evidence.get('model_query_status');ref=result.evidence.get('consumed_evidence_ref')
            if not query or (status=='not_queried' and ref is None):
                status='not_queried';ref=None
            elif status!='queried' or not isinstance(ref,Mapping) or set(ref)!={'relative_path','sha256'}:
                status='unknown';ref=None
            evidence.update(model_query_status=status,consumed_evidence_ref=ref)
        selected=next((candidate for candidate in self.cached_candidates if candidate.action==result.action),None)
        if selected is None:return self._fallback_record(context,dict(evidence,reason='invalid_or_unavailable_model_action'))
        scores=tuple(CandidateScore(candidate.candidate_id,True,0.,0.,0. if candidate==selected else 1.,0.,0.,0. if candidate==selected else 1.)
                     for candidate in self.cached_candidates)
        return self._record(context,self.cached_candidates,selected,scores,evidence=evidence)


class BeliefPolicy(_Policy):
    _version='belief_utility.v2.1'

    def reset(self, actor_spec, rng, response_model):
        super().reset(actor_spec, rng, response_model)
        model = actor_spec.behavior.get('policy_model')
        self.prior = SpeedPrior(model, self.clock) if model else None
        self._version = f'belief_utility.{model["kind"]}.v2.1' if model else 'belief_utility.v2.1'

    def decide(self,context):
        if context.task.own_task_status in ['complete','terminated']:return self._terminal_record(context)
        if self._is_stale(context):return self._fallback_record(context)
        candidates=self._candidates(context);responses=self.response.predict(context,candidates,self.actor.motion)
        delay=int(responses.coverage['own_delay_frames']);model=self.actor.response
        timing=PreviewTiming(context.frame,delay,1,model.horizon_frames,model.step_frames,self.clock.physics_step_ns)
        own=context.own_feedback.own_state;observed={a.actor_id:a for a in context.observation.observed_actors};weights=context.preferences
        navigation,committed=self._navigation(context);progress_goal=navigation if committed else context.task.final_goal
        initial=max(progress_goal.region['radius_m'],math.dist(own.position_sl_m,progress_goal.region['center_sl_m'])-progress_goal.region['radius_m'])
        scores=[]
        speed_bins = {}
        fitted_targets = {}
        probabilities, evidence = self.prior.distribution(context) if self.prior else (None, {})
        for candidate in candidates:
            path=preview_candidate(candidate,context,self.actor.motion,timing);by_frame={s.frame:s for s in path.samples};end=path.samples[-1]
            progress=max(0.,math.dist(end.position_sl_m,progress_goal.region['center_sl_m'])-progress_goal.region['radius_m'])/initial
            waiting=sum(s.speed_mps<=self.actor.motion.stop_speed_epsilon for s in path.samples)/len(path.samples)
            effort=sum((s.speed_mps/max(.01,self.actor.motion.desired_speed_mps))**2 for s in path.samples)/len(path.samples)
            risk=0.;scale=max(1e-6,context.observation.public_map.conflict_margin_m)
            for branch in responses.branches:
                if branch.candidate_id!=candidate.candidate_id or branch.probability<=0:continue
                other=observed[branch.other_actor_id];branch_risk=0.
                for predicted in branch.trajectory.samples:
                    self_state=by_frame[predicted.frame]
                    lower=max(0.,math.dist(self_state.position_sl_m,predicted.position_sl_m)-max(math.dist(p,own.position_sl_m) for p in own.box_vertices_sl_m)-max(math.dist(p,other.position_sl_m) for p in other.box_vertices_sl_m))
                    if math.exp(-lower/scale)<=branch_risk:continue
                    a=_shift_polygon(own.box_vertices_sl_m,own.position_sl_m,self_state.position_sl_m,self_state.heading_rad-own.body_heading_rad)
                    b=_shift_polygon(other.box_vertices_sl_m,other.position_sl_m,predicted.position_sl_m,predicted.heading_rad-other.body_heading_rad)
                    branch_risk=max(branch_risk,math.exp(-clearance_m(a,b)/scale))
                risk+=branch.probability*branch_risk
            switched=float(candidate.action!=self.intent.action or candidate.goal.goal_ref!=self.intent.goal_ref or abs(candidate.desired_speed_mps-self.intent.desired_speed_mps)>self.actor.behavior['semantic_speed_tolerance_mps'])
            feasible=0<=candidate.desired_speed_mps<=self.actor.motion.max_speed_mps and all(math.isfinite(v) for s in path.samples for v in (*s.position_sl_m,s.speed_mps,s.heading_rad))
            values=(weights.progress_weight*progress,weights.waiting_weight*waiting,weights.risk_weight*risk,weights.effort_weight*effort,weights.switch_weight*switched)
            scores.append(CandidateScore(candidate.candidate_id,feasible,*values,sum(values)))
            if probabilities is not None and feasible and candidate.action == 'PROCEED':
                fitted = self.prior.forecast_speed(context, by_frame)
                if fitted is not None:
                    fitted_targets[candidate.candidate_id] = fitted
                    speed_bins[candidate.candidate_id] = self.prior.speed_bin(fitted)
        if speed_bins:
            costs = {key: -math.log(max(1e-12, probabilities[index])) for key, index in speed_bins.items()}
            minimum_cost = min(costs.values())
            penalties = {key: self.prior.weight*(value-minimum_cost) for key, value in costs.items()}
            scores = [replace(score, prior_cost=penalties.get(score.candidate_id, 0.),
                              total_cost=score.total_cost+penalties.get(score.candidate_id, 0.))
                      for score in scores]
            evidence = dict(evidence, candidate_speed_bins=speed_bins, candidate_prior_cost=penalties,
                            candidate_fit_speed_mps=fitted_targets,
                            candidate_fit_end_frame=context.features.data_frame+self.prior.half_second_frames)
        valid=[s for s in scores if s.feasible]
        if not valid:raise RuntimeError('no feasible motion candidate')
        minimum=min(s.total_cost for s in valid);temperature=weights.choice_temperature
        if temperature<=0:selected_id=min(valid,key=lambda s:(s.total_cost,s.candidate_id)).candidate_id
        else:
            probabilities=[math.exp(-(s.total_cost-minimum)/temperature) for s in valid];total=sum(probabilities)
            u=self.rng.uniform(context.actor_id,context.frame,'behavior_action')*total;selected_id=valid[-1].candidate_id
            for score,p in zip(valid,probabilities):
                u-=p
                if u<=0:selected_id=score.candidate_id;break
        selected=next(c for c in candidates if c.candidate_id==selected_id)
        return self._record(context,candidates,selected,scores,responses,evidence)


class PpoPolicy(_Policy):
    _version = 'ppo_frozen_crossing.v2.1'

    def reset(self, actor_spec, rng, response_model):
        super().reset(actor_spec, rng, response_model)
        self.model = FrozenPpo(actor_spec.behavior['policy_model'], self.clock)
        self.urgency = rng.uniform(actor_spec.actor_id, -1, 'ppo_urgency')
        self.risk_preference = .7 + .6*rng.uniform(actor_spec.actor_id, -1, 'ppo_risk')

    def decide(self, context):
        if context.task.own_task_status in ('complete', 'terminated'):
            return self._terminal_record(context)
        if self._is_stale(context):
            return self._fallback_record(context, {'kind': 'ppo', 'fallback': 'perception_stale'})
        probabilities, evidence = self.model.probabilities(context, self.urgency, self.risk_preference)
        if probabilities is None:
            return self._fallback_record(context, evidence)
        candidates = self._candidates(context)
        stop = 'STOP' if math.hypot(*context.own_feedback.own_state.velocity_sl_m) > self.actor.motion.stop_speed_epsilon else 'WAIT'
        hold = next(candidate for candidate in candidates if candidate.action == stop)
        proceed = [candidate for candidate in candidates if candidate.action == 'PROCEED']
        mapping = [hold]
        for speed in self.model.action_speeds[1:3]:
            mapping.append(min(proceed, key=lambda c: abs(c.desired_speed_mps-speed)) if proceed else None)
        retreat = next((candidate for candidate in candidates if candidate.action == 'RETREAT'), None)
        if retreat is not None:
            retreat_speed = min(abs(self.model.action_speeds[3]), self.actor.motion.max_speed_mps)
            retreat = self._candidate('RETREAT', retreat.goal, retreat_speed)
        mapping.append(retreat)
        total = sum(p for p, candidate in zip(probabilities, mapping) if candidate is not None)
        if total <= 0:
            return self._fallback_record(context, dict(evidence, fallback='masked_probability_empty'))
        distribution = tuple(p/total if candidate is not None else 0. for p, candidate in zip(probabilities, mapping))
        draw = self.rng.uniform(context.actor_id, context.frame, 'ppo_action')
        cumulative = 0.
        sampled = max(index for index, value in enumerate(distribution) if value > 0.)
        for index, probability in enumerate(distribution):
            cumulative += probability
            if draw < cumulative:
                sampled = index
                break
        feasible = {c.candidate_id: c for c in mapping if c is not None}
        scores = []
        for key in feasible:
            probability = sum(p for p, c in zip(distribution, mapping) if c is not None and c.candidate_id == key)
            scores.append(CandidateScore(key, True, 0., 0., 0., 0., 0., -math.log(max(1e-12, probability))))
        evidence = dict(evidence, mapped_candidate_ids=tuple(c.candidate_id if c is not None else None for c in mapping),
                        feasible_mask=tuple(c is not None for c in mapping), action_probabilities=distribution,
                        sampled_action=sampled, uniform=draw)
        return self._record(context, feasible.values(), mapping[sampled], scores, evidence=evidence, purpose='ppo_action')


class TemporalPolicy(RulePolicy):
    _version = 'temporal_shared_crossing.v2.1'

    def reset(self, actor_spec, rng, response_model):
        super().reset(actor_spec, rng, response_model)
        self.model = TemporalPolicyModel(actor_spec.behavior['policy_model'], self.clock)

    def decide(self, context):
        if context.task.own_task_status in ('complete', 'terminated'):
            return self._terminal_record(context)
        if self._is_stale(context):
            return self._fallback_record(context, {'kind': 'temporal', 'fallback': 'perception_stale'})
        features, evidence = temporal_features(context.observation, context.frame, self.clock)
        evidence = dict(evidence, kind='temporal', model_id=self.model.model_id,
                        asset_sha256=self.model.asset_sha256)
        if features is None:
            return self._fallback_record(context, evidence)
        available = self._candidates(context)
        hold_action = 'STOP' if math.hypot(*context.own_feedback.own_state.velocity_sl_m) > self.actor.motion.stop_speed_epsilon else 'WAIT'
        hold = next(candidate for candidate in available if candidate.action == hold_action)
        proceed = min((candidate for candidate in available if candidate.action == 'PROCEED'),
                      key=lambda c: abs(c.desired_speed_mps-self.actor.motion.desired_speed_mps))
        gap_safe = self._gap_safe(context, proceed)
        conflict = context.observation.public_map.conflict_s_m
        margin = context.observation.public_map.conflict_margin_m
        visible = [actor for actor in context.observation.observed_actors if actor.valid]
        released = all(min(p[0] for p in actor.box_vertices_sl_m) > conflict
                       or (abs(actor.velocity_sl_m[0]) <= self.actor.motion.stop_speed_epsilon
                           and max(p[0] for p in actor.box_vertices_sl_m) < conflict-margin)
                       for actor in visible)
        probability = self.model.probability(features)
        selected = proceed if gap_safe and (released or probability >= self.model.threshold) else hold
        scores = (CandidateScore(hold.candidate_id, True, 0., 0., 0., 0., 0., probability),
                  CandidateScore(proceed.candidate_id, gap_safe, 0., 0., 0., 0., 0., 1-probability))
        evidence = dict(evidence, features=features, proceed_probability=probability,
                        threshold=self.model.threshold, gap_safe=gap_safe, vehicle_released=released)
        return self._record(context, (hold, proceed), selected, scores, evidence=evidence)
