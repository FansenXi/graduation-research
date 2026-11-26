import numpy as np
import pytest
from temporal_thresholds import false_episode_curve,sustained_strength,choose_episode_threshold
from event_metrics import false_alarm_episodes,sustained_warning


def test_episode_rate_can_increase_with_threshold_and_matches_original():
    t=np.array([0,100000,200000]);p=np.array([.9,.1,.9]);y=np.zeros(3);grid=np.array([0.,.05,.5,1.])
    curve=false_episode_curve(np.zeros(3),t,p,y,grid)
    assert curve['episodes'].tolist()==[1,1,2,0]
    for i,threshold in enumerate(grid):assert curve['episodes'][i]==false_alarm_episodes([0]*3,t,p,y,threshold,.1,.15)['episodes']


def test_vector_episode_curve_preserves_gaps_unknowns_and_units():
    rng=np.random.default_rng(24);grid=np.linspace(0,1,101);unit=np.repeat(np.arange(5),40);t=np.tile(np.arange(40)*100000,5);t[80:100]+=40000
    p=rng.random(len(t));y=rng.choice([-1,0,1],len(t));p[y==-1]=np.nan
    curve=false_episode_curve(unit,t,p,y,grid)
    for i,threshold in enumerate(grid):
        expected=false_alarm_episodes(unit,t,p,y,threshold,.1,.15)
        assert curve['episodes'][i]==expected['episodes']
    with pytest.raises(ValueError):false_episode_curve([0,0],[0,0],[.1,.2],[0,0],grid)


def test_strength_matches_causal_confirmation_and_respects_actual_time():
    t=np.array([-500000,-400000,-300001,-200000,-100000]);p=np.array([.8,.7,.9,.6,.9]);strength=sustained_strength(t,p)
    assert strength==pytest.approx(.6)
    for threshold in [.5,.6,.7,.8]:assert sustained_warning(t,p,0,50000,threshold,.2,.15)['detected']==(strength>=threshold)
    assert sustained_strength([-2000000,-1000000,-500000],[1,1,1]) is None


def test_threshold_selection_uses_episode_budget_and_observable_event_recall():
    grid=np.array([0.,.5,1.]);curve=dict(rates=np.array([5.,.4,.0]));result=choose_episode_threshold(grid,curve,[.6,.9],.5)
    assert result['enabled'] and result['threshold']==.5 and result['development_recall']==1.
    assert choose_episode_threshold(grid,dict(rates=np.ones(3)),[.8],.1)['enabled'] is False
