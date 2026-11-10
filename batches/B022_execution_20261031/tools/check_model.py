"""Check NNLS optimality, physical invariants and the candidate time grid."""
from pathlib import Path
import hashlib
import json
import math
import sys

import numpy as np

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
from execution_model import ActuatorModel, fit_nonnegative, interpolate, nominal_states


def main():
    rng = np.random.default_rng(17)
    matrix = rng.normal(size=(120, 5)); truth = np.array([3., 10., .1, 0., .2])
    coefficients, proof = fit_nonnegative(matrix, matrix @ truth)
    assert np.max(np.abs(np.asarray(coefficients) - truth)) < 1e-9
    zero, certificate = fit_nonnegative(np.abs(matrix), -np.ones(120))
    assert zero == (0.,) * 5 and certificate['KKT_optimality'] == 'passed'
    inert = ActuatorModel((0.,) * 5)
    states = inert.rollout(2., 1., [6., 0., 3.])
    assert all(abs(s[0] - (2. + i * .2)) < 1e-10 and s[1] == 1. for i, s in enumerate(states))
    braking = ActuatorModel((0., 10., 0., 0., 0.)).rollout(0., 2., [0.] * 30)
    assert all(0 <= b[1] <= a[1] and b[0] >= a[0] for a, b in zip(braking, braking[1:]))
    nominal = nominal_states(0., 1., 3.)
    assert interpolate(nominal, .2, .2) == nominal[1][:2]
    expected = tuple((nominal[2][i] + nominal[3][i]) / 2 for i in [0, 1])
    assert interpolate(nominal, .5, .2) == expected
    invalid = 0
    for action in [lambda: ActuatorModel((-1., 0., 0., 0., 0.)),
                   lambda: ActuatorModel((float('nan'), 0., 0., 0., 0.)),
                   lambda: inert.rollout(0., 1., [7.]),
                   lambda: inert.rollout(0., 1., [1.], .21),
                   lambda: fit_nonnegative(matrix[:10], np.zeros(10))]:
        try: action()
        except ValueError: invalid += 1
        else: raise AssertionError('Invalid model request accepted')
    result = {'status': 'passed', 'known_sparse_coefficients_recovered': True, 'zero_boundary_optimality': True,
              'constant_speed_and_braking_invariants': True, 'candidate_interpolation': True,
              'invalid_requests_rejected': invalid, 'synthetic_fit_certificate': proof,
              'model_source_sha256': hashlib.sha256((BATCH / 'execution_model.py').read_bytes()).hexdigest(),
              'check_script_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (BATCH / 'records/model_checks.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: v for k, v in result.items() if k != 'synthetic_fit_certificate'}))


if __name__ == '__main__': main()
