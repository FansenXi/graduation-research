import json
from pathlib import Path
import numpy as np
from timed_transition_bank import transition_bank
from forecast_events import motion_events_for_modes


def history(speed):
    t=np.arange(-20,1)*.1;xy=np.stack([np.zeros(21),speed*t],axis=-1)
    h=np.zeros((1,20,12));h[0,:,:2]=xy[:-1];h[0,:,2:4]=xy[1:];h[0,:,4:6]=[0,speed]
    return h


def config():return json.loads((Path(__file__).parents[1]/'configs/timed_transition_bank_v1.json').read_text())


def test_mode_zero_is_cv_and_delayed_low_modes_wait():
    c=config();h=history(0);delayed=transition_bank(h,80,c,True);immediate=transition_bank(h,80,c,False)
    assert delayed.shape==(1,6,80,2) and np.array_equal(delayed[:,0],immediate[:,0])
    assert np.allclose(delayed[0,1,:5],0) and immediate[0,1,4,1]>.1
    assert delayed[0,1,29,1]>delayed[0,2,29,1]
    assert np.isclose(c['start_speed_mps'],1.1200419664382935)


def test_moving_modes_keep_velocity_until_delay_and_include_future_events():
    c=config();h=history(1.1);delayed=transition_bank(h,80,c,True);immediate=transition_bank(h,80,c,False)
    assert np.allclose(delayed[0,0,:,1],np.arange(1,81)*.11)
    assert np.allclose(delayed[0,1,:5],delayed[0,0,:5])
    assert delayed[0,1,29,1]>immediate[0,1,29,1]
    rules=json.loads((Path(__file__).parents[1]/'configs/motion_event_rule_v2.json').read_text())
    events=motion_events_for_modes(h,delayed,3.,rules)
    assert events['present'][0,:,1].any() # stop
    assert events['present'][0,:,2].any() # turn
    assert events['present'][0,:,3].any() # reverse


def test_low_start_has_complete_future_event_and_integration_is_continuous():
    c=config();h=history(0);p=transition_bank(h,80,c,True)
    rules=json.loads((Path(__file__).parents[1]/'configs/motion_event_rule_v2.json').read_text())
    assert motion_events_for_modes(h,p,3.,rules)['present'][0,:,0].any()
    increments=np.diff(np.concatenate([np.zeros((1,6,1,2)),p],axis=2),axis=2)
    assert np.linalg.norm(increments,axis=-1).max()<=c['start_speed_mps']*.1+1e-10
