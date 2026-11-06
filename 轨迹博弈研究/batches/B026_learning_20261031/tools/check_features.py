"""Check candidate-prefix causality and the shared unconditional ablation before fitting."""
import hashlib
import json
from pathlib import Path
import sys
import numpy as np

BATCH = Path(__file__).resolve().parents[1]; sys.path.insert(0, str(BATCH))
from features import build, INPUT_DIM


def main():
    history = np.arange(39, dtype=np.float32)[None, :] / 10.
    future = np.zeros((1, 30, 2), np.float32); future[0, :, 0] = np.arange(1, 31) * .6; future[0, :, 1] = 3.
    mean = np.arange(INPUT_DIM, dtype=np.float32) / 100.; scale = np.ones(INPUT_DIM, np.float32) * 2.
    cases = 0
    for split in range(1, 30):
        other = future.copy(); other[:, split:, 0] += 7.; other[:, split:, 1] = .5
        query = split * .2
        for normalized in [False, True]:
            args = (mean, scale) if normalized else (None, None)
            a = build(history, future, [query], True, *args); b = build(history, other, [query], True, *args)
            assert np.array_equal(a, b)
            assert not np.array_equal(build(history, future, [(split+1)*.2], True, *args), build(history, other, [(split+1)*.2], True, *args))
            assert np.array_equal(build(history, future, [6.], False, *args), build(history, other, [6.], False, *args)); cases += 1
    invalid = 0
    for h, f, q in [(history[:, :-1], future, [1.]), (history, future[:, :-1], [1.]), (history, future, [0.]), (history, future, [6.1])]:
        try: build(h, f, q, True); raise AssertionError('Invalid feature accepted')
        except ValueError: invalid += 1
    value = {'status': 'passed', 'prefix_and_ablation_cases': cases, 'invalid_inputs_rejected': invalid,
             'feature_source_sha256': hashlib.sha256((BATCH/'features.py').read_bytes()).hexdigest(),
             'check_source_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (BATCH/'records/feature_checks.json').write_text(json.dumps(value,indent=2)+'\n','utf-8'); print(json.dumps(value))


if __name__ == '__main__': main()
