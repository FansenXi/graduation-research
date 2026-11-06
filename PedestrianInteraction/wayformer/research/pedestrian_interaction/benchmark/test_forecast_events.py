import json
from pathlib import Path
import numpy as np
import pytest
from forecast_events import motion_events_for_modes, legacy_motion_query, event_probabilities, mode_probabilities
from forecast_motion_kernel import forecast_motion_batch
from forecast_events import kernel_parameters


def rules():return json.loads((Path(__file__).resolve().parents[1]/'configs/motion_event_rule_v2.json').read_text())


def path(kind, future_steps=80, onset=.5, speed=1., angle=np.pi/2, noise=0., seed=1):
    time=np.arange(-20,future_steps+1)*.1;d=time-onset;xy=np.zeros((len(time),2))
    if kind=='start':xy[:,0]=speed*np.maximum(d,0)
    elif kind=='stop':xy[:,0]=speed*np.minimum(d,0)
    elif kind=='turn':xy[:,0]=speed*(np.minimum(d,0)+np.maximum(d,0)*np.cos(angle));xy[:,1]=speed*np.maximum(d,0)*np.sin(angle)
    elif kind=='walk':xy[:,0]=speed*time
    elif kind=='accelerate':xy[:,0]=speed*time+.1*time*time
    elif kind=='jump':xy[:,0]=(d>=0)*speed
    xy+=np.random.default_rng(seed).normal(0,noise,xy.shape);xy-=xy[20]
    return xy


def history(xy):
    h=np.zeros((1,20,12));h[0,:,:2]=xy[:20];h[0,:,2:4]=xy[1:21];return h


@pytest.mark.parametrize('kind,kindex',[('start',0),('stop',1),('turn',2)])
def test_delayed_event_and_strict_current_boundary(kind,kindex):
    xy=path(kind,onset=.5);result=motion_events_for_modes(history(xy),xy[None,None,21:],1,rules())
    assert result['present'][0,0,kindex]
    assert abs(result['onset'][0,0,kindex,0]-.5)<.11
    if kind=='start':
        immediate=path('start',onset=0);r=motion_events_for_modes(history(immediate),immediate[None,None,21:],1,rules())
        assert not r['present'][0,0,0] and r['ambiguous'][0,0,0]


def test_query_confirmation_and_unused_tail_do_not_leak():
    xy=path('start');future=xy[None,None,21:].copy();a=motion_events_for_modes(history(xy),future,1,rules())
    future[:,:,30:]=np.nan;b=motion_events_for_modes(history(xy),future,1,rules())
    np.testing.assert_array_equal(a['present'],b['present'])
    with pytest.raises(ValueError):motion_events_for_modes(history(xy),np.zeros((1,6,65,2)),6,rules())


def test_probabilities_and_ambiguity_mass_keep_native_candidates():
    result=dict(present=np.array([[[1,0,0,0],[0,0,0,0]]],bool),ambiguous=np.array([[[0,0,0,0],[0,1,0,0]]],bool))
    weights=mode_probabilities(np.log([[.3,.7]]));p=event_probabilities(result,weights)
    np.testing.assert_allclose(p['probability'],[[.3,0,0,0]])
    np.testing.assert_allclose(p['boundary_or_unresolved_mass'],[[0,.7,0,0]])


def test_compiled_kernel_matches_source_detector_for_diverse_forecasts():
    config=rules();random=np.random.default_rng(1701);cases=[]
    for i in range(384):
        kind=['start','stop','turn','walk','accelerate','jump','stationary'][i%7]
        cases.append(path(kind,future_steps=50,onset=random.uniform(-.4,3.8),speed=random.uniform(.05,2.5),
                          angle=random.uniform(.1,np.pi),noise=[0.,.002,.02][i%3],seed=i))
    joined=np.stack(cases);a,b,c=forecast_motion_batch(joined,3.,*kernel_parameters(config))
    for i,xy in enumerate(joined):
        expected=legacy_motion_query(xy,3.,config)
        np.testing.assert_array_equal(a[i],expected[0],err_msg=str(i))
        np.testing.assert_array_equal(b[i],expected[1],err_msg=str(i))
        np.testing.assert_allclose(c[i],expected[2],atol=1e-8,equal_nan=True,err_msg=str(i))
