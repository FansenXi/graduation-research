import numpy as np
from summarize_motion_scores import weighted_mean,event_series,warning_outcome


def test_event_series_uses_query_containment_known_positives_and_actual_confirmation():
    t=np.arange(-5,0,dtype=np.int64)*100000;n=len(t)
    data=dict(timestamp_us=t,event_probability=np.full((n,1,3,4),.8),reference_event_labels=np.ones((n,2,3,4),np.int8))
    e=dict(event_id='e',clip='clip',track_id=7,source_group='g',event_time_lower_us=0,event_time_upper_us=100000)
    series={(0,7):np.arange(n)};codes={'clip':0};policy=dict(sustain_s=.2,max_gap_s=.15);decision=dict(enabled=True,threshold=.5)
    a,b=event_series(e,data,series,codes,1,0,1,0);np.testing.assert_array_equal(a,t)
    result,records=warning_outcome([e],data,series,codes,1,0,1,0,decision,policy)
    assert result['observable_events']==1 and result['detected_events']==1
    assert records[0]['confirmed_at_us']==-300000 and records[0]['lead_lower_s']==.3
    data['reference_event_labels'][2,:,0,0]=-1
    result,_=warning_outcome([e],data,series,codes,1,0,1,0,decision,policy)
    assert result['observable_events']==0 and result['detected_events']==0


def test_event_weights_preserve_conditional_means_and_empty_cells():
    np.testing.assert_allclose(weighted_mean([[1,2],[5,6]],[.75,.25]),[2,3])
    assert weighted_mean([],[]) is None
