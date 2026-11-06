import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from reproduce_research import prepare_stage, verify_entry


class ReplayContractTests(unittest.TestCase):
    def test_fresh_replay_retains_source_and_input_but_changes_output(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            run = root / 'batches/old_run'; (run / '_sources').mkdir(parents=True)
            source = run / '_sources/audit.py'; source.write_text('pass')
            launcher = dict(source_hashes={'audit.py': hashlib.sha256(source.read_bytes()).hexdigest()}, command=['docker', 'exec', 'old-python', '/canonical/batches/old_run/_sources/audit.py', '--input', '/canonical/frozen-input', '--output', '/canonical/old-result'])
            lp = run / 'launcher.json'; lp.write_text(json.dumps(launcher))
            entry = dict(path=str(lp.relative_to(root)), sha256=hashlib.sha256(lp.read_bytes()).hexdigest())
            registry = dict(canonical_remote_root='/canonical', stages=[dict(id='a', kind='CPU', launcher=entry)])
            target = root / 'batches/B056_delivery/runs/new'
            command, _, out = prepare_stage(root, registry, 'a', target)
            self.assertEqual(command[-1], str(target / 'results'))
            self.assertEqual(command[command.index('--input')+1], str(root) + '/frozen-input')
            self.assertFalse(out.exists())
            target.mkdir(parents=True)
            with self.assertRaises(ValueError): prepare_stage(root, registry, 'a', target)
            source.write_text('modified')
            with self.assertRaises(ValueError): prepare_stage(root, registry, 'a', target.with_name('another'))

    def test_changed_artifact_and_escape_are_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve(); (root / 'x').write_bytes(b'x')
            with self.assertRaises(ValueError): verify_entry(root, dict(path='x', sha256='0'*64))
            with self.assertRaises(ValueError): verify_entry(root, dict(path='../x', sha256='0'*64))


if __name__ == '__main__': unittest.main()
