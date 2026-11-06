"""Validate the frozen shared-state tree example on the server CPU runtime."""
from dataclasses import asdict
import hashlib
import json
import math
import os
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
from tree_planning import Scene, choose


def main():
    assert os.environ.get('CUDA_VISIBLE_DEVICES') == ''
    fixture = json.loads((BATCH/'records/physical_planner_fixture.json').read_text())
    outputs = {}
    for method in ['response', 'segmented_response', 'observed_tree']:
        selected, options = choose(Scene(**fixture['scene']), method, fixture['planning'], fixture['proposal_mps'])
        assert abs(selected['candidate'].target_speed_mps-fixture['targets'][method]) < 1e-8
        assert math.isclose(selected['cost']['total'], fixture['costs'][method], abs_tol=1e-6)
        payload = [{'candidate': asdict(x['candidate']), 'forecasts': [asdict(f) for f in x['forecasts']],
                    'cost': x['cost'], 'policy_tree': x.get('policy_tree')} for x in options]
        json.dumps(payload, allow_nan=False)
        outputs[method] = {'target_mps': selected['candidate'].target_speed_mps, 'cost': selected['cost']['total'], 'options': len(options)}
    receipt = {'status': 'passed', 'execution': 'CPU only; empty CUDA_VISIBLE_DEVICES', 'fixture_choices': outputs,
               'source_script_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (BATCH/'server_fixture.json').write_text(json.dumps(receipt, indent=2)+'\n')
    print(json.dumps(receipt))


if __name__ == '__main__':
    main()
