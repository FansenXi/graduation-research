import numpy as np
from audit_score_summary import direct_episodes,direct_confirmation,nested_event_mean
from temporal_thresholds import false_episode_curve


def test_independent_event_averages_are_class_and_event_balanced():
    rows=[dict(event_id='a',event_type='start')]*3+[dict(event_id='b',event_type='start'),dict(event_id='c',event_type='stop')]
    assert nested_event_mean(rows,[1,1,1,3,10])==6


def test_direct_episode_scan_agrees_with_range_histogram_and_disabled_state():
    units=np.array([0,0,0,0,1]);times=np.array([0,100000,200000,1000000,0]);p=np.array([.9,.1,.9,.9,.9]);y=np.array([0,0,0,-1,0]);grid=np.array([0.,.5,1.])
    curve=false_episode_curve(units,times,p,y,grid)
    for i,threshold in enumerate(grid):assert direct_episodes(units,times,p,y,threshold,True)[0]==curve['episodes'][i]
    assert direct_episodes(units,times,p,y,.5,False)[0]==0
    assert direct_confirmation(np.array([-400000,-300000,-200000]),np.ones(3),.5)==(0,2)
