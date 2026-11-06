"""Six motion-state candidates with controlled immediate versus delayed transitions."""
import numpy as np
from causal_baselines import history_positions,position_history_statistics


def transition_bank(history,future_steps,config,delayed=True):
    stats=position_history_statistics(history_positions(history),config['dt_s'])
    return transition_paths(stats,future_steps,config,delayed)


def transition_paths(stats,future_steps,config,delayed=True):
    velocity=stats['recent_velocity'];n=len(velocity);dt=config['dt_s'];mid=(np.arange(future_steps)+.5)*dt
    low=stats['speed']<config['low_history_speed_upper_mps']
    result=np.empty((n,6,future_steps,2),np.float64)
    result[:,0]=velocity[:,None]*((np.arange(future_steps)+1)*dt)[None,:,None]
    for m in range(1,6):
        past_low=config['low_history_modes'][m-1];past_moving=config['moving_history_modes'][m-1]
        low_delay=past_low['delay_s'] if delayed else 0.
        blend=np.clip((mid-low_delay)/config['start_transition_s'],0,1)
        desired=np.asarray(past_low['direction_target_local'])*config['start_speed_mps']
        low_velocity=velocity[low,None]*(1.-blend[None,:,None])+desired[None,None]*blend[None,:,None]
        result[low,m]=np.cumsum(low_velocity*dt,axis=1)
        delay=past_moving['delay_s'] if delayed else 0.
        if past_moving['kind']=='stop':
            gain=1.-np.clip((mid-delay)/config['stop_transition_s'],0,1)
            moving_velocity=velocity[~low,None]*gain[None,:,None]
        elif past_moving['kind']=='reverse':
            gain=1.-2.*np.clip((mid-delay)/config['reverse_transition_s'],0,1)
            moving_velocity=velocity[~low,None]*gain[None,:,None]
        else:
            angle=np.deg2rad(past_moving['angle_deg'])*np.clip((mid-delay)/config['turn_transition_s'],0,1)
            vx,vy=velocity[~low,0,None],velocity[~low,1,None]
            moving_velocity=np.stack([vx*np.cos(angle)-vy*np.sin(angle),vx*np.sin(angle)+vy*np.cos(angle)],axis=-1)
        result[~low,m]=np.cumsum(moving_velocity*dt,axis=1)
    if not np.isfinite(result).all():raise ValueError('Invalid transition candidate')
    return result
