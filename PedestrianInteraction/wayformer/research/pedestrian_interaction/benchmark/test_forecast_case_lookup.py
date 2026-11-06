import pytest
from render_forecast_cases import select_prediction_chunk, insert_gaps
import numpy as np


def test_interleaved_ranks_with_overlapping_index_ranges():
    rows=[dict(rank=0,world_size=2,first_index=0,last_index=6,path='rank0'),
          dict(rank=1,world_size=2,first_index=1,last_index=7,path='rank1')]
    assert select_prediction_chunk(2,rows)['path']=='rank0'
    assert select_prediction_chunk(3,rows)['path']=='rank1'
    with pytest.raises(ValueError,match='exactly one'):
        select_prediction_chunk(9,rows)
    with pytest.raises(ValueError,match='exactly one'):
        select_prediction_chunk(2,rows+rows[:1])


def test_probability_trace_does_not_bridge_missing_observations():
    x,y=insert_gaps([0,.1,.5,.6],[1,1,0,0])
    assert np.isnan(x[2]) and np.isnan(y[2])
    assert np.array_equal(x[np.isfinite(x)],[0,.1,.5,.6])
