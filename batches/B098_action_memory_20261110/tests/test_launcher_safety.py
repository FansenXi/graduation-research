"""GPU launch preparation rejects collisions and checks every reserved CARLA port."""
import ast
from pathlib import Path
import re
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

BATCH=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(BATCH))
import launch


class LaunchSafetyTests(unittest.TestCase):
    def test_existing_manifest_is_never_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            batch=Path(directory);work=batch/'work';work.mkdir()
            bundle=work/'frozen.tar.gz';manifest=bundle.with_suffix('.manifest.json')
            manifest.write_bytes(b'keep existing manifest')
            with patch.object(launch,'BATCH',batch):
                with self.assertRaises(FileExistsError):
                    launch.prepare(work/'unused-inputs',work/'unused-matrix',bundle)
            self.assertEqual(manifest.read_bytes(),b'keep existing manifest')
            self.assertFalse(bundle.exists())

    def test_existing_local_run_is_rejected_before_ssh(self):
        with tempfile.TemporaryDirectory() as directory:
            batch=Path(directory);work=batch/'work';work.mkdir()
            bundle=work/'frozen.tar.gz';bundle.write_bytes(b'frozen')
            existing=work/'gpu_runs'/'run1';existing.mkdir(parents=True)
            with patch.object(launch,'BATCH',batch),patch.object(launch.subprocess,'run') as call:
                with self.assertRaises(FileExistsError):launch.run(bundle,'run1','slot1')
                call.assert_not_called()

    def test_remote_preflight_checks_all_three_ports(self):
        module=ast.parse(launch.REMOTE_SCRIPT)
        capture=next(node for node in module.body if isinstance(node,ast.FunctionDef) and node.name=='capture')
        stub=ast.fix_missing_locations(ast.Module(body=[capture],type_ignores=[]))
        sockets='\n'.join(f'LISTEN 0 128 0.0.0.0:{port} 0.0.0.0:*' for port in (22600,22601,22602,22603))
        def command(args):
            if args[0]=='ss':return sockets
            if any(x.startswith('--query-gpu=') for x in args):return '4, gpu, 0, 0'
            return ''
        env={'command':command,'uuid':'gpu','re':re,'time':time}
        exec(compile(stub,'remote-preflight','exec'),env)
        ports=env['capture']()['carla_ports']
        self.assertEqual(len(ports),3)
        self.assertTrue(any(':22602 ' in row for row in ports))
        self.assertFalse(any(':22603 ' in row for row in ports))


if __name__=='__main__':unittest.main()
