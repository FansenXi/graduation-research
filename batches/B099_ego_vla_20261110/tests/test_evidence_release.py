import copy
from dataclasses import FrozenInstanceError, asdict, replace
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH.parents[1]/'src'))
from trajectory_game.contracts import RecoveryCameraSubject, RecoveryEvidenceSubject
from trajectory_game.recovery_evidence import RecoveryEvidenceVerifier, _ReleaseReader


KINDS = ('camera_installation', 'coverage', 'error_bounds', 'navigation_reference', 'vehicle_geometry')
FLAGS = {'camera_installation':'installation_verified', 'coverage':'coverage_verified',
         'error_bounds':'bounds_verified', 'navigation_reference':'reference_verified', 'vehicle_geometry':'geometry_verified'}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode('utf-8')


def subject_sha(value):
    return sha(json_bytes(asdict(value)))


class EvidenceFixture:
    def __init__(self, parent):
        self.root = parent/'release'
        self.root.mkdir()
        cameras = (RecoveryCameraSubject('front','1'*64,'2'*64), RecoveryCameraSubject('left','3'*64,'4'*64))
        self.subject = RecoveryEvidenceSubject('visual_estimate',cameras,'estimate-v1','5'*64,'tracker-v1',
            'conservative_swept_v2','6'*64,'road_s_l_right_v1','dry-town-v1','vehicle-model-a',
            'geometry-a','vehicle_specification','7'*64)
        self.subject_hash = subject_sha(self.subject)
        self.validator = b'validated frozen evaluation code\n'
        self.dataset = b'held-out dataset manifest and hashes\n'
        self.resources = []
        self.add_resource('validator_code','resources/validator.txt',self.validator)
        self.add_resource('validation_dataset','resources/dataset.txt',self.dataset)
        approval = {'schema_version':'recovery_evidence_approval.v1','subject_sha256':self.subject_hash,
                    'required_kinds':list(KINDS),'verdict':'approved','review_id':'independent-review-01'}
        self.add_resource('approval','resources/approval.json',json_bytes(approval))
        self.entries = []
        for camera in cameras:
            self.add_record('camera_installation',camera)
        for kind in KINDS[1:]:
            self.add_record(kind,None)
        self.registry = {'schema_version':'recovery_evidence_registry.v2','subject_sha256':self.subject_hash,
                         'required_kinds':list(KINDS),'entries':self.entries,'resources':self.resources}
        self.verifier = self.freeze()

    def write(self, path, data):
        target = self.root/path
        target.parent.mkdir(parents=True,exist_ok=True)
        target.write_bytes(data)
        return sha(data)

    def add_resource(self, kind, path, data):
        digest = self.write(path,data)
        self.resources.append({'kind':kind,'relative_path':path,'file_sha256':digest})

    def add_record(self, kind, camera):
        sensor = camera.sensor_id if camera else None
        target_hash = subject_sha(camera) if camera else self.subject_hash
        conditions = {'scenario_domain_id':self.subject.scenario_domain_id,'coordinate_version':self.subject.coordinate_version}
        if camera:
            conditions.update(sensor_id=camera.sensor_id,sensor_spec_sha256=camera.sensor_spec_sha256,
                              calibration_sha256=camera.calibration_sha256)
        if kind == 'vehicle_geometry':
            for field in ('vehicle_model_id','vehicle_geometry_id','vehicle_geometry_source','vehicle_geometry_sha256'):
                conditions[field] = getattr(self.subject,field)
        results = {FLAGS[kind]:True,'metrics':{'measurement':.1},'thresholds':{'limit':.2}}
        if kind == 'coverage':
            results.update(occlusion_test_passed=True,reachable_envelope_test_passed=True)
        if kind == 'error_bounds':
            results.update(acceleration_covered=True,shape_change_covered=True,motion_bound_horizon_s=3.1)
        record = {'schema_version':'recovery_evidence_record.v1','kind':kind,'sensor_id':sensor,'subject_sha256':target_hash,
                  'verdict':'passed','validator_code_sha256':sha(self.validator),'validation_dataset_sha256':sha(self.dataset),
                  'conditions':conditions,'results':results}
        path = 'records/'+kind+('-'+sensor if sensor else '')+'.json'
        self.entries.append({'kind':kind,'sensor_id':sensor,'relative_path':path,'file_sha256':self.write(path,json_bytes(record)),
                             'schema_version':'recovery_evidence_record.v1','subject_sha256':target_hash})

    def freeze(self):
        digest = self.write('registry.json',json_bytes(self.registry))
        return RecoveryEvidenceVerifier(self.root,'registry.json',digest)

    def entry(self, kind, sensor=None):
        return next(x for x in self.entries if x['kind']==kind and x['sensor_id']==sensor)

    def edit_record(self, kind, sensor, edit):
        entry = self.entry(kind,sensor)
        path = entry['relative_path']
        record = json.loads((self.root/path).read_text(encoding='utf-8'))
        edit(record)
        entry['file_sha256'] = self.write(path,json_bytes(record))
        self.verifier = self.freeze()

    def edit_approval(self, edit):
        item = next(x for x in self.resources if x['kind']=='approval')
        approval = json.loads((self.root/item['relative_path']).read_text(encoding='utf-8'))
        edit(approval)
        item['file_sha256'] = self.write(item['relative_path'],json_bytes(approval))
        self.verifier = self.freeze()

    def replace_dataset_with_validator_bytes(self, relative_path):
        item = next(x for x in self.resources if x['kind']=='validation_dataset')
        item['relative_path'] = relative_path
        item['file_sha256'] = sha(self.validator)
        for entry in self.entries:
            path = entry['relative_path']
            record = json.loads((self.root/path).read_text(encoding='utf-8'))
            record['validation_dataset_sha256'] = sha(self.validator)
            entry['file_sha256'] = self.write(path,json_bytes(record))
        self.verifier = self.freeze()

    def verify(self, subject=None, kinds=KINDS):
        return self.verifier.verify(subject or self.subject, kinds)


class EvidenceReleaseTests(unittest.TestCase):
    def setUp(self):
        work = BATCH/'work'
        work.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix='evidence_cpu_',dir=work)
        self.fixture = EvidenceFixture(Path(self.temp.name))

    def tearDown(self):
        self.temp.cleanup()

    def test_valid_release_is_deterministic_and_complete(self):
        f = self.fixture
        report = f.verify()
        self.assertTrue(report.verified)
        self.assertEqual(report.subject_sha256, f.subject_hash)
        self.assertEqual(len(report.items), 6)
        self.assertEqual({x.sensor_id for x in report.items if x.kind=='camera_installation'}, {'front','left'})
        self.assertTrue(all(x.status=='verified' for x in report.items))
        self.assertEqual(report, f.verify())
        with self.assertRaises(FrozenInstanceError):
            report.verified = False

    @unittest.skipUnless(os.name=='nt','Windows extended-length root')
    def test_extended_root_verifies_same_files_and_report(self):
        f=self.fixture;extended=Path('\\\\?\\'+str(f.root.resolve()))
        registry_hash=sha((f.root/'registry.json').read_bytes())
        report=RecoveryEvidenceVerifier(extended,'registry.json',registry_hash).verify(f.subject,KINDS)
        self.assertTrue(report.verified);self.assertEqual(report,f.verify())

    @unittest.skipUnless(os.name=='nt','Windows extended-length files')
    def test_long_file_under_normal_and_extended_release_root(self):
        f=self.fixture;extended=Path('\\\\?\\'+str(f.root.resolve()))
        relative=('a'*100)+'/'+('b'*100)+'/test.bin';target=extended/relative
        target.parent.mkdir(parents=True);target.write_bytes(b'long evidence')
        try:
            self.assertGreater(len(str(target)),260)
            self.assertEqual(_ReleaseReader(f.root).read(relative),b'long evidence')
            self.assertEqual(_ReleaseReader(extended).read(relative),b'long evidence')
        finally:
            target.unlink();target.parent.rmdir();target.parent.parent.rmdir()

    def test_missing_registry_and_registry_hash_mismatch_fail(self):
        f = self.fixture
        absent = RecoveryEvidenceVerifier(f.root,'absent.json','a'*64).verify(f.subject,KINDS)
        self.assertFalse(absent.verified)
        self.assertIsNone(absent.registry_sha256)
        (f.root/'registry.json').write_bytes(b'{}')
        altered = f.verify()
        self.assertFalse(altered.verified)
        self.assertEqual(altered.registry_sha256, sha(b'{}'))
        self.assertTrue(all(x.status=='mismatch' for x in altered.items))

    def test_tampered_or_missing_record_and_resource_fail(self):
        f = self.fixture
        entry = f.entry('coverage')
        (f.root/entry['relative_path']).write_bytes(b'{}')
        report = f.verify()
        self.assertFalse(report.verified)
        self.assertEqual(next(x for x in report.items if x.kind=='coverage').status,'mismatch')
        resource = next(x for x in f.resources if x['kind']=='validation_dataset')
        (f.root/resource['relative_path']).unlink()
        report = f.verify()
        self.assertFalse(report.verified)
        self.assertTrue(all(x.status=='missing' for x in report.items))

    def test_self_attested_hash_does_not_release_evidence(self):
        f = self.fixture
        for path in f.root.rglob('*'):
            if path.is_file():
                path.unlink()
        self.assertFalse(RecoveryEvidenceVerifier(f.root,'registry.json','f'*64).verify(f.subject,KINDS).verified)

    def test_camera_set_must_be_unique_complete_and_bound(self):
        f = self.fixture
        duplicate = replace(f.subject,cameras=(f.subject.cameras[0],f.subject.cameras[0]))
        unsorted = replace(f.subject,cameras=tuple(reversed(f.subject.cameras)))
        changed = replace(f.subject,cameras=(replace(f.subject.cameras[0],calibration_sha256='9'*64),f.subject.cameras[1]))
        for subject in (duplicate,unsorted,changed,replace(f.subject,cameras=())):
            with self.subTest(subject=subject):
                self.assertFalse(f.verify(subject).verified)
        f.entries.remove(f.entry('camera_installation','left'))
        f.verifier = f.freeze()
        self.assertFalse(f.verify().verified)

    def test_camera_receipts_cannot_be_cross_wired(self):
        f = self.fixture
        left, right = f.entry('camera_installation','front'), f.entry('camera_installation','left')
        left['relative_path'],right['relative_path'] = right['relative_path'],left['relative_path']
        left['file_sha256'],right['file_sha256'] = right['file_sha256'],left['file_sha256']
        f.verifier = f.freeze()
        report = f.verify()
        self.assertFalse(report.verified)
        self.assertTrue(all(x.status=='mismatch' for x in report.items if x.kind=='camera_installation'))

    def test_duplicate_registration_and_reduced_required_kinds_fail(self):
        f = self.fixture
        f.entries.append(copy.deepcopy(f.entries[0]))
        f.verifier = f.freeze()
        self.assertFalse(f.verify().verified)
        self.assertFalse(f.verify(kinds=KINDS[:-1]).verified)
        self.assertFalse(f.verify(kinds=KINDS+('coverage',)).verified)

    def test_bad_conditions_version_result_or_independent_resource_fail(self):
        cases = [
            ('coverage',lambda r:r['conditions'].__setitem__('scenario_domain_id','other')),
            ('coverage',lambda r:r.__setitem__('schema_version','unknown')),
            ('coverage',lambda r:r['results'].__setitem__('occlusion_test_passed',False)),
            ('coverage',lambda r:r['results'].__setitem__('metrics',{})),
            ('error_bounds',lambda r:r['results'].__setitem__('motion_bound_horizon_s',3.0)),
            ('error_bounds',lambda r:r['results'].__setitem__('shape_change_covered',False)),
            ('vehicle_geometry',lambda r:r['conditions'].__setitem__('vehicle_model_id','other')),
            ('vehicle_geometry',lambda r:r.__setitem__('validator_code_sha256','9'*64)),
            ('navigation_reference',lambda r:r.pop('sensor_id')),
        ]
        for kind, mutation in cases:
            with self.subTest(kind=kind,mutation=mutation):
                with tempfile.TemporaryDirectory(prefix='case_',dir=Path(self.temp.name)) as directory:
                    fixture = EvidenceFixture(Path(directory))
                    fixture.edit_record(kind,None,mutation)
                    self.assertFalse(fixture.verify().verified)

    def test_actual_independent_approval_is_required(self):
        f = self.fixture
        f.edit_approval(lambda approval:approval.__setitem__('verdict','pending'))
        self.assertFalse(f.verify().verified)
        f.edit_approval(lambda approval:approval.update(verdict='approved',subject_sha256='a'*64))
        self.assertFalse(f.verify().verified)

    def test_wrong_subject_vehicle_source_or_registry_version_fail(self):
        f = self.fixture
        for changed in (replace(f.subject,vehicle_model_id='other'),
                        replace(f.subject,vehicle_geometry_sha256='8'*64),
                        replace(f.subject,vehicle_geometry_source='simulator_own_geometry_diagnostic'),
                        replace(f.subject,coverage_rule_version='conservative_swept_v1')):
            with self.subTest(subject=changed):
                self.assertFalse(f.verify(changed).verified)
        f.registry['schema_version'] = 'recovery_evidence_registry.v1'
        f.verifier = f.freeze()
        self.assertFalse(f.verify().verified)

    def test_invalid_or_escaping_paths_and_directory_fail(self):
        f = self.fixture
        for bad in ('../outside.txt','/outside.txt','C:/outside.txt','records\\coverage.json','records//coverage.json','./registry.json'):
            with self.subTest(path=bad):
                verifier = RecoveryEvidenceVerifier(f.root,bad,'a'*64)
                self.assertFalse(verifier.verify(f.subject,KINDS).verified)
        entry = f.entry('coverage')
        entry['relative_path'] = 'records'
        f.verifier = f.freeze()
        self.assertFalse(f.verify().verified)

    def test_symlink_to_outside_root_fails(self):
        f = self.fixture
        outside_dir = Path(self.temp.name)/'outside'
        outside_dir.mkdir()
        outside = outside_dir/'outside.json'
        outside.write_bytes((f.root/f.entry('coverage')['relative_path']).read_bytes())
        link = f.root/'escaped'
        try:
            os.symlink(outside_dir,link,target_is_directory=True)
        except OSError as exc:
            if os.name != 'nt':
                self.skipTest('symlink creation unavailable: '+str(exc))
            result = subprocess.run(['cmd.exe','/d','/c','mklink','/J',str(link),str(outside_dir)],capture_output=True)
            if result.returncode:
                self.skipTest('directory junction creation unavailable')
        try:
            entry = f.entry('coverage')
            entry['relative_path'] = 'escaped/outside.json'
            f.verifier = f.freeze()
            self.assertFalse(f.verify().verified)
            if os.name=='nt':
                extended=Path('\\\\?\\'+str(f.root.resolve()))
                report=RecoveryEvidenceVerifier(extended,'registry.json',sha((f.root/'registry.json').read_bytes())).verify(f.subject,KINDS)
                self.assertFalse(report.verified)
        finally:
            if os.name == 'nt':
                os.rmdir(link)
            else:
                link.unlink()

    def test_different_files_with_identical_bytes_are_valid(self):
        f = self.fixture
        f.write('resources/dataset.txt',f.validator)
        f.replace_dataset_with_validator_bytes('resources/dataset.txt')
        self.assertTrue(f.verify().verified)

    def test_windows_case_alias_of_same_resource_fails(self):
        if os.name != 'nt':
            self.skipTest('case-insensitive Windows path test')
        f = self.fixture
        alias = 'RESOURCES/VALIDATOR.TXT'
        self.assertTrue((f.root/alias).is_file())
        f.replace_dataset_with_validator_bytes(alias)
        report = f.verify()
        self.assertFalse(report.verified)
        self.assertIn('same file',report.items[0].reason)
        if os.name=='nt':
            extended=Path('\\\\?\\'+str(f.root.resolve()))
            report=RecoveryEvidenceVerifier(extended,'registry.json',sha((f.root/'registry.json').read_bytes())).verify(f.subject,KINDS)
            self.assertFalse(report.verified);self.assertIn('same file',report.items[0].reason)

    def test_hard_link_alias_of_same_resource_fails(self):
        f = self.fixture
        link = f.root/'resources'/'validator_alias.txt'
        try:
            os.link(f.root/'resources'/'validator.txt',link)
        except OSError as exc:
            self.skipTest('hard links unavailable: '+str(exc))
        f.replace_dataset_with_validator_bytes('resources/validator_alias.txt')
        report = f.verify()
        self.assertFalse(report.verified)
        self.assertIn('same file',report.items[0].reason)
        if os.name=='nt':
            extended=Path('\\\\?\\'+str(f.root.resolve()))
            report=RecoveryEvidenceVerifier(extended,'registry.json',sha((f.root/'registry.json').read_bytes())).verify(f.subject,KINDS)
            self.assertFalse(report.verified);self.assertIn('same file',report.items[0].reason)

    def test_same_root_symlink_or_junction_alias_fails(self):
        f = self.fixture
        link = f.root/'resource_alias'
        try:
            os.symlink(f.root/'resources',link,target_is_directory=True)
        except OSError as exc:
            if os.name != 'nt':
                self.skipTest('symlink creation unavailable: '+str(exc))
            result = subprocess.run(['cmd.exe','/d','/c','mklink','/J',str(link),str(f.root/'resources')],capture_output=True)
            if result.returncode:
                self.skipTest('directory junction creation unavailable')
        try:
            f.replace_dataset_with_validator_bytes('resource_alias/validator.txt')
            report = f.verify()
            self.assertFalse(report.verified)
            self.assertIn('same file',report.items[0].reason)
        finally:
            if os.name == 'nt':
                os.rmdir(link)
            else:
                link.unlink()

    def test_duplicate_json_keys_and_nonfinite_numbers_fail(self):
        f = self.fixture
        for data in (b'{"schema_version":"x","schema_version":"y"}',b'{"x":1e999}'):
            digest = f.write('registry.json',data)
            report = RecoveryEvidenceVerifier(f.root,'registry.json',digest).verify(f.subject,KINDS)
            self.assertFalse(report.verified)
            self.assertTrue(all(x.status=='failed' for x in report.items))


if __name__ == '__main__':
    unittest.main()
