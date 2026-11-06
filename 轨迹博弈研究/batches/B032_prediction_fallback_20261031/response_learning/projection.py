"""Causal route and speed projection for learned response points."""
import numpy as np


def project(history,predictions,config):
    history=np.asarray(history,dtype=np.float32);predictions=np.asarray(predictions,dtype=np.float32)
    if history.ndim!=2 or history.shape[1]!=39 or predictions.shape!=(len(history),30,2) or not np.isfinite(history).all() or not np.isfinite(predictions).all():
        raise ValueError('Finite matched public history and response points required')
    output=np.empty_like(predictions);families=['vehicle_merge','pedestrian_cross','bicycle_cross']
    for index,(h,raw) in enumerate(zip(history,predictions)):
        family=families[int(np.argmax(h[:3]))];initial_y=float(h[-3]);current_s=0.;current_y=initial_y
        limit=config['maximum_speed_mps'][family]*config['dt_s'];goal=min(initial_y,config['crossing_goal_y_m'])
        for step,(ds,dy) in enumerate(raw):
            if family=='vehicle_merge':
                target_s=max(current_s,float(ds));requested_y=initial_y+float(dy)
                target_y=max(current_y,min(0.,requested_y)) if initial_y<=0 else min(current_y,max(0.,requested_y))
            else:
                target_s=0.;target_y=max(goal,min(current_y,initial_y+float(dy)))
            delta=np.asarray([target_s-current_s,target_y-current_y],dtype=np.float64);distance=float(np.linalg.norm(delta))
            if distance>limit:delta*=limit/distance
            current_s+=float(delta[0]);current_y+=float(delta[1]);output[index,step]=[current_s,current_y-initial_y]
    return output
