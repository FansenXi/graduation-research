"""Track references with bounded walker commands or the verified PI controller."""
import math
from .contracts import ActuatorCommand
__all__=['MotionExecutor']

class MotionExecutor:
    def __init__(self,clock):self.clock=clock
    def reset(self,actor_spec):
        self.actor=actor_spec;self.integral=0.;self.last_heading=actor_spec.initial_state.body_heading_rad
    def command(self,plan,feedback,frame,*,measured_speed_mps=None):
        if plan.actor_id!=self.actor.actor_id or feedback.actor_id!=self.actor.actor_id or feedback.frame!=frame:raise ValueError('control actor/frame mismatch')
        apply=frame+self.clock.control_application_lag_frames
        if not plan.valid_from_frame<=apply<=plan.valid_until_frame:raise RuntimeError('motion plan expired or not yet applicable')
        sample=next((s for s in plan.samples if s.frame==apply),None)
        if sample is None:raise RuntimeError('motion plan lacks next-frame reference')
        if not all(math.isfinite(v) for v in [sample.speed_mps,sample.heading_rad]) or not 0<=sample.speed_mps<=self.actor.motion.max_speed_mps+1e-9:raise RuntimeError(f'invalid motion reference for {self.actor.actor_id}: speed={sample.speed_mps}, heading={sample.heading_rad}')
        speed=math.hypot(*feedback.own_state.velocity_sl_m);dt=self.clock.physics_step_ns/1e9
        diagnostic={'reference_speed_mps':sample.speed_mps,'reference_heading_rad':sample.heading_rad}
        if measured_speed_mps is not None:
            if (self.actor.kind == 'pedestrian' or isinstance(measured_speed_mps,bool)
                    or not isinstance(measured_speed_mps,(int,float)) or not math.isfinite(measured_speed_mps)
                    or measured_speed_mps < 0):
                raise ValueError('invalid measured longitudinal speed')
            diagnostic['measured_speed_mps']=measured_speed_mps
        if self.actor.kind=='pedestrian':
            motion=self.actor.motion
            request = sample.walker_command_speed_mps
            if request is None:
                request = sample.speed_mps
            if not math.isfinite(request) or not 0 <= request <= motion.max_speed_mps + 1e-9:
                raise RuntimeError(f'invalid walker speed request for {self.actor.actor_id}: {request}')
            desired=max(speed-motion.deceleration_limit*dt,min(speed+motion.acceleration_limit*dt,request))
            delta=(sample.heading_rad-self.last_heading+math.pi)%(2*math.pi)-math.pi
            angle=self.last_heading+max(-motion.heading_rate_limit*dt,min(motion.heading_rate_limit*dt,delta));self.last_heading=angle
            values={'speed_mps':max(0.,desired),'heading_rad':angle,'direction_sl':(math.cos(angle),math.sin(angle)),'jump':False}
            diagnostic['rate_limited']=abs(desired-request)>1e-9
            kind='walker'
        else:
            cfg=self.actor.executor;target=sample.speed_mps
            control_speed=speed if measured_speed_mps is None else measured_speed_mps
            error=target-control_speed;before=self.integral
            kp=cfg['throttle_gain'];kb=cfg['brake_gain'];ki=cfg['integral_gain'];limit=cfg['integral_limit'];upper=cfg['maximum_throttle']
            hold=target<=cfg['stop_hold_target_limit_mps'];saturated=False
            if hold:self.integral=0.;throttle=0.;brake=cfg['stop_hold_brake']
            else:
                proposed=max(-limit,min(limit,self.integral+error*dt))
                effort=kp*error+ki*proposed;lower=-cfg['maximum_brake']*kp/kb
                saturated=(effort>upper and error>0) or (effort<lower and error<0)
                if not saturated:self.integral=proposed
                effective=error+ki/kp*self.integral
                throttle=max(0.,min(upper,kp*effective));brake=max(0.,min(cfg['maximum_brake'],-kb*effective))
            steer = 0.
            if cfg['kind'] == 'vehicle_pi_steer':
                state = feedback.own_state
                heading_error = (sample.heading_rad-state.body_heading_rad+math.pi)%(2.*math.pi)-math.pi
                lateral_error = sample.position_sl_m[1]-state.position_sl_m[1]
                if self.actor.kind == 'bicycle':
                    along_error = sample.position_sl_m[0]-state.position_sl_m[0]
                    lateral_error = lateral_error*math.cos(sample.heading_rad)-along_error*math.sin(sample.heading_rad)
                correction = math.atan2(cfg['steering_gain_per_m']*lateral_error,
                                        cfg['steering_soft_speed_mps']+speed)
                request = (heading_error+correction)/cfg['max_wheel_angle_rad']
                steer = max(-cfg['steer_limit'], min(cfg['steer_limit'], request))
                diagnostic.update(lateral_error_m=lateral_error, heading_error_rad=heading_error,
                                  steering_request=request, steering_limited=steer != request)
            if 'model_steer' in plan.evidence:
                steer = plan.evidence['model_steer']
                if not math.isfinite(steer) or not -1. <= steer <= 1.:
                    raise ValueError('invalid model steering command')
            values={'throttle':throttle,'brake':brake,'steer':steer,'hand_brake':False,'reverse':False}
            diagnostic.update(integral_before=before,integral_after=self.integral,stationary_hold=hold,integration_blocked_by_saturation=saturated)
            kind='vehicle'
        return ActuatorCommand(self.actor.actor_id,f'{self.actor.actor_id}.control.{frame}',plan.plan_id,plan.intent_id,frame,apply,apply,kind,values,diagnostic)
