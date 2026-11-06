import numpy as np
import pytest
from diagnose_pilot_candidates import rephase

def test_rephase_identity_constant_motion_and_delayed_origin():
 t=np.arange(1,81)*.1;paths=np.array([np.c_[2*t,-t]])
 np.testing.assert_allclose(rephase(paths,1.,0.),paths[:,:30],atol=1e-12)
 np.testing.assert_allclose(rephase(paths,1.,-.5),paths[:,:30],atol=1e-12)
 delayed=rephase(paths,1.,.5)
 np.testing.assert_allclose(delayed[:,:5],0,atol=1e-12)
 np.testing.assert_allclose(delayed[:,5:],paths[:,:25],atol=1e-12)

def test_rephase_rejects_extrapolation_beyond_native_horizon():
 with pytest.raises(ValueError):rephase(np.zeros((6,30,2)),1.5,0.)

def test_float32_native_and_identity_retiming_use_identical_score_precision():
 from diagnose_pilot_candidates import best
 rng=np.random.default_rng(3);paths=rng.normal(size=(6,80,2)).astype(np.float32);gt=rng.normal(size=(80,2)).astype(np.float32)
 assert best(paths,gt)["ADE_m"]==pytest.approx(best(rephase(paths,1.,0.),gt)["ADE_m"],abs=1e-12)
