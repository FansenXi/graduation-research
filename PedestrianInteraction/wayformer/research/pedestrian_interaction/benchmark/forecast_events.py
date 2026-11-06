"""Forecast adapters with complete query-specific confirmation and strict interval endpoints."""
import numpy as np
from causal_baselines import history_positions
from forecast_motion_kernel import forecast_motion_batch
from motion_events import extract_motion_events

KINDS = ('start','stop','turn','reverse')


def kernel_parameters(rules):
    dt = rules['dt_s']
    if dt != .1 or rules['motion_speed_window_s'] != 1.:raise ValueError('Adapter requires the frozen 10Hz one-second motion rule')
    return (np.asarray([dt,rules['low_motion_speed_upper_mps'],rules['moving_speed_lower_mps'],round(rules['minimum_low_state_duration_s']/dt),
        round(rules['minimum_moving_state_duration_s']/dt),round(rules['low_subwindow_s']/dt),round(rules['boundary_search_padding_s']/dt),
        rules['minimum_fit_observations'],rules['low_radius_noise_multiplier'],rules['boundary_support_cost_multiplier'],rules['numeric_epsilon']],np.float64),
        rules['turn_angle_lower_deg'],rules['reverse_angle_lower_deg'],rules['direction_min_speed_mps'],round(rules['minimum_direction_support_s']/dt),
        rules['direction_peak_tolerance_deg'],round(rules['candidate_cluster_gap_s']/dt))


def motion_events_for_modes(history, trajectories, horizon_s, rules, confirmation_s=2.):
    xy = history_positions(history);future = np.asarray(trajectories,dtype=np.float64)
    need = round((horizon_s+confirmation_s)/rules['dt_s'])
    if future.ndim != 4 or future.shape[0] != len(xy) or future.shape[-1] != 2 or future.shape[2] < need:raise ValueError('Native trajectory cannot confirm the requested event horizon')
    if not np.isfinite(future[:,:,:need]).all():raise ValueError('Nonfinite forecast trajectory')
    n,k = future.shape[:2];joined = np.concatenate([np.broadcast_to(xy[:,None],(n,k,21,2)),future[:,:,:need]],axis=2).reshape(n*k,21+need,2)
    present,ambiguous,onset = forecast_motion_batch(joined,float(horizon_s),*kernel_parameters(rules))
    return dict(present=present.reshape(n,k,4),ambiguous=ambiguous.reshape(n,k,4),onset=onset.reshape(n,k,4,3))


def legacy_motion_query(joined_xy,horizon_s,rules):
    """Uncompiled source-rule oracle for parity validation on regular-grid context."""
    state = np.zeros((len(joined_xy),9));state[:,:2] = joined_xy;state[:,-1] = 1
    t = np.arange(-20,len(joined_xy)-20,dtype=np.int64)*100000;flags = np.zeros(len(t),np.uint16);unknown = []
    events,_ = extract_motion_events(t,state,flags,flags,rules,unknown)
    present = np.zeros(4,bool);ambiguous = np.zeros(4,bool);onset = np.full((4,3),np.nan)
    for event in unknown:
        if event['event_time_upper_us'] > 0 and event['event_time_lower_us'] <= round(horizon_s*1e6):
            for kind in event['uncertain_event_types']:ambiguous[KINDS.index(kind)] = True
    for kind_index,kind in enumerate(KINDS):
        rows = sorted([e for e in events if e['event_type']==kind],key=lambda e:e['event_time_us']);groups = []
        for e in rows:
            if not groups or e['event_time_us']-groups[-1][0]['event_time_us'] > (300000 if kind in ['start','stop'] else 0):groups.append([e])
            else:groups[-1].append(e)
        for group in groups:
            lower = min(e['event_time_lower_us'] for e in group);upper = max(e['event_time_upper_us'] for e in group)
            center = group[(len(group)-1)//2]['event_time_us']
            if upper > 0 and lower <= round(horizon_s*1e6):ambiguous[kind_index] = True
            if lower > 0 and upper <= round(horizon_s*1e6):
                if not present[kind_index] or center/1e6 < onset[kind_index,0]:onset[kind_index] = np.asarray([center,lower,upper])/1e6
                present[kind_index] = True
    ambiguous[present] = False
    return present,ambiguous,onset


def mode_probabilities(logits):
    logits = np.asarray(logits,dtype=np.float64)
    if logits.ndim != 2 or not np.isfinite(logits).all():raise ValueError('Finite mode logits required')
    values = np.exp(logits-logits.max(axis=1,keepdims=True));return values/values.sum(axis=1,keepdims=True)


def event_probabilities(mode_result,probabilities):
    weights = np.asarray(probabilities,dtype=np.float64)
    if weights.shape != mode_result['present'].shape[:2] or not np.allclose(weights.sum(axis=1),1.) or (weights<0).any():raise ValueError('Invalid declared mode probabilities')
    return dict(probability=(mode_result['present']*weights[:,:,None]).sum(axis=1),
                boundary_or_unresolved_mass=(mode_result['ambiguous']*weights[:,:,None]).sum(axis=1))
