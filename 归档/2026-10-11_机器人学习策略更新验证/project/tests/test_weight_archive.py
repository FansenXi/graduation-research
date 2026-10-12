import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

SCRIPTS=Path(__file__).resolve().parents[1]/'scripts'
sys.path.insert(0,str(SCRIPTS))
from checkpoint_delta import pack
from archive_checkpoint import write_archive
from verify_artifact_archive import verify


class WeightArchiveTests(unittest.TestCase):
    def test_retired_weight_archive_preserves_original_checkpoint_identity(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);checkpoint=root/'checkpoint';checkpoint.mkdir()
            base=root/'base';base.write_bytes(b'parent')
            source=checkpoint/'model-001.safetensors';source.write_bytes(b'new policy')
            metadata=checkpoint/'pilot_receipt.json';metadata.write_text('{"step": 100}')
            logical={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in (source,metadata)}
            expected=hashlib.sha256(json.dumps(logical,sort_keys=True,separators=(',',':')).encode()).hexdigest()
            pack(source,base,checkpoint/'model-001.safetensors.vladelta',retire_source=True)
            output=root/'checkpoint.tar'
            with output.open('wb') as f:
                write_archive(checkpoint,expected,f)
            result=verify(output)
            self.assertTrue(result['verified'])
            self.assertEqual(result['logical_checkpoint_sha256'],expected)
            self.assertEqual(result['verified_files'],3)
            with self.assertRaisesRegex(ValueError,'identity mismatch'):
                write_archive(checkpoint,'0'*64,io.BytesIO())

    def test_corrupt_delta_not_archived_as_valid_model(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);checkpoint=root/'checkpoint';checkpoint.mkdir()
            base=root/'base';base.write_bytes(b'parent')
            source=checkpoint/'model.safetensors';source.write_bytes(b'child')
            archive=checkpoint/'model.safetensors.vladelta'
            pack(source,base,archive,retire_source=True)
            archive.write_bytes(archive.read_bytes()+b'corruption')
            with self.assertRaisesRegex(ValueError,'matching reconstruction'):
                write_archive(checkpoint,'0'*64,io.BytesIO())
