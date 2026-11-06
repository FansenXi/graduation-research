"""Verify the CPU milestone against preserved source, runs and deliverables."""
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[3]
BATCH = ROOT / 'batches/B045_modular_mvp_20261102'
DOCS = ROOT / 'batches/B046_thesis_polish_20261102'
RECEIPT = BATCH / 'results/delivery_checks.json'
sys.path.insert(0, str(ROOT / 'tools'))
import progress


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    checks = []

    def check(name, passed, details=None):
        checks.append({'name': name, 'passed': bool(passed), 'details': details})

    protected = read(BATCH / 'records/protected_files.json')['files']
    check('protected_files', all(digest(ROOT / p) == h for p, h in protected.items()), len(protected))
    matrix = read(BATCH / 'results/cpu_matrix_v1/summary.json')
    check('current_source_matches_frozen_matrix', all(
        digest(ROOT / 'src/trajectory_game' / p) == h for p, h in matrix['source_sha256'].items()),
        len(matrix['source_sha256']))
    check('main_matrix', matrix['status'] == 'passed' and matrix['main_episodes'] == 8
          and matrix['outcomes'] == {'complete': 8})
    check('repeats', len(matrix['repeats']) == 4 and all(r['identical_trace'] for r in matrix['repeats']))
    mechanism = matrix['mechanism_case']
    check('retreat_then_resume', mechanism['passed']
          and mechanism['temporary_frame'] < mechanism['resume_frame'] < mechanism['final_frame'], mechanism)
    records = matrix['records']
    check('all_runs_audited', len(records) == 13 and all(r['fault'] is None for r in records),
          {'episodes': len(records), 'frames': sum(r['frames'] for r in records),
           'decisions': sum(r['decisions'] for r in records)})
    replay = read(BATCH / 'results/cpu_matrix_v1/frozen_replay.json')
    original = ROOT / replay['original_run'] / 'belief_yield_s1841/steps.jsonl'
    reproduced = ROOT / replay['run'] / 'belief_yield_s1841/steps.jsonl'
    check('independent_frozen_replay', replay['status'] == 'passed' and replay['identical_trace']
          and digest(original) == digest(reproduced) == replay['steps_sha256'], replay['frames'])
    framework = read(BATCH / 'results/framework_check.json')
    component = read(BATCH / 'results/cpu_component_checks.json')
    check('framework_52', framework['status'] == 'passed' and len(framework['checks']) == 52
          and all(c['passed'] for c in framework['checks']))
    check('components_17', component['status'] == 'passed' and component['tests'] == 17
          and not component['failures'])
    pairs = read(BATCH / 'results/paired_decisions.json')
    check('private_preference_and_history_pairs', pairs['status'] == 'passed'
          and len(pairs['checks']) == 2 and pairs['source_sha256'] == matrix['source_sha256'])
    for path in [ROOT / 'plans/architecture/implementation_checklist.json', BATCH / 'records/tasks.json']:
        ledger = read(path)
        progress.validate(ledger)
        done = sum(t['status'] == 'done' for t in ledger['tasks'])
        check('ledger:' + str(path.relative_to(ROOT)),
              done == (5 if path.parent.name == 'architecture' else 3), done)
    manifest = read(DOCS / 'records/after_manifest.json')
    mismatches = [r['path'] for r in manifest if
                  (ROOT / r['path']).stat().st_size != r['bytes'] or digest(ROOT / r['path']) != r['sha256']]
    check('document_manifest', len(manifest) == 17 and not mismatches, mismatches)
    figures = read(BATCH / 'records/figure_revision.json')['files']
    check('figure_manifest', len(figures) == 6 and all(
        (ROOT / r['path']).stat().st_size == r['bytes'] and digest(ROOT / r['path']) == r['sha256']
        for r in figures))
    missing_links = []
    for path in [ROOT / 'README.md', ROOT / 'plans/软件架构与收敛方案.md',
                 ROOT / 'plans/架构定稿与实现计划.md', BATCH / 'report.md', DOCS / 'report.md']:
        for link in re.findall(r'\]\(([^)]+)\)', path.read_text(encoding='utf-8')):
            link = unquote(link.split('#', 1)[0].strip('<>'))
            target = (path.parent / link).resolve()
            if link and not re.match(r'^[a-zA-Z]+:', link) and target != RECEIPT and not target.exists():
                missing_links.append({'file': str(path.relative_to(ROOT)), 'link': link})
    check('current_entry_links', not missing_links, missing_links)
    result = {'status': 'passed' if all(c['passed'] for c in checks) else 'failed',
              'checked_at': datetime.now().astimezone().isoformat(), 'checks': checks,
              'architecture_id': matrix['architecture_id'], 'GPU_experiments': 0}
    RECEIPT.write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'status': result['status'], 'checks': len(checks),
                      'failed': [c['name'] for c in checks if not c['passed']]}, ensure_ascii=False))
    if result['status'] != 'passed':
        raise SystemExit(1)


if __name__ == '__main__':
    main()
