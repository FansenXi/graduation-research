"""Cached NPZ fields retain all sampled IDs, pixel bytes and target conventions."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import numpy as np

ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from predict_bank import samples
from pilot_core import digest,file_hash


class CacheTests(unittest.TestCase):
    def test_expert_windows_and_gripper_transform_are_unchanged(self):
        with tempfile.TemporaryDirectory() as folder:
            folder=Path(folder);n=12
            arrays={'image':np.arange(n*2*2*3,dtype=np.uint8).reshape(n,2,2,3),
                    'wrist_image':np.full((n,2,2,3),17,dtype=np.uint8),'state':np.arange(n*8).reshape(n,8).astype(np.float32),
                    'action':np.arange(n*7).reshape(n,7).astype(np.float32)/100}
            episode=folder/'e.npz';np.savez_compressed(episode,**arrays)
            sha=file_hash(episode);manifest=folder/'manifest.json'
            manifest.write_text(json.dumps({'episodes':[{'id':'e','path':'e.npz','sha256':sha,'split':'validation','task':'t','language':'task'}]}))
            calls=[];original=np.lib.npyio.NpzFile.__getitem__
            def counted(obj,key):calls.append(key);return original(obj,key)
            with patch.object(np.lib.npyio.NpzFile,'__getitem__',counted):
                result=list(samples(manifest=manifest,max_per_trace=2))
            self.assertEqual(sorted(calls),['action','image','state','wrist_image'])
            for row,index in zip(result,[0,4]):
                self.assertEqual(row[0],digest([sha,index]))
                np.testing.assert_array_equal(row[3]['full_image'],arrays['image'][index])
                expected=arrays['action'][index:index+8].copy();expected[:,-1]=1-np.clip(expected[:,-1],0,1)
                np.testing.assert_array_equal(row[4],expected)
                row[3]['state'][:]=999
            np.testing.assert_array_equal(arrays['state'][0],np.arange(8))

    def test_history_fields_read_once_and_errored_trajectory_skipped(self):
        with tempfile.TemporaryDirectory() as folder:
            folder=Path(folder);arrays={'query_step':np.array([0,8,16]),'full_image':np.zeros((3,2,2,3),dtype=np.uint8),
                'wrist_image':np.ones((3,2,2,3),dtype=np.uint8),'state':np.ones((3,8),dtype=np.float32)}
            trace=folder/'trace.npz';np.savez_compressed(trace,**arrays);sha=file_hash(trace)
            bank=folder/'bank.json';bank.write_text(json.dumps({'partition':'history','banks':[{'path':'trace.npz','sha256':sha,'source_status':'success','task':'t','language':'task'},
                {'source_status':'error'}]}))
            calls=[];original=np.lib.npyio.NpzFile.__getitem__
            def counted(obj,key):calls.append(key);return original(obj,key)
            with patch.object(np.lib.npyio.NpzFile,'__getitem__',counted):result=list(samples(bank=bank,max_per_trace=2))
            self.assertEqual(sorted(calls),['full_image','query_step','state','wrist_image'])
            self.assertEqual([row[0] for row in result],[digest([sha,0]),digest([sha,2])])
