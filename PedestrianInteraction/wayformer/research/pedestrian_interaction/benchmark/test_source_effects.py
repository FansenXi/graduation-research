import numpy as np
import pytest
from analyze_source_effects import reciprocal_key_weights, paired_cluster_effect


def test_repeated_keys_have_unit_mass_and_cross_group_guard():
    weights, counts=reciprocal_key_weights(np.array([11,11,12,13,13,13]),np.array([0,0,1,1,1,1]))
    assert np.allclose(weights,[.5,.5,1.,1/3,1/3,1/3])
    assert np.isclose(weights.sum(),3) and counts['extra_observations']==3
    with pytest.raises(ValueError,match='source groups'):
        reciprocal_key_weights(np.array([11,11]),np.array([0,1]))


def test_paired_clusters_preserve_constant_model_difference():
    x=np.arange(20.).reshape(10,1,2)
    x=np.concatenate([x,x-2],axis=1)
    result=paired_cluster_effect(x,np.repeat([0,1],5),np.ones(10),2,0,100,7,[.025,.975])
    assert np.allclose(result['paired_delta'][1],[-2,-2])
    assert np.allclose(result['paired_cluster_percentile_interval'][1],[[-2,-2],[-2,-2]])
    assert result['valid_draws']==100


def test_class_macro_reweights_every_resampled_cluster():
    # Three A events in group0, one A and one B event in group1: class balance differs by source.
    classes=np.array(['A','A','A','A','B']);groups=np.array([0,0,0,1,1])
    x=np.zeros((5,2,1));x[:,1,0]=[0,0,0,4,10]
    result=paired_cluster_effect(x,groups,np.ones(5),2,0,1000,9,[0,1],classes)
    assert np.isclose(result['mean'][1,0],5.5)
    assert np.isclose(result['source_group_macro'][1,0],6.)
    assert result['dropped_draws']>0 # Draws without group1 lack class B.
    assert np.allclose(result['paired_cluster_percentile_interval'][1,0],[5.5,7.])
