import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('delta', Path(__file__).resolve().parents[1] / 'scripts/checkpoint_delta.py')
delta = importlib.util.module_from_spec(spec)
spec.loader.exec_module(delta)


class DeltaTests(unittest.TestCase):
    def test_exact_round_trip_for_different_lengths_and_chunk_boundaries(self):
        for size in (0, 17, delta.CHUNK + 19):
            with self.subTest(size=size), tempfile.TemporaryDirectory() as folder:
                base, source, archive, restored = (Path(folder) / n for n in ('base', 'source', 'archive', 'restored'))
                base.write_bytes(b'parent' * 128)
                payload = (b'changed' * (size // 7 + 1))[:size]
                source.write_bytes(payload)
                receipt = delta.pack(source, base, archive, retire_source=True)
                self.assertTrue(receipt['reconstruction_verified'])
                self.assertFalse(source.exists())
                self.assertFalse(list(Path(folder).glob('*.json')))
                self.assertEqual(len(list((Path(folder)/'.delta-receipts').glob('*.json'))), 1)
                delta.restore(archive, base, restored)
                self.assertEqual(restored.read_bytes(), payload)
                with self.assertRaises(ValueError):
                    delta.restore(archive, base, restored)

    def test_corruption_and_wrong_base_fail_without_output(self):
        with tempfile.TemporaryDirectory() as folder:
            base, source, archive, restored = (Path(folder) / n for n in ('base', 'source', 'archive', 'restored'))
            base.write_bytes(b'original'); source.write_bytes(b'candidate')
            delta.pack(source, base, archive)
            self.assertTrue(source.exists())
            base.write_bytes(b'wrong')
            with self.assertRaises(ValueError):
                delta.restore(archive, base, restored)
            self.assertFalse(restored.exists())
            base.write_bytes(b'original')
            archive.write_bytes(archive.read_bytes()[:-3])
            with self.assertRaises((ValueError, delta.zlib.error)):
                delta.restore(archive, base, restored)
            self.assertFalse(restored.exists())
            self.assertEqual(source.read_bytes(), b'candidate')

    def test_source_and_base_cannot_be_same_or_symlink(self):
        with tempfile.TemporaryDirectory() as folder:
            base, link, archive = (Path(folder) / n for n in ('base', 'link', 'archive'))
            base.write_bytes(b'original'); link.symlink_to(base)
            for source in (base, link):
                with self.assertRaises(ValueError):
                    delta.pack(source, base, archive, retire_source=True)
            self.assertEqual(base.read_bytes(), b'original')


if __name__ == '__main__':
    unittest.main()
