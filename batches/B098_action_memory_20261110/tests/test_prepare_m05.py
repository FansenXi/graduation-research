"""M05 drafts preserve the registered schedule and only change planned factors."""
from copy import deepcopy
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
sys.path.insert(0,str(BATCH))
import prepare_m05 as prepare


class M05DraftTests(unittest.TestCase):
    @staticmethod
    def directory_link(link,target):
        if os.name=='nt':
            result=subprocess.run(['cmd','/c','mklink','/J',str(link),str(target)],capture_output=True,text=True)
            if result.returncode:raise RuntimeError('could not create test junction: '+result.stderr)
        else:link.symlink_to(target,target_is_directory=True)

    @staticmethod
    def remove_directory_link(link):
        if os.name=='nt':link.rmdir()
        else:link.unlink()

    @classmethod
    def setUpClass(cls):
        path='batches/B098_action_memory_20261110/records/m05_execution_schedule_v1.json'
        raw=subprocess.check_output(['git','show','42ca42d:'+path],cwd=ROOT)
        if sha256(raw).hexdigest()!=prepare.SCHEDULE_SHA256:raise ValueError('registered schedule hash differs')
        cls.schedule=json.loads(raw);cls.templates=prepare.verified_templates(cls.schedule)

    def test_stage_one_has_six_controlled_and_two_legacy_groups_per_repeat(self):
        rows,common=prepare.derive_configs(self.schedule,self.templates,1)
        self.assertEqual(len(rows),16);self.assertEqual(len(common),64)
        self.assertEqual([row['group'] for row,_ in rows[:8]],list(prepare.GROUPS))
        self.assertEqual([row['group'] for row,_ in rows[8:]],list(reversed(prepare.GROUPS)))
        for trial,config in rows:
            self.assertEqual(config['episodes'],[{'episode_id':trial['episode_id'],'seed':90501}])
            self.assertEqual(config['carla_quality'],'Epic')
            self.assertIs(config['resources']['degraded_visual_audit'],False)
            model=prepare._role(config)['behavior']['pure_visual_model']
            if trial['group'] in prepare.GROUPS[:6]:
                self.assertEqual((model['memory_mode'],model['m05_arm']),('m05',trial['group']))
            else:
                self.assertEqual(model['memory_mode'],trial['group'].removeprefix('historical_'))
                self.assertNotIn('m05_arm',model)

    def test_stage_two_drafts_keep_common_configuration_and_registered_seed_order(self):
        first,common=prepare.derive_configs(self.schedule,self.templates,1)
        second,other=prepare.derive_configs(self.schedule,self.templates,2)
        self.assertEqual(len(second),32);self.assertEqual(common,other)
        self.assertEqual([item[0]['seed'] for item in second],[90502]*16+[90503]*16)
        self.assertEqual([item[0]['group'] for item in second[:8]],
                         ['C','D','E','F','historical_none','historical_recent','A','B'])
        self.assertEqual(len({item[0]['episode_id'] for item in first+second}),48)

    def test_schedule_pair_order_identity_and_gpu_are_required(self):
        for mutation in ('order','pair','duplicate','gpu','quality'):
            with self.subTest(mutation=mutation):
                value=deepcopy(self.schedule)
                if mutation=='order':value['trials'][0],value['trials'][1]=value['trials'][1],value['trials'][0]
                elif mutation=='pair':value['trials'][0]['pair_id']='wrong'
                elif mutation=='duplicate':value['trials'][1]['episode_id']=value['trials'][0]['episode_id']
                elif mutation=='gpu':value['gpu']['physical_index']=3
                else:value['visual_quality']['required_carla_quality']='Low'
                with self.assertRaises(ValueError):prepare.validate_schedule(value)

    def test_source_template_drift_and_wrong_runtime_settings_are_rejected(self):
        for mutation in ('extra_difference','action_order','server_gpu','quality','clock','weights'):
            with self.subTest(mutation=mutation):
                value=deepcopy(self.templates)
                if mutation=='extra_difference':value['baseline_recent']['scene']['timeout_frames']+=1
                elif mutation=='action_order':
                    for name in ('baseline_none','baseline_recent'):
                        prepare._role(value[name])['behavior']['pure_visual_model']['enabled_actions'].reverse()
                elif mutation=='server_gpu':value['server_configuration']['gpu_uuid']='other'
                elif mutation=='quality':value['protocol']['carla_quality']='Low'
                elif mutation=='clock':value['server_configuration']['simulation_dt_s']=.1
                else:value['server_configuration']['weights_sha256']='0'*64
                with self.assertRaises(ValueError):prepare.derive_configs(self.schedule,value,1)

    def test_template_hash_verification_detects_changed_source_bytes(self):
        with TemporaryDirectory() as directory:
            root=Path(directory)
            for relative in prepare.TEMPLATES.values():
                target=root/relative;target.parent.mkdir(parents=True,exist_ok=True)
                target.write_bytes((ROOT/relative).read_bytes())
            prepare.verified_templates(self.schedule,root)
            (root/prepare.TEMPLATES['baseline_none']).write_bytes(b'{}')
            with self.assertRaises(ValueError):prepare.verified_templates(self.schedule,root)

    def test_written_configs_are_hashed_marked_and_cannot_be_overwritten(self):
        rows,common=prepare.derive_configs(self.schedule,self.templates,1)
        with TemporaryDirectory(prefix='m05-draft-test-',dir=BATCH/'work') as directory:
            target=Path(directory);target.rmdir()
            manifest=prepare.write_draft(target,rows,source_commit='a'*40,schedule_hash=prepare.SCHEDULE_SHA256,
                                         stage=1,common_hash=common)
            self.assertEqual(manifest['status'],'draft_not_dispatchable');self.assertIs(manifest['dispatch_ready'],False)
            self.assertEqual(len(manifest['episodes']),16)
            for episode in manifest['episodes']:
                self.assertEqual(sha256((target/episode['config_path']).read_bytes()).hexdigest(),episode['config_sha256'])
            with self.assertRaises(FileExistsError):
                prepare.write_draft(target,rows,source_commit='a'*40,schedule_hash=prepare.SCHEDULE_SHA256,
                                    stage=1,common_hash=common)
        with TemporaryDirectory() as directory:
            with self.assertRaises(ValueError):
                prepare.write_draft(Path(directory)/'outside',rows,source_commit='a'*40,
                                    schedule_hash=prepare.SCHEDULE_SHA256,stage=1,common_hash=common)

    def test_nested_output_cannot_change_an_existing_draft_tree(self):
        first,common=prepare.derive_configs(self.schedule,self.templates,1)
        second,_=prepare.derive_configs(self.schedule,self.templates,2)
        with TemporaryDirectory(prefix='m05-draft-test-',dir=BATCH/'work') as directory:
            target=Path(directory);target.rmdir()
            prepare.write_draft(target,first,source_commit='a'*40,schedule_hash=prepare.SCHEDULE_SHA256,
                                stage=1,common_hash=common)
            def files():
                return {path.relative_to(target).as_posix():sha256(path.read_bytes()).hexdigest()
                        for path in target.rglob('*') if path.is_file()}
            original=files()
            for nested in (target/'nested',target/'configs'/'nested'):
                with self.subTest(nested=nested):
                    with self.assertRaisesRegex(ValueError,'direct child'):
                        prepare.write_draft(nested,second,source_commit='a'*40,
                                            schedule_hash=prepare.SCHEDULE_SHA256,stage=2,common_hash=common)
                    self.assertFalse(nested.exists())
                    self.assertEqual(files(),original)

    def test_redirected_work_directory_cannot_write_outside_batch(self):
        rows,common=prepare.derive_configs(self.schedule,self.templates,1)
        with TemporaryDirectory(prefix='m05-root-test-',dir=BATCH/'work') as directory:
            root=Path(directory);batch=root/'batch';outside=root/'outside'
            batch.mkdir();outside.mkdir();link=batch/'work'
            self.directory_link(link,outside)
            try:
                with patch.object(prepare,'BATCH',batch):
                    with self.assertRaisesRegex(ValueError,'must not be redirected'):
                        prepare.write_draft(link/'draft',rows,source_commit='a'*40,
                                            schedule_hash=prepare.SCHEDULE_SHA256,stage=1,common_hash=common)
                self.assertEqual(list(outside.iterdir()),[])
            finally:
                self.remove_directory_link(link)

    def test_redirected_batch_directory_cannot_write_outside_batch(self):
        rows,common=prepare.derive_configs(self.schedule,self.templates,1)
        with TemporaryDirectory(prefix='m05-batch-test-',dir=BATCH/'work') as directory:
            root=Path(directory);outside=root/'outside';work=outside/'work'
            work.mkdir(parents=True);link=root/'batch'
            self.directory_link(link,outside)
            try:
                with patch.object(prepare,'BATCH',link):
                    with self.assertRaisesRegex(ValueError,'batch directory must not be redirected'):
                        prepare.write_draft(link/'work'/'draft',rows,source_commit='a'*40,
                                            schedule_hash=prepare.SCHEDULE_SHA256,stage=1,common_hash=common)
                self.assertEqual(list(work.iterdir()),[])
            finally:self.remove_directory_link(link)


if __name__=='__main__':unittest.main()
