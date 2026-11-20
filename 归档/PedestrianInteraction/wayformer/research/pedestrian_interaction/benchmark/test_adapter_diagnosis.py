import numpy as np
from diagnose_adapter_consistency import query_source
from forecast_events import legacy_motion_query
from test_forecast_events import path, rules


def test_source_clock_query_preserves_regular_grid_oracle_under_epoch_translation():
    for kind in ['start','stop','turn','walk','jump']:
        xy=path(kind,future_steps=50,noise=.002);state=np.zeros((len(xy),9));state[:,:2]=xy;state[:,-1]=1
        anchor=1700000000000000;t=anchor+np.arange(-20,51,dtype=np.int64)*100000;flags=np.zeros(len(t),np.uint16)
        present,ambiguous,_=legacy_motion_query(xy,3,rules())
        expected=np.where(present,1,np.where(ambiguous,-1,0))
        np.testing.assert_array_equal(query_source(t,state,flags,flags,anchor,3,rules()),expected)
