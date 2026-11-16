"""Linux file-identity and actual-row checks for trace sealing."""
from dataclasses import replace
import hashlib
import os
from pathlib import Path
import sys
import tempfile
import unittest


ROOT=Path(__file__).resolve().parents[3]
sys.path[:0]=[str(ROOT/'src'),str(ROOT/'batches/B095_pedestrian_decision_20261110/tests')]
from test_pure_visual_runtime import make_spec
from test_capture_timing_fixture import run_delayed_fixture
from trajectory_game.recording import Recorder


@unittest.skipUnless(os.name=='posix' and Path('/proc/self/stat').exists(),
                     'restricted Linux file handles required')
class TraceSealTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='b099-trace-seal-');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.summary,_,rows=run_delayed_fixture()
        self.spec=replace(make_spec(),episodes=({'episode_id':'fixture','seed':1},))
        self.recorder=Recorder(self.root/'trace');self.recorder.begin(self.spec,{})
        self.addCleanup(self.close_if_open)
        for row in rows.rows:self.recorder.write_frame(row)

    def close_if_open(self):
        if self.recorder.stream is not None:self.recorder.stream.close();self.recorder.stream=None

    def test_seal_uses_actual_trace_rows_and_preserves_finish(self):
        seal=self.recorder.seal_frames('fixture')
        data=(self.root/'trace/steps.jsonl').read_bytes()
        spec=(self.root/'trace/resolved_run_spec.json').read_bytes()
        self.assertEqual((seal.rows,seal.first_frame,seal.last_frame),(4,0,3))
        self.assertEqual((seal.steps_nbytes,seal.steps_sha256),(len(data),hashlib.sha256(data).hexdigest()))
        self.assertEqual(seal.run_spec_file_sha256,hashlib.sha256(spec).hexdigest())
        self.assertIsNone(self.recorder.stream)
        self.assertIsNone(self.recorder.finish(self.summary))
        self.assertTrue((self.root/'trace/episode_summary.json').is_file())
        with self.assertRaises(ValueError):self.recorder.seal_frames('fixture')

    def test_replaced_path_with_same_bytes_does_not_match_open_writer(self):
        self.recorder.stream.flush()
        path=self.root/'trace/steps.jsonl';data=path.read_bytes();path.rename(path.with_name('old-steps.jsonl'))
        path.write_bytes(data)
        with self.assertRaisesRegex(ValueError,'recorder stream differ'):self.recorder.seal_frames('fixture')
        self.assertIsNotNone(self.recorder.stream)

    def test_extra_or_truncated_rows_and_wrong_episode_are_rejected(self):
        with self.assertRaisesRegex(ValueError,'episode or frame'):self.recorder.seal_frames('wrong')
        self.recorder.stream.flush()
        path=self.root/'trace/steps.jsonl'
        with path.open('ab') as stream:stream.write(b'{"incomplete":true}')
        with self.assertRaisesRegex(ValueError,'truncated'):self.recorder.seal_frames('fixture')
        self.assertIsNotNone(self.recorder.stream)


if __name__=='__main__':unittest.main()
