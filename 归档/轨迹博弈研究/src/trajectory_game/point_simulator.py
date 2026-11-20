"""CPU reference world using the same messages and control application frames."""
from dataclasses import replace
import math
from .contracts import ActorState, WorldFrame, ExecutionFeedback, ContactEvent, CleanupReceipt
from .scenario import rectangle_vertices, overlap_area_m2, validate_scene
__all__=['PointSimulator']

class PointSimulator:
    def __init__(self,clock):self.clock=clock;self.closed=True
    def reset(self,scene):
        validate_scene(scene);self.scene=scene;self.specs={a.actor_id:a for a in scene.actors};self.frame=-scene.warmup_frames;self.native=0;self.pending=None;self.closed=False
        self.states={}
        for a in scene.actors:
            p=a.initial_state;v=math.hypot(*p.velocity_sl_m)
            self.states[a.actor_id]=ActorState(a.actor_id,p.position_sl_m,p.velocity_sl_m,p.body_heading_rad,math.atan2(p.velocity_sl_m[1],p.velocity_sl_m[0]) if v>=a.motion.motion_heading_min_speed_mps else None,rectangle_vertices(p.position_sl_m,a.point_half_extent_m,p.body_heading_rad))
        self.feedback={k:ExecutionFeedback(k,self.frame,s) for k,s in self.states.items()}
        return self._world(())
    def _world(self,events):
        return WorldFrame('unbound',self.frame,self.native,self.frame*self.clock.physics_step_ns,self.states,self.feedback,events)
    def apply_batch(self,commands):
        if self.closed or self.pending is not None:raise RuntimeError('simulator closed or batch already pending')
        keys=[c.actor_id for c in commands]
        if len(keys)!=len(set(keys)) or set(keys)!=set(self.states):raise ValueError('one command per live actor required')
        if any(c.issued_frame!=self.frame or c.apply_frame!=self.frame+1 for c in commands):raise ValueError('control application frame mismatch')
        self.pending={c.actor_id:c for c in commands}
    def tick(self):
        if self.closed:raise RuntimeError('simulator closed')
        if self.frame>=0 and self.pending is None:raise RuntimeError('formal tick requires a full batch')
        self.frame+=1;self.native+=1;dt=self.clock.physics_step_ns/1e9;states={};feedback={}
        for key,old in self.states.items():
            actor=self.specs[key];command=self.pending.get(key) if self.pending else None;speed=math.hypot(*old.velocity_sl_m);heading=old.motion_heading_rad if old.motion_heading_rad is not None else old.body_heading_rad
            if command is not None:
                values=command.control_values
                if command.control_type=='walker':speed=values['speed_mps'];heading=values['heading_rad']
                elif command.control_type=='vehicle':
                    accel=actor.motion.acceleration_limit*values['throttle']/actor.executor['maximum_throttle']-actor.motion.deceleration_limit*values['brake']/actor.executor['maximum_brake']
                    speed=max(0.,speed+accel*dt)
                    if actor.executor['kind'] == 'vehicle_pi_steer':
                        wheel_angle = values['steer']*actor.executor['max_wheel_angle_rad']
                        heading += speed*math.tan(wheel_angle)*dt/actor.executor['wheelbase_m']
                        heading = (heading+math.pi)%(2.*math.pi)-math.pi
                else:raise ValueError('unsupported point control type')
            velocity=(speed*math.cos(heading),speed*math.sin(heading));position=tuple(old.position_sl_m[i]+velocity[i]*dt for i in range(2))
            body=heading if speed>0 else old.body_heading_rad
            state=ActorState(key,position,velocity,body,heading if speed>=actor.motion.motion_heading_min_speed_mps else None,rectangle_vertices(position,actor.point_half_extent_m,body));states[key]=state
            error={} if command is None else {'speed_mps':speed-command.saturation['reference_speed_mps']}
            feedback[key]=ExecutionFeedback(key,self.frame,state,command.command_id if command else None,command.control_values if command else {},error)
        self.states=states;self.feedback=feedback;self.pending=None;events=[];keys=sorted(states)
        for i,key in enumerate(keys):
            for other in keys[i+1:]:
                area=overlap_area_m2(states[key].box_vertices_sl_m,states[other].box_vertices_sl_m)
                if area>1e-10:events.append(ContactEvent(self.frame,(key,other),'overlap',{'area_m2':area,'backend':'point'}))
        return self._world(tuple(events))
    def close(self):
        keys=tuple(getattr(self,'states',{}));self.closed=True;self.pending=None
        return CleanupReceipt(keys,keys,(),0)
