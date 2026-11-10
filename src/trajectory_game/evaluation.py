"""Task and temporary-goal events evaluated on actual feedback."""
from collections import deque
import math
from .contracts import TaskResult,EpisodeSummary
from .scenario import inside_goal
__all__=['TaskEvaluator']

class TaskEvaluator:
    def __init__(self,clock,evaluation_spec):self.clock=clock;self.settings=evaluation_spec
    def reset(self,scene):
        self.scene=scene;self.complete=set();self.counts={};self.counted=set();self.events=[];self.contacts=[];self.reason=None;self.frame=-1;self.episode='unbound'
        self.waiting={a.actor_id:0 for a in scene.actors};self.stagnant={a.actor_id:0 for a in scene.actors}
        self.history={a.actor_id:deque(maxlen=self.settings.get('stagnation_window_frames',40)) for a in scene.actors}
    def update(self,world,applied_intents):
        if world.frame<=self.frame:raise ValueError('evaluation frames must increase')
        self.frame=world.frame;self.episode=world.episode_id;new=[]
        for actor in self.scene.actors:
            state=world.actors[actor.actor_id];speed=math.hypot(*state.velocity_sl_m)
            self.waiting[actor.actor_id]+=int(world.frame>0 and speed<=actor.motion.stop_speed_epsilon)
            history=self.history[actor.actor_id];history.append(state.position_sl_m)
            if len(history)==history.maxlen and max(math.dist(history[0],p) for p in history)<=self.settings.get('stagnation_distance_m',.05):self.stagnant[actor.actor_id]+=1
            if self.reason is not None:
                continue
            active=applied_intents.get(actor.actor_id)
            targets=[(actor.task.final_goal,'final')]
            if active is not None:
                targets.extend((g,active.intent.intent_id) for g in actor.task.temporary_goals if g.goal_ref==active.intent.goal_ref)
                if active.intent.goal_snapshot is not None:
                    goal=active.intent.goal_snapshot
                    if goal.owner_actor_id!=actor.actor_id or goal.goal_ref!=active.intent.goal_ref or goal.kind!='temporary':
                        raise ValueError('invalid dynamic goal in evaluator')
                    targets.append((goal,active.intent.intent_id))
            for goal,version in targets:
                key=(actor.actor_id,version,goal.goal_ref)
                pass_line = goal.kind == 'final' and actor.task.completion_rule == 'past_goal_line'
                if pass_line:
                    line, lane = goal.region['center_sl_m']
                    reached = (min(point[0] for point in state.box_vertices_sl_m) >= line
                               and abs(state.position_sl_m[1]-lane) <= goal.region['radius_m'])
                else:
                    reached=inside_goal(state.position_sl_m,goal) and speed<=actor.motion.stop_speed_epsilon
                self.counts[key]=self.counts.get(key,0)+1 if reached else 0
                if self.counts[key]>=actor.task.dwell_frames and key not in self.counted:
                    self.counted.add(key)
                    event={'actor_id':actor.actor_id,'goal_ref':goal.goal_ref,'kind':goal.kind,'frame':world.frame,'intent_id':active.intent.intent_id if goal.kind=='temporary' else None}
                    if pass_line:
                        event['criterion'] = 'past_goal_line'
                    new.append(event);self.events.append(event)
                    if goal.kind=='final':self.complete.add(actor.actor_id)
        self.contacts.extend(world.contact_events)
        collision=next((e.event_kind for e in world.contact_events if e.event_kind=='contact'),None) or next((e.event_kind for e in world.contact_events if e.event_kind=='overlap'),None)
        if collision:self.reason=collision if self.reason not in ['contact'] else self.reason
        elif self.reason is None:
            if len(self.complete)==len(self.scene.actors):self.reason='complete'
            elif world.frame>=self.scene.timeout_frames:self.reason='timeout'
        statuses={a.actor_id:'complete' if a.actor_id in self.complete and (self.reason or a.task.completion_rule != 'past_goal_line')
                  else 'terminated' if self.reason else 'pending' for a in self.scene.actors}
        return TaskResult(world.frame,statuses,tuple(new),world.contact_events,self.reason or 'running',self.reason)
    def finish(self):
        participants={a.actor_id:{'complete':a.actor_id in self.complete,'goal_events':[e for e in self.events if e['actor_id']==a.actor_id],
            'waiting_s':self.waiting[a.actor_id]*self.clock.physics_step_ns/1e9,'stagnant_s':self.stagnant[a.actor_id]*self.clock.physics_step_ns/1e9} for a in self.scene.actors}
        return EpisodeSummary(self.episode,participants,self.reason or 'incomplete',None,self.frame+1,self.clock,
            {'contact_events':len(self.contacts),'goal_events':len(self.events)},self.settings['architecture_id'])
