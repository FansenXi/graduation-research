"""The only owner of an NPC's formal reaction delay."""
from dataclasses import replace
from .contracts import ActiveIntent, PendingIntent, SchedulerSnapshot
__all__=['IntentScheduler']

class IntentScheduler:
    def __init__(self,clock):self.clock=clock
    def reset(self,initial_intent,delay_spec,rng):
        if initial_intent.sequence!=0 or initial_intent.action!='WAIT':raise ValueError('initial intent must be WAIT sequence zero')
        self.actor_id=initial_intent.actor_id;self.delay=delay_spec;self.rng=rng
        self.active=ActiveIntent(initial_intent,0,0);self.pending=[];self.last_frame=-1;self.last_submitted=0
    def submit(self,intent,frame):
        if intent.actor_id!=self.actor_id or intent.proposed_frame>frame:raise ValueError('intent actor/time mismatch')
        if intent.sequence<=self.last_submitted:return
        if self.delay.kind=='fixed':delay=self.delay.frames
        else:
            u=self.rng.uniform(self.actor_id,intent.proposed_frame,'reaction_delay',intent.sequence)
            cumulative=0.;delay=self.delay.values[-1]
            for value,p in zip(self.delay.values,self.delay.probabilities):
                cumulative+=p
                if u<cumulative:delay=value;break
        if delay<1:raise ValueError('NPC delay must be at least one physical frame')
        self.pending.append(PendingIntent(intent,frame+delay,delay));self.last_submitted=intent.sequence
    def advance(self,frame):
        if frame<self.last_frame:raise ValueError('scheduler frame moved backwards')
        due=[p for p in self.pending if p.eligible_frame<=frame and p.intent.sequence>self.active.intent.sequence]
        if due:
            chosen=max(due,key=lambda p:p.intent.sequence)
            self.active=ActiveIntent(chosen.intent,frame,0)
        self.pending=[p for p in self.pending if p.intent.sequence>self.active.intent.sequence]
        self.active=replace(self.active,age_frames=frame-self.active.activated_frame)
        self.last_frame=frame
        return self.active
    def snapshot(self):
        return SchedulerSnapshot(self.actor_id,self.last_frame,self.active,tuple(self.pending))
