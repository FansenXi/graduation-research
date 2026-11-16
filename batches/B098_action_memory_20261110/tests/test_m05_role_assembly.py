"""Synthetic, in-memory tests for scoped role audit assembly."""

from copy import deepcopy
from hashlib import sha256
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
sys.path.insert(0, str(BATCH / 'tests'))
import m05_role_assembly as assembly
import m05_audit
from test_m05_episode_audit import FIXTURES, add_second_complete_role, canonical, jsonl, make_bundle, seal, typed


class MemoryStream:
    def __init__(self, raw, *, read_error=False, exit_error=False, max_chunk=65536):
        self.raw = io.BytesIO(raw)
        self.read_error = read_error
        self.exit_error = exit_error
        self.max_chunk = max_chunk
        self.eof = False

    def __enter__(self):
        return self

    def read(self, size):
        if self.read_error:
            raise OSError('synthetic read failure')
        value = self.raw.read(min(size, self.max_chunk))
        if not value:
            self.eof = True
        return value

    def __exit__(self, kind, value, traceback):
        if self.exit_error:
            raise OSError('synthetic close failure')
        if kind is None and not self.eof:
            raise ValueError('synthetic EOF missing')
        return False


class MemoryRolePort:
    def __init__(self, owner, actor_id):
        self.owner, self.actor_id = owner, actor_id
        self.prefix = 'roles/' + sha256(actor_id.encode()).hexdigest() + '/'

    def open_file(self, ref):
        path = ref['relative_path']
        if not path.startswith(self.prefix):
            raise ValueError('cross-role request')
        return self.owner.opened('role:' + self.actor_id, path)


class MemoryPorts:
    def __init__(self, registry, run_spec, manifest, files):
        self.registry, self.run_spec, self.manifest, self.files = registry, run_spec, manifest, dict(files)
        self.calls, self.failures = [], {}
        self.finish_count = 0
        self.receipt = None
        self.external = {}
        self.generate_receipt = False
        self.receipt_mutator = None
        self.confirmation_mutator = None
        self.confirm = False
        self.reject_challenge = False

    def read_registry(self, anchor):
        self.calls.append(('registry', None))
        return self.registry

    def opened(self, role, path, raw=None):
        self.calls.append((role, path))
        if raw is None:
            if path not in self.files:
                raise FileNotFoundError('synthetic file missing')
            raw = self.files[path]
        mode = self.failures.get(path, '')
        if mode == 'open':
            raise OSError('synthetic open failure')
        if mode == 'truncate':
            raw = raw[:-1]
        if mode in ('overlong', 'overlong_and_close'):
            raw += b'x'
        if mode == 'corrupt_and_close':
            raw = bytes([raw[0] ^ 1]) + raw[1:]
        return MemoryStream(raw, read_error=mode in ('read', 'read_and_close'),
                            exit_error=mode in ('close', 'read_and_close', 'overlong_and_close', 'corrupt_and_close'))

    def open_trace_run_spec(self, ref):
        return self.opened('trace', ref['relative_path'], self.run_spec)

    def open_capture_manifest(self, ref):
        return self.opened('manifest', ref['relative_path'], self.manifest)

    def open_control(self, ref):
        if ref['relative_path'] != 'control/readbacks.jsonl':
            raise ValueError('invalid control request')
        return self.opened('control', ref['relative_path'])

    def bind_role(self, actor_id):
        self.calls.append(('bind_role', actor_id))
        return MemoryRolePort(self, actor_id)

    def open_external_evidence(self, ref):
        key = (ref['root_id'], ref['relative_path'])
        if key not in self.external:
            self.calls.append(('evidence', ref['relative_path']))
            raise FileNotFoundError('synthetic external evidence missing')
        return self.opened('evidence:' + ref['root_id'], ref['relative_path'], self.external[key])

    def finish(self):
        self.finish_count += 1
        if self.generate_receipt:
            request = self.request
            refs = {('capture', None, ref['relative_path']): ref for ref in request['capture_inputs']}
            ref = request['run_spec_ref']
            refs[('trace', None, ref['relative_path'])] = ref
            for name in ('reader_provenance_ref', 'resource_manifest_ref', 'sensor_expectations_ref',
                         'completion_receipt_ref'):
                ref = request[name]
                if ref is not None:
                    refs[('evidence', ref['root_id'], ref['relative_path'])] = ref
            if request['source_evidence']:
                for name in ('manifest_ref', 'receipt_ref'):
                    ref = request['source_evidence'][name]
                    refs[('evidence', ref['root_id'], ref['relative_path'])] = ref
            files = []
            for kind, path in self.calls:
                if kind in ('registry', 'bind_role'):
                    continue
                root = 'trace' if kind == 'trace' else 'evidence' if kind.startswith('evidence:') else 'capture'
                root_id = kind.split(':', 1)[1] if root == 'evidence' else None
                key = (root, root_id, path)
                if key not in refs:
                    continue
                ref = refs[key]
                identity = request['run_spec_ref']['file_identity'] if root == 'trace' else {
                    'kind': 'posix_dev_ino', 'device': 1, 'file': 100 + len(files)}
                metadata = {'mode': 33188, 'nlink': 1, 'size': ref['nbytes'], 'mtime_ns': 3, 'ctime_ns': 4}
                files.append({'root': root, 'root_id': root_id, 'relative_path': path,
                              'file_identity_before': identity, 'file_identity_after': identity,
                              'metadata_before': metadata, 'metadata_after': deepcopy(metadata),
                              'nbytes': ref['nbytes'], 'sha256': ref['sha256'], 'eof': True})
            files.sort(key=lambda item: (item['root'], item['root_id'] or '', item['relative_path']))
            self.receipt = {'schema_version': 'm05.role_reader_session.v1', 'scope': request['scope'],
                'request_sha256': self.request_sha, 'reader_challenge': request['reader_challenge'],
                'process_identity': {'pid': 501, 'creation_token': 'worker-creation-1', 'parent_pid': 100},
                'files': files, 'errors': []}
            if self.receipt_mutator:
                self.receipt_mutator(self.receipt)
        return self.receipt

    def receive_supervisor_confirmation(self, scope, request_sha, challenge):
        if self.reject_challenge:
            raise ValueError('synthetic duplicate challenge rejected')
        if not self.confirm or self.receipt is None:
            return None
        confirmation = {'schema_version': 'm05.role_reader_confirmation.v1', 'scope': scope,
            'request_sha256': request_sha, 'reader_challenge': challenge,
            'process_identity': deepcopy(self.receipt['process_identity']),
            'session_receipt_sha256': sha256(canonical(self.receipt)).hexdigest(),
            'supervisor_id': 'synthetic-supervisor', 'status': 'verified'}
        if self.confirmation_mutator:
            self.confirmation_mutator(confirmation)
        return confirmation


def make_case(data=None):
    data = add_second_complete_role(make_bundle()) if data is None else data
    data['registry']['trace_root'] = '/synthetic/trace'
    data['registry']['capture_root'] = '/synthetic/capture'
    data['registry']['source_root'] = '/synthetic/source'
    data['registry']['python_runtime'] = {'runtime_roots': [{'root_id': 'runtime-1', 'path': '/synthetic/runtime'}]}
    values = seal(data)
    scope = values['scope']
    spec_ref = {key: values['file_refs']['run_spec'][key] for key in ('relative_path', 'nbytes', 'sha256')}
    spec_ref.update(file_identity={'kind': 'posix_dev_ino', 'device': 1, 'file': 11}, identity_basis='postrun')
    manifest_ref = {key: values['file_refs']['capture_manifest'][key] for key in ('relative_path', 'nbytes', 'sha256')}
    capture = [{key: ref[key] for key in ('relative_path', 'nbytes', 'sha256')}
               for ref in values['file_refs']['capture_inputs']]
    capture.append(manifest_ref)
    capture.sort(key=lambda item: item['relative_path'])
    request = {'schema_version': 'm05.role_assembly_request.v1', 'request_id': 'synthetic-request', 'scope': scope,
        'reader_challenge': 'a' * 64,
        'registry_file_identity': {'kind': 'posix_dev_ino', 'device': 1, 'file': 20},
        'run_anchor': {'schema_version': 'capture_run_anchor.v1', 'plan_id': scope['plan_id'],
                       'registry_path': '/synthetic/registry.json', 'registry_sha256': scope['registry_sha256']},
        'frame_seal': {'schema_version': 'frame_seal.v1', 'episode_id': scope['episode_id'],
                       'steps_relative_path': 'steps.jsonl', 'steps_sha256': 'a' * 64, 'steps_nbytes': 1,
                       'rows': 2, 'first_frame': 0, 'last_frame': 1,
                       'run_spec_relative_path': spec_ref['relative_path'], 'run_spec_file_sha256': spec_ref['sha256']},
        'run_spec_ref': spec_ref, 'capture_manifest_ref': manifest_ref, 'capture_inputs': capture,
        'root_identities': [
            {'role': 'capture', 'root_id': None, 'path': '/synthetic/capture',
             'file_identity': {'kind': 'posix_dev_ino', 'device': 1, 'file': 10}},
            {'role': 'runtime', 'root_id': 'runtime-1', 'path': '/synthetic/runtime',
             'file_identity': {'kind': 'posix_dev_ino', 'device': 1, 'file': 13}},
            {'role': 'source', 'root_id': None, 'path': '/synthetic/source',
             'file_identity': {'kind': 'posix_dev_ino', 'device': 1, 'file': 14}},
            {'role': 'trace', 'root_id': None, 'path': '/synthetic/trace',
             'file_identity': {'kind': 'posix_dev_ino', 'device': 1, 'file': 12}}],
        'evidence_root_identities': [],
        'reader_provenance_ref': None, 'expected_binding_sha256': values['expected_binding_sha256'],
        'source_evidence': None, 'resource_manifest_ref': None, 'sensor_expectations_ref': None,
        'completion_receipt_ref': None,
        'limits': {'max_roles': 2, 'max_files': 50, 'max_file_bytes': 20_000_000, 'max_total_bytes': 60_000_000}}
    ports = MemoryPorts(values['registry_bytes'], values['run_spec_bytes'], values['capture_manifest_bytes'],
                        values['capture_files'])
    return request, ports


def execute(request, ports, expected='correct'):
    raw = canonical(request)
    digest = sha256(raw).hexdigest() if expected == 'correct' else expected
    ports.request, ports.request_sha = deepcopy(request), digest
    return assembly.assemble_role_episode(raw, expected_request_sha256=digest, ports=ports)


def add_external(request, ports, field, value, path=None):
    if not request['evidence_root_identities']:
        request['evidence_root_identities'].append({'root_id': 'audit', 'path': '/synthetic/evidence',
            'file_identity': {'kind': 'posix_dev_ino', 'device': 1, 'file': 15}})
    raw = canonical(value)
    ref = {'root_id': 'audit', 'relative_path': path or field + '.json', 'nbytes': len(raw),
           'sha256': sha256(raw).hexdigest()}
    ports.external[('audit', ref['relative_path'])] = raw
    if field in request:
        request[field] = ref
    return ref


def update_binding(request):
    manifest = request['capture_manifest_ref']
    projection = {'run_spec': {'root': 'trace', **{k: request['run_spec_ref'][k]
                  for k in ('relative_path', 'nbytes', 'sha256')}},
        'capture_manifest': {'root': 'capture', **manifest},
        'capture_inputs': [{'root': 'capture', **item} for item in request['capture_inputs']
                           if item['relative_path'] != manifest['relative_path']]}
    request['expected_binding_sha256'] = sha256(canonical({'scope': request['scope'], 'file_refs': projection})).hexdigest()


def add_source(request, ports, *, wrong_pid=False):
    entries = [{'module': 'm05_client', 'relative_path': 'm05_client.py', 'sha256': '1' * 64, 'is_package': False},
               {'module': 'trajectory_game', 'relative_path': 'trajectory_game/__init__.py',
                'sha256': '2' * 64, 'is_package': True}]
    manifest = {'schema_version': 'm05.project_source_manifest.v1', 'modules': entries}
    manifest_ref = add_external(request, ports, '_source_manifest', manifest, 'source/manifest.json')
    scope = {'schema_version': 'm05.client_source_scope.v1', **{key: request['scope'][key] for key in
             ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id')}, 'execution_registry_sha256': '3' * 64,
             'manifest_sha256': manifest_ref['sha256'], 'core_sha256': '4' * 64, 'wrapper_sha256': '5' * 64,
             'bootstrap_sha256': '6' * 64, 'source_root_id': 'client-root'}
    identity = {'kind': 'posix_dev_ino', 'device': 1, 'file': 14}
    process = {'pid': 601, 'creation_token': 'client-creation-1', 'parent_pid': 101}
    events = []
    for index, entry in enumerate(entries):
        events.append({'schema_version': 'm05.client_source_load.v1', 'scope': scope, 'sequence': index,
            **entry, 'nbytes': 10, 'pid': process['pid'], 'identity': {'root_id': 'client-root',
            'relative_path': entry['relative_path'], 'file_identity': {'kind': 'posix_dev_ino', 'device': 1,
            'file': 200 + index}, 'root_identity': identity}})
    receipt = {'schema_version': 'm05.client_source_load_receipt.v1', 'status': 'diagnostic', 'scope': scope,
        'pid': 999 if wrong_pid else process['pid'], 'root_identity': identity, 'event_count': 2,
        'required_modules': ['m05_client', 'trajectory_game'], 'events': events}
    receipt_ref = add_external(request, ports, '_source_receipt', receipt, 'source/receipt.json')
    request['source_evidence'] = {'scope': scope, 'manifest_ref': manifest_ref, 'receipt_ref': receipt_ref,
        'expected_count': 2, 'required_modules': receipt['required_modules'], 'process_identity': process,
        'source_root_identity': identity}


def resource_manifest(request, data, *, weight='b' * 64, tokenizer='7' * 64):
    values = []
    for actor in ('ped_01', 'ped_02'):
        prefix = 'roles/' + sha256(actor.encode()).hexdigest() + '/'
        record = json.loads(data['files'][prefix + 'consumption/0.json'])
        resource = record['resources']
        code_file, code_hash = next(iter(resource['model_code_sha256'].items()))
        files = [{'kind': 'model_weight', 'relative_path': 'model.safetensors', 'nbytes': 1, 'sha256': weight},
                 {'kind': 'tokenizer', 'relative_path': 'tokenizer.json', 'nbytes': 1, 'sha256': tokenizer},
                 {'kind': 'model_code', 'relative_path': code_file, 'nbytes': 1, 'sha256': code_hash},
                 {'kind': 'tokenizer_code', 'relative_path': code_file, 'nbytes': 1, 'sha256': code_hash},
                 {'kind': 'preprocessor', 'relative_path': 'preprocessor.json', 'nbytes': 1, 'sha256': '8' * 64}]
        files.sort(key=lambda item: (item['kind'], item['relative_path']))
        values.append({'actor_id': actor, 'model_id': resource['model_id'], 'revision': resource['revision'],
                       'files': files, 'versions': resource['versions']})
    return {'schema_version': 'm05.role_resource_manifest.v1', 'scope': request['scope'], 'actors': values}


def change_consumption(data, actor, change):
    prefix = 'roles/' + sha256(actor.encode()).hexdigest() + '/'
    name = prefix + 'consumption/0.json'
    record = json.loads(data['files'][name])
    change(record)
    data['files'][name] = canonical(record)
    digest = sha256(data['files'][name]).hexdigest()
    after = [json.loads(line) for line in data['files'][prefix + 'after.jsonl'].splitlines()]
    after[0]['consumed_evidence_ref']['sha256'] = digest
    after[0]['decision']['policy_evidence']['consumed_evidence_ref']['sha256'] = digest
    data['files'][prefix + 'after.jsonl'] = jsonl(after)


@unittest.skipUnless(all(path.is_file() for path, _ in FIXTURES.values()), 'synthetic role fixtures are unavailable')
class RoleAssemblyTests(unittest.TestCase):
    def test_two_roles_use_only_scoped_files(self):
        request, ports = make_case()
        result = execute(request, ports)
        self.assertEqual((result['result'], result['formal_episode_complete']), ('unknown', False))
        self.assertEqual(ports.finish_count, 1)
        roles = result['role_diagnostic']['roles']
        self.assertEqual([item['actor_id'] for item in roles], ['ped_01', 'ped_02'])
        for item in roles:
            self.assertEqual(item['control']['status'], 'passed')
            self.assertIn('prompt', item['input']['verified'])
        self.assertEqual(result['checks']['preprocessing']['recorded_parameters'], 'matched')
        self.assertEqual(result['checks']['preprocessing']['rgb_to_tensor_recomputation'], 'unknown')
        self.assertFalse(any(path and path.startswith('evaluation/') for _, path in ports.calls))

    def test_missing_or_wrong_external_digest_uses_no_ports(self):
        for expected, result_status in ((None, 'unknown'), ('0' * 64, 'failed')):
            with self.subTest(expected=expected):
                request, ports = make_case()
                result = execute(request, ports, expected=expected)
                self.assertEqual(result['result'], result_status)
                self.assertEqual(ports.calls, [])
                self.assertEqual(ports.finish_count, 0)

    def test_external_binding_mismatch_stops_before_file_access(self):
        request, ports = make_case()
        request['expected_binding_sha256'] = '0' * 64
        result = execute(request, ports)
        self.assertEqual(result['result'], 'failed')
        self.assertIn('external_file_binding_differs', [item['code'] for item in result['issues']])
        self.assertEqual(ports.calls, [])

    def test_missing_manifest_does_not_open_role_files(self):
        request, ports = make_case()
        ports.failures[request['capture_manifest_ref']['relative_path']] = 'open'
        result = execute(request, ports)
        self.assertEqual(result['result'], 'unknown')
        self.assertIsNone(result['role_diagnostic'])
        self.assertFalse(any(kind.startswith('role:') for kind, _ in ports.calls))
        self.assertEqual(ports.finish_count, 1)

    def test_missing_second_role_stream_preserves_first_role(self):
        request, ports = make_case()
        prefix = 'roles/' + sha256(b'ped_02').hexdigest() + '/'
        del ports.files[prefix + 'after.jsonl']
        result = execute(request, ports)
        roles = {item['actor_id']: item for item in result['role_diagnostic']['roles']}
        self.assertEqual(roles['ped_01']['control']['status'], 'passed')
        self.assertEqual(roles['ped_02']['input']['status'], 'unknown')
        self.assertTrue(any(item['kind'] == 'gap' for item in result['issues']))

    def test_conflict_and_other_role_read_gap_are_both_retained(self):
        data = add_second_complete_role(make_bundle())
        name = 'control/readbacks.jsonl'
        rows = [json.loads(line) for line in data['files'][name].splitlines()]
        rows[-1]['capture']['control_values']['jump'] = typed(True)
        data['files'][name] = jsonl(rows)
        request, ports = make_case(data)
        first_sensors = 'roles/' + sha256(b'ped_01').hexdigest() + '/sensors.jsonl'
        del ports.files[first_sensors]
        result = execute(request, ports)
        self.assertEqual(result['result'], 'failed')
        self.assertTrue(any(item['kind'] == 'gap' for item in result['issues']))
        roles = {item['actor_id']: item for item in result['role_diagnostic']['roles']}
        self.assertEqual(roles['ped_02']['control']['status'], 'failed')
        self.assertEqual(roles['ped_01']['control']['status'], 'passed')

    def test_cross_role_reference_never_opens_other_partition(self):
        data = add_second_complete_role(make_bundle())
        prefix = data['prefix']
        other = 'roles/' + sha256(b'ped_02').hexdigest() + '/'
        path = prefix + 'after.jsonl'
        rows = [json.loads(line) for line in data['files'][path].splitlines()]
        rows[0]['consumed_evidence_ref']['relative_path'] = other + 'consumption/0.json'
        rows[0]['decision']['policy_evidence']['consumed_evidence_ref']['relative_path'] = other + 'consumption/0.json'
        data['files'][path] = jsonl(rows)
        request, ports = make_case(data)
        result = execute(request, ports)
        self.assertEqual(result['result'], 'failed')
        self.assertIn('role_artifact_outside_permission', [item['code'] for item in result['issues']])
        self.assertNotIn(('role:ped_01', other + 'consumption/0.json'), ports.calls)

    def test_run_spec_bool_and_integer_are_distinct(self):
        data = add_second_complete_role(make_bundle())
        data['registry']['run_spec']['synthetic_type'] = True
        data['registry']['run_spec_sha256'] = sha256(canonical(data['registry']['run_spec'])).hexdigest()
        data['actual_spec']['synthetic_type'] = 1
        request, ports = make_case(data)
        result = execute(request, ports)
        self.assertEqual(result['result'], 'failed')
        self.assertIn('actual_run_spec_differs', [item['code'] for item in result['issues']])
        self.assertFalse(any(kind == 'manifest' for kind, _ in ports.calls))

    def test_stream_short_read_and_close_failure_keep_session_incomplete(self):
        for mode in ('truncate', 'read', 'close', 'read_and_close', 'corrupt_and_close', 'overlong_and_close'):
            with self.subTest(mode=mode):
                request, ports = make_case()
                path = 'roles/' + sha256(b'ped_02').hexdigest() + '/sensors.jsonl'
                ports.failures[path] = mode
                result = execute(request, ports)
                self.assertTrue(any(item['stage'] == 'capture' for item in result['issues']))
                self.assertEqual(ports.finish_count, 1)
                if mode == 'read_and_close':
                    codes = [item['code'] for item in result['issues']]
                    self.assertIn('reader_stream_failed', codes)
                    self.assertIn('reader_close_failed', codes)
                if mode in ('corrupt_and_close', 'overlong_and_close'):
                    codes = [item['code'] for item in result['issues']]
                    self.assertIn('file_bytes_differ' if mode.startswith('corrupt') else 'file_size_differs', codes)
                    self.assertIn('reader_close_failed', codes)

    def test_limits_checked_before_open(self):
        request, ports = make_case()
        request['limits']['max_files'] = 0
        result = execute(request, ports)
        self.assertEqual(result['result'], 'unknown')
        self.assertEqual(ports.calls, [])
        self.assertEqual(ports.finish_count, 0)

    def test_registry_and_source_runtime_roots_are_required(self):
        for case in ('registry', 'source', 'runtime', 'runtime_path'):
            with self.subTest(case=case):
                request, ports = make_case()
                if case == 'registry':
                    request['registry_file_identity'] = None
                elif case == 'source':
                    request['root_identities'] = [r for r in request['root_identities'] if r['role'] != 'source']
                elif case == 'runtime':
                    request['root_identities'] = [r for r in request['root_identities'] if r['role'] != 'runtime']
                else:
                    next(r for r in request['root_identities'] if r['role'] == 'runtime')['path'] += '-wrong'
                result = execute(request, ports)
                self.assertEqual(result['result'], 'failed' if case == 'runtime_path' else 'unknown')
                self.assertFalse(any(kind == 'trace' for kind, _ in ports.calls))

    def test_invalid_root_id_type_and_order_return_structured_failure(self):
        for mutation in ('type', 'order', 'relative_component', 'overlap', 'identity_alias', 'registry_inside'):
            with self.subTest(mutation=mutation):
                request, ports = make_case()
                if mutation == 'type':
                    request['root_identities'][1]['root_id'] = []
                elif mutation == 'order':
                    request['root_identities'].reverse()
                elif mutation == 'relative_component':
                    request['root_identities'][0]['path'] = '/synthetic/capture/../elsewhere'
                elif mutation == 'overlap':
                    request['root_identities'][1]['path'] = '/synthetic/capture/subdir'
                elif mutation == 'identity_alias':
                    request['root_identities'][1]['file_identity'] = request['root_identities'][0]['file_identity']
                else:
                    request['run_anchor']['registry_path'] = '/synthetic/capture/registry.json'
                self.assertEqual(execute(request, ports)['result'], 'failed')
                self.assertEqual(ports.calls, [])

    def test_only_four_field_run_spec_projection_reaches_compositor(self):
        request, ports = make_case()
        with patch.object(assembly.m05_episode_audit, 'audit_episode_bytes',
                          wraps=assembly.m05_episode_audit.audit_episode_bytes) as audit:
            execute(request, ports)
        self.assertEqual(set(audit.call_args.kwargs['file_refs']['run_spec']),
                         {'root', 'relative_path', 'nbytes', 'sha256'})

    def test_reader_receipt_is_compared_but_mock_confirmation_is_not_authentication(self):
        request, ports = make_case()
        ports.generate_receipt = ports.confirm = True
        result = execute(request, ports)
        self.assertEqual(result['result'], 'unknown')
        self.assertEqual(result['checks']['reader_session']['status'], 'unknown')
        self.assertTrue(result['reader_session_sha256'])
        self.assertIn('supervisor_channel_authentication_unavailable', [x['code'] for x in result['issues']])

    def test_reader_rejects_stale_challenge_and_file_identity_conflict(self):
        for case in ('old_challenge', 'identity', 'eof', 'metadata', 'nlink', 'directory_mode',
                     'worker_creation', 'rejected_challenge'):
            with self.subTest(case=case):
                request, ports = make_case()
                ports.generate_receipt = ports.confirm = True
                def mutate(receipt):
                    if case == 'old_challenge':
                        receipt['reader_challenge'] = 'b' * 64
                    trace = next(item for item in receipt['files'] if item['root'] == 'trace')
                    if case == 'identity':
                        trace['file_identity_before'] = trace['file_identity_after'] = {
                            'kind': 'posix_dev_ino', 'device': 1, 'file': 999}
                    if case == 'eof':
                        trace['eof'] = False
                    if case == 'metadata':
                        trace['metadata_after']['mtime_ns'] += 1
                    if case in ('nlink', 'directory_mode'):
                        field, value = ('nlink', 2) if case == 'nlink' else ('mode', 0o040755)
                        trace['metadata_before'][field] = trace['metadata_after'][field] = value
                ports.receipt_mutator = mutate
                if case == 'worker_creation':
                    ports.confirmation_mutator = lambda value: value['process_identity'].update(
                        creation_token='different-creation')
                if case == 'rejected_challenge':
                    ports.reject_challenge = True
                result = execute(request, ports)
                codes = [item['code'] for item in result['issues']]
                expected = {'old_challenge': 'reader_session_binding_differs',
                    'identity': 'run_spec_reader_identity_differs', 'eof': 'reader_file_eof_unavailable',
                    'metadata': 'reader_file_metadata_changed', 'worker_creation': 'supervisor_confirmation_differs',
                    'nlink': 'reader_file_type_or_links_differ', 'directory_mode': 'reader_file_type_or_links_differ',
                    'rejected_challenge': 'supervisor_confirmation_failed'}[case]
                self.assertIn(expected, codes)
                self.assertEqual(result['result'], 'unknown' if case in ('eof', 'rejected_challenge') else 'failed')

    def test_cross_attempt_replacement_is_stopped_at_registry(self):
        request, ports = make_case()
        request['scope']['episode_attempt_id'] = 'different-attempt'
        update_binding(request)
        result = execute(request, ports)
        self.assertEqual(result['result'], 'failed')
        self.assertIn('registry_scope_or_roots_differ', [x['code'] for x in result['issues']])
        self.assertFalse(any(kind == 'trace' for kind, _ in ports.calls))

    def test_missing_runspec_identity_keeps_identity_unknown(self):
        request, ports = make_case()
        request['run_spec_ref'].update(file_identity=None, identity_basis='unavailable')
        ports.generate_receipt = ports.confirm = True
        result = execute(request, ports)
        self.assertEqual(result['result'], 'unknown')
        self.assertIn('run_spec_file_identity_unavailable', [x['code'] for x in result['issues']])

    def test_sensor_expectations_and_negative_native_frame(self):
        for negative in (False, True):
            with self.subTest(negative=negative):
                data = add_second_complete_role(make_bundle())
                name = data['prefix'] + 'sensors.jsonl'
                rows = [json.loads(line) for line in data['files'][name].splitlines()]
                if negative:
                    rows[0]['native_frame'] = -1
                    data['files'][name] = jsonl(rows)
                request, ports = make_case(data)
                expectations = {'schema_version': 'm05.role_sensor_expectations.v1', 'scope': request['scope'],
                    'roles': [{'actor_id': actor, 'sensor_id': 'role_' + actor, 'capture_frames': [-20, -10, 0]}
                              for actor in ('ped_01', 'ped_02')]}
                add_external(request, ports, 'sensor_expectations_ref', expectations)
                result = execute(request, ports)
                codes = [x['code'] for x in result['issues']]
                self.assertIn('planned_sensor_arrivals_unavailable', codes)
                if negative:
                    self.assertEqual(result['result'], 'failed')
                    self.assertIn('negative_native_frame', codes)
                else:
                    self.assertEqual(result['result'], 'unknown')

    def test_unsupported_second_sensor_preserves_other_role_and_control(self):
        data = add_second_complete_role(make_bundle())
        name = data['prefix'] + 'sensors.jsonl'
        rows = [json.loads(line) for line in data['files'][name].splitlines()]
        extra = deepcopy(rows[0]); extra['sensor_id'] = 'depth_ped_01'
        rows.append(extra); data['files'][name] = jsonl(rows)
        request, ports = make_case(data)
        result = execute(request, ports)
        roles = {item['actor_id']: item for item in result['role_diagnostic']['roles']}
        self.assertEqual(result['result'], 'unknown')
        self.assertEqual(roles['ped_01']['input']['status'], 'unknown')
        self.assertEqual(roles['ped_01']['control']['status'], 'passed')
        self.assertIn('prompt', roles['ped_02']['input']['verified'])
        self.assertIn('multiple_role_sensors_unsupported', [x['code'] for x in result['issues']])

    def test_late_sensor_arrival_is_usable_only_if_available_by_query(self):
        sensors = [{'schema_version': 'sensor_availability_capture.v1', 'actor_id': 'ped_01',
                    'episode_id': 'episode', 'sensor_id': 'role_ped_01', 'capture_frame': -20,
                    'native_frame': 80, 'available_frame': -5, 'availability': 'available',
                    'encoding': 'rgb8', 'content_sha256': 'a' * 64}]
        config = {'history_frames': 40, 'stride_frames': 10, 'attention_lag_frames': 10, 'max_attention_lag_frames': 20}
        selected = m05_audit.select_images(sensors, actor_id='ped_01', episode_id='episode',
                                           frame=0, config=config, first_native=100)
        self.assertEqual([item['capture_frame'] for item in selected], [-20])
        sensors[0]['available_frame'] = 1
        self.assertEqual(m05_audit.select_images(sensors, actor_id='ped_01', episode_id='episode',
                                                  frame=0, config=config, first_native=100), [])

    def test_early_event_close_and_role_coverage_against_reported_end(self):
        data = add_second_complete_role(make_bundle())
        name = data['prefix'] + 'before.jsonl'
        rows = [json.loads(line) for line in data['files'][name].splitlines()]
        intent = rows[-1]['context']['active_intent']['intent']
        current = intent['intent_id']
        activation = {'intent_id': current, 'origin': 'initialization', 'proposed_frame': 0, 'activated_frame': 0}
        rows[-1]['memory_snapshot']['history'].append({'actor_id': 'ped_01', 'action': intent['action'],
            'goal_ref': intent['goal_ref'], 'desired_speed_mps': intent['desired_speed_mps'], 'intent_ids': [current],
            'proposed_frame': 0, 'activated_frame': 0, 'activated_s': 0.0, 'duration_s': 0.05,
            'origin': 'initialization', 'goal_owner_actor_id': 'ped_01', 'ended_frame': 1, 'ended_s': 0.05,
            'intent_activations': [activation]})
        data['files'][name] = jsonl(rows)
        request, ports = make_case(data)
        request['frame_seal'].update(last_frame=2, rows=3)
        completion = {'schema_version': 'replay_result.v1', 'run_id': request['scope']['run_id'],
            'episode_id': request['scope']['episode_id'], 'episode_attempt_id': request['scope']['episode_attempt_id'],
            'verified': True, 'terminal_frame': 2, 'terminal_reason': 'timeout', 'last_frame': 2,
            'final_reason': 'timeout', 'rows': 3, 'frame_results_sha256': 'a' * 64, 'errors': []}
        add_external(request, ports, 'completion_receipt_ref', completion)
        result = execute(request, ports)
        codes = [item['code'] for item in result['issues']]
        self.assertIn('role_frame_coverage_incomplete', codes)
        self.assertIn('role_event_terminal_authority_unavailable', codes)
        self.assertEqual(result['result'], 'unknown')
        role = next(x for x in result['role_diagnostic']['roles'] if x['actor_id'] == 'ped_01')
        self.assertNotEqual(role['input']['status'], 'failed')
        self.assertFalse(result['formal_episode_complete'])

    def test_missing_tail_without_event_close_is_only_coverage_gap(self):
        request, ports = make_case()
        request['frame_seal'].update(last_frame=2, rows=3)
        result = execute(request, ports)
        codes = [item['code'] for item in result['issues']]
        self.assertIn('role_frame_coverage_incomplete', codes)
        self.assertNotIn('role_event_terminal_authority_unavailable', codes)
        self.assertEqual(result['result'], 'unknown')

    def test_complete_manifest_alone_does_not_prove_terminal(self):
        request, ports = make_case()
        result = execute(request, ports)
        self.assertEqual(result['checks']['terminal']['status'], 'unknown')
        self.assertIn('completion_receipt_unavailable', [item['code'] for item in result['issues']])

    def test_source_pid_and_resource_weight_and_tokenizer_mismatches(self):
        for case in ('source_pid', 'weight', 'tokenizer'):
            with self.subTest(case=case):
                data = add_second_complete_role(make_bundle())
                if case == 'tokenizer':
                    change_consumption(data, 'ped_01', lambda record: record['resources'].update(
                        tokenizer_files_sha256={'tokenizer.json': '9' * 64}))
                request, ports = make_case(data)
                if case == 'source_pid':
                    add_source(request, ports, wrong_pid=True)
                else:
                    manifest = resource_manifest(request, data, weight='f' * 64 if case == 'weight' else 'b' * 64)
                    add_external(request, ports, 'resource_manifest_ref', manifest)
                result = execute(request, ports)
                codes = [item['code'] for item in result['issues']]
                expected = {'source_pid': 'client_source_receipt_differs', 'weight': 'role_weight_digest_differs',
                            'tokenizer': 'role_resource_file_digest_differs'}[case]
                self.assertIn(expected, codes)
                self.assertEqual(result['result'], 'failed')

    def test_matching_source_receipt_still_lacks_third_party_authentication(self):
        request, ports = make_case()
        add_source(request, ports)
        result = execute(request, ports)
        self.assertEqual(result['result'], 'unknown')
        self.assertIn('client_source_verifier_or_authentication_unavailable', [x['code'] for x in result['issues']])
        self.assertIn('runtime_source_and_device', result['unknown'])

    def test_preprocessing_mismatch_missing_tensor_and_self_consistent_tensor_replacement(self):
        for case in ('resampling', 'missing_tensor', 'self_consistent_tensor'):
            with self.subTest(case=case):
                data = add_second_complete_role(make_bundle())
                prefix = data['prefix']
                record = json.loads(data['files'][prefix + 'consumption/0.json'])
                tensor = record['image_tensor']['relative_path']
                if case == 'resampling':
                    change_consumption(data, 'ped_01', lambda value: value['generation']['preprocessing'].update(
                        resampling='nearest'))
                if case == 'self_consistent_tensor':
                    data['files'][tensor] = bytes(len(data['files'][tensor]))
                    digest = sha256(data['files'][tensor]).hexdigest()
                    change_consumption(data, 'ped_01', lambda value: value['image_tensor'].update(sha256=digest))
                request, ports = make_case(data)
                if case == 'missing_tensor':
                    del ports.files[tensor]
                result = execute(request, ports)
                role = next(x for x in result['role_diagnostic']['roles'] if x['actor_id'] == 'ped_01')
                if case == 'resampling':
                    self.assertEqual(role['input']['status'], 'failed')
                    self.assertEqual(result['result'], 'failed')
                elif case == 'missing_tensor':
                    self.assertEqual(role['input']['status'], 'unknown')
                    self.assertEqual(role['control']['status'], 'passed')
                else:
                    self.assertNotEqual(role['input']['status'], 'failed')
                    self.assertEqual(result['checks']['preprocessing']['stored_png_and_tensor_hashes'], 'matched')
                self.assertEqual(result['checks']['preprocessing']['rgb_to_tensor_recomputation'], 'unknown')

    def test_unregistered_control_actor_is_rejected(self):
        data = add_second_complete_role(make_bundle())
        name = 'control/readbacks.jsonl'
        rows = [json.loads(line) for line in data['files'][name].splitlines()]
        rows[-1]['capture']['actor_id'] = 'unregistered'
        data['files'][name] = jsonl(rows)
        request, ports = make_case(data)
        result = execute(request, ports)
        self.assertEqual(result['result'], 'failed')
        self.assertIn('control_actor_not_registered', [x['code'] for x in result['role_diagnostic']['issues']])

    def test_different_before_after_coverage_and_final_command_are_reported(self):
        for case in ('coverage', 'final_command'):
            with self.subTest(case=case):
                data = add_second_complete_role(make_bundle())
                name = data['prefix'] + 'after.jsonl'
                rows = [json.loads(line) for line in data['files'][name].splitlines()]
                if case == 'coverage':
                    rows.pop()
                else:
                    rows[1]['issued_command'] = deepcopy(rows[0]['issued_command'])
                    rows[1]['issued_command'].update(command_id='last.command', issued_frame=1,
                                                      apply_frame=2, valid_through_frame=2)
                    rows[1]['submission_status'] = 'accepted'
                data['files'][name] = jsonl(rows)
                request, ports = make_case(data)
                result = execute(request, ports)
                role = next(x for x in result['role_diagnostic']['roles'] if x['actor_id'] == 'ped_01')
                if case == 'coverage':
                    self.assertIn('role_before_after_coverage_differs', [x['code'] for x in result['issues']])
                else:
                    self.assertIn('last_command_readback_outside_observed_frames', role['control']['unknown'])

    def test_primary_unexpected_error_survives_finish_error(self):
        request, ports = make_case()
        def fail_read(_ref):
            raise RuntimeError('primary synthetic failure')
        def fail_finish():
            raise RuntimeError('secondary synthetic failure')
        ports.open_trace_run_spec = fail_read
        ports.finish = fail_finish
        with self.assertRaisesRegex(RuntimeError, 'primary synthetic failure') as caught:
            execute(request, ports)
        self.assertTrue(any('reader finish also failed' in text for text in getattr(caught.exception, '__notes__', [])))

    def test_all_registered_memory_arms_assemble(self):
        for arm in ('A', 'B', 'C', 'D', 'E', 'F', 'historical_none', 'historical_recent'):
            with self.subTest(arm=arm):
                request, ports = make_case(make_bundle(arm))
                result = execute(request, ports)
                self.assertEqual(result['result'], 'unknown')
                role = result['role_diagnostic']['roles'][0]
                self.assertNotEqual(role['input']['status'], 'failed')
                self.assertEqual(role['control']['status'], 'passed')

    def test_sensor_native_mapping_and_selected_arrival_are_checked(self):
        for case in ('native_mapping', 'after_query'):
            with self.subTest(case=case):
                data = add_second_complete_role(make_bundle())
                if case == 'native_mapping':
                    name = data['prefix'] + 'sensors.jsonl'
                    rows = [json.loads(line) for line in data['files'][name].splitlines()]
                    rows[0]['native_frame'] += 1
                    data['files'][name] = jsonl(rows)
                else:
                    change_consumption(data, 'ped_01', lambda value: value['images'][0].update(available_frame=1))
                request, ports = make_case(data)
                result = execute(request, ports)
                expected = 'role_sensor_native_mapping_differs' if case == 'native_mapping' else 'role_selected_image_timing_differs'
                self.assertIn(expected, [item['code'] for item in result['issues']])
                self.assertEqual(result['result'], 'failed')

    def test_role_resource_gap_does_not_hide_another_roles_weight_conflict(self):
        data = add_second_complete_role(make_bundle())
        request, ports = make_case(data)
        manifest = resource_manifest(request, data)
        del manifest['actors'][0]['versions']
        weight = next(item for item in manifest['actors'][1]['files'] if item['kind'] == 'model_weight')
        weight['sha256'] = 'f' * 64
        add_external(request, ports, 'resource_manifest_ref', manifest)
        result = execute(request, ports)
        self.assertTrue(any(x['kind'] == 'gap' and x['actor_id'] == 'ped_01' for x in result['issues']))
        self.assertTrue(any(x['code'] == 'role_weight_digest_differs' and x['actor_id'] == 'ped_02'
                            for x in result['issues']))
        self.assertEqual(result['result'], 'failed')

    def test_role_version_gap_does_not_hide_same_roles_weight_conflict(self):
        data = add_second_complete_role(make_bundle())
        request, ports = make_case(data)
        manifest = resource_manifest(request, data)
        del manifest['actors'][0]['versions']
        weight = next(item for item in manifest['actors'][0]['files'] if item['kind'] == 'model_weight')
        weight['sha256'] = 'f' * 64
        add_external(request, ports, 'resource_manifest_ref', manifest)
        result = execute(request, ports)
        issues = [x for x in result['issues'] if x['actor_id'] == 'ped_01']
        self.assertTrue(any(item['kind'] == 'gap' for item in issues))
        self.assertIn('role_weight_digest_differs', [item['code'] for item in issues])
        self.assertEqual(result['result'], 'failed')

    def test_missing_resource_actor_id_does_not_hide_other_roles_conflict(self):
        data = add_second_complete_role(make_bundle())
        request, ports = make_case(data)
        manifest = resource_manifest(request, data)
        del manifest['actors'][0]['actor_id']
        weight = next(item for item in manifest['actors'][1]['files'] if item['kind'] == 'model_weight')
        weight['sha256'] = 'f' * 64
        add_external(request, ports, 'resource_manifest_ref', manifest)
        result = execute(request, ports)
        self.assertIn('resource_actor_id_unavailable', [x['code'] for x in result['issues']])
        self.assertTrue(any(x['code'] == 'role_weight_digest_differs' and x['actor_id'] == 'ped_02'
                            for x in result['issues']))
        self.assertEqual(result['result'], 'failed')

    def test_missing_model_config_preserves_other_role_audit(self):
        data = add_second_complete_role(make_bundle())
        actor = next(x for x in data['actual_spec']['scene']['actors'] if x['actor_id'] == 'ped_01')
        actor['behavior']['pure_visual_model'] = None
        data['registry']['run_spec'] = deepcopy(data['actual_spec'])
        data['registry']['run_spec_sha256'] = sha256(canonical(data['actual_spec'])).hexdigest()
        request, ports = make_case(data)
        add_external(request, ports, 'resource_manifest_ref', resource_manifest(request, data))
        result = execute(request, ports)
        self.assertIn('role_model_config_unavailable', [x['code'] for x in result['issues']])
        roles = {x['actor_id']: x for x in result['role_diagnostic']['roles']}
        self.assertEqual(roles['ped_02']['control']['status'], 'passed')

    def test_source_receipt_pid_must_be_an_integer_not_boolean(self):
        request, ports = make_case()
        add_source(request, ports)
        source = request['source_evidence']
        source['process_identity']['pid'] = 1
        key = ('audit', 'source/receipt.json')
        receipt = json.loads(ports.external[key])
        receipt['pid'] = True
        raw = canonical(receipt)
        ports.external[key] = raw
        source['receipt_ref'].update(nbytes=len(raw), sha256=sha256(raw).hexdigest())
        result = execute(request, ports)
        self.assertIn('client_source_receipt_differs', [x['code'] for x in result['issues']])
        self.assertEqual(result['result'], 'failed')

    def test_malformed_request_values_produce_diagnostics(self):
        values = (None, False, 0, '', [], {}, ['x'])
        paths = (('scope',), ('scope', 'episode_id'), ('run_anchor',), ('run_anchor', 'registry_path'),
                 ('frame_seal',), ('frame_seal', 'rows'), ('run_spec_ref',), ('run_spec_ref', 'identity_basis'),
                 ('run_spec_ref', 'file_identity'), ('capture_inputs',), ('capture_manifest_ref',),
                 ('registry_file_identity',), ('root_identities',), ('root_identities', 0, 'role'),
                 ('root_identities', 0, 'root_id'), ('root_identities', 0, 'path'), ('evidence_root_identities',),
                 ('reader_challenge',), ('expected_binding_sha256',), ('source_evidence',),
                 ('resource_manifest_ref',), ('limits',), ('limits', 'max_files'))
        base, _ = make_case()
        for path in paths:
            for value in values:
                with self.subTest(path=path, value=value):
                    request, (_, ports) = deepcopy(base), make_case()
                    target = request
                    for key in path[:-1]:
                        target = target[key]
                    target[path[-1]] = deepcopy(value)
                    result = execute(request, ports)
                    self.assertIn(result['result'], ('failed', 'unknown'))
                    self.assertFalse(result['formal_episode_complete'])

    def test_external_evidence_roots_and_references_are_bound_before_reads(self):
        for case in ('missing_root', 'duplicate_path_conflict', 'receipt_root'):
            with self.subTest(case=case):
                request, ports = make_case()
                ref = add_external(request, ports, 'sensor_expectations_ref',
                                   {'schema_version': 'm05.role_sensor_expectations.v1',
                                    'scope': request['scope'], 'roles': []})
                if case == 'missing_root':
                    request['evidence_root_identities'] = []
                elif case == 'duplicate_path_conflict':
                    request['resource_manifest_ref'] = dict(ref, sha256='f' * 64)
                else:
                    ports.generate_receipt = True
                    def alter(receipt):
                        item = next(x for x in receipt['files'] if x['root'] == 'evidence')
                        item['root_id'] = 'foreign'
                    ports.receipt_mutator = alter
                result = execute(request, ports)
                codes = [x['code'] for x in result['issues']]
                expected = {'missing_root': 'evidence_root_identity_unavailable',
                    'duplicate_path_conflict': 'external_evidence_reference_differs',
                    'receipt_root': 'reader_file_root_differs'}[case]
                self.assertIn(expected, codes)
                if case != 'receipt_root':
                    self.assertEqual(ports.calls, [])

    def test_external_roots_cannot_alias_readers_or_each_other(self):
        for case in ('same_capture', 'under_capture', 'above_capture', 'same_identity',
                     'nested_evidence', 'evidence_identity'):
            with self.subTest(case=case):
                request, ports = make_case()
                add_external(request, ports, 'sensor_expectations_ref',
                             {'schema_version': 'm05.role_sensor_expectations.v1',
                              'scope': request['scope'], 'roles': []})
                root = request['evidence_root_identities'][0]
                capture = next(item for item in request['root_identities'] if item['role'] == 'capture')
                if case == 'same_capture':
                    root['path'] = capture['path']
                elif case == 'under_capture':
                    root['path'] = capture['path'] + '/roles'
                elif case == 'above_capture':
                    root['path'] = '/synthetic'
                elif case == 'same_identity':
                    root['file_identity'] = deepcopy(capture['file_identity'])
                else:
                    second = {'root_id': 'audit2', 'path': '/synthetic/evidence/nested',
                              'file_identity': {'kind': 'posix_dev_ino', 'device': 1, 'file': 16}}
                    if case == 'evidence_identity':
                        second.update(path='/synthetic/other-evidence', file_identity=deepcopy(root['file_identity']))
                    request['evidence_root_identities'].append(second)
                name = 'roles/' + sha256(b'ped_02').hexdigest() + '/before.jsonl'
                raw = ports.files[name]
                request['sensor_expectations_ref'].update(relative_path=name, nbytes=len(raw),
                                                          sha256=sha256(raw).hexdigest())
                ports.external[('audit', name)] = raw
                result = execute(request, ports)
                self.assertEqual(result['result'], 'failed')
                self.assertEqual(ports.calls, [])
                self.assertTrue(any(x['code'] in ('evidence_root_paths_overlap',
                    'evidence_root_file_identities_alias') for x in result['issues']))


if __name__ == '__main__':
    unittest.main()
