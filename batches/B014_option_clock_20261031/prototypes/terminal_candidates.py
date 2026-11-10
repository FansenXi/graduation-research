"""Goal-aware speed profiles with the same bounded longitudinal dynamics."""
import base_planning as base


def terminal_candidates(scene,config,proposal_speed_mps=None):
    dt=config['dt_s'];braking=config['maximum_braking_mps2']
    terminal=config['ego_goal_s_m']+config['terminal_stop_offset_m'];lookahead=config['terminal_lookahead_s']
    def stopping_distance(speed):
        decrement=braking*dt;steps=int(speed/decrement);remaining=speed-steps*decrement
        return dt*(steps*speed-decrement*steps*steps*.5+remaining*.5)
    def cap(progress,speed,nominal):
        distance=max(0.,terminal-progress)
        def required(next_speed):
            return (speed+next_speed)*.5*dt+stopping_distance(next_speed)+next_speed*lookahead
        if required(nominal)<=distance:return nominal
        low=0.;high=nominal
        for _ in range(28):
            middle=(low+high)*.5
            if required(middle)<=distance:low=middle
            else:high=middle
        return low
    result=[]
    for original in base.candidates(scene,config,proposal_speed_mps):
        nominal=original.target_speed_mps;s=scene.ego_s_m;speed=scene.ego_speed_mps
        first_target=cap(s,speed,nominal);states=[(s,speed,0.)]
        for _ in range(config['horizon_steps']):
            target=cap(s,speed,nominal)
            acceleration=max(-braking,min(config['maximum_acceleration_mps2'],(target-speed)/dt))
            updated=max(0.,speed+acceleration*dt)
            s+=(speed+updated)*.5*dt;speed=updated;states.append((s,speed,acceleration))
        result.append(base.Candidate(original.name,first_target,tuple(states)))
    return result


def choose(scene,method,config,proposal_speed_mps=None):
    predict={'cv':base.constant_velocity,'response':base.response_forecast}[method]
    options=[]
    for candidate in terminal_candidates(scene,config,proposal_speed_mps):
        forecasts=predict(scene,candidate,config)
        options.append({'candidate':candidate,'forecasts':forecasts,'cost':base.cost(scene,candidate,forecasts,config)})
    return min(options,key=lambda x:x['cost']['total']),options
