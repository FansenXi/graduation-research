"""A result cannot be silently detached from its frozen image/prompt matrix."""
from hashlib import sha256
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest

BATCH=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(BATCH),str(BATCH/'tests')]
from analyse import analyse, verified_records, event_history_class, GPU
from probe import matrix_for_sample
from test_pairing import sample


def hexdigest(data):return sha256(data).hexdigest()


class AnalysisIntegrityTests(unittest.TestCase):
    def test_frozen_binding_rejects_consistent_fake_images(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);source=sample(); files={}
            for i,image in enumerate(source['images']):
                content=f'synthetic-frame-{i}'.encode()
                image['sha256']=hexdigest(content)
                files['input/'+image['path']]=content
            matrix=matrix_for_sample(source)
            dataset={'samples':[source],'missing':[],'training_performed':False}
            files['input/inputs.json']=json.dumps(dataset).encode()
            files['matrix/matrix.jsonl']=(''.join(json.dumps(r)+'\n' for r in matrix)).encode()
            manifest={'source_commit':'synthetic','device_uuid':GPU,'container':'xfs-grad-trajectory169-gpu4-v2',
                      'training_performed':False,'queries':45,'samples':1,
                      'files_sha256':{name:hexdigest(data) for name,data in files.items()}}
            bundle=root/'test.tar.gz'
            with tarfile.open(bundle,'w:gz') as tar:
                for name,data in {**files,'manifest.json':json.dumps(manifest).encode()}.items():
                    info=tarfile.TarInfo(name);info.size=len(data);tar.addfile(info,io.BytesIO(data))
            results=root/'results.jsonl'
            def write_results(rows):
                results.write_text(''.join(json.dumps(row)+'\n' for row in rows),encoding='utf-8')
            rows=[dict(row,raw_response='{"action":"STOP"}',action='STOP',inference_ms=1.,
                       legacy_answer_matches=False if row['legacy_prompt_exact'] else None) for row in matrix]
            write_results(rows)
            receipt=root/'receipt.json'
            checkpoint={'config.json':'x','configuration_internvl_chat.py':'x','modeling_internvl_chat.py':'x',
                        'tokenizer_config.json':'x','vocab.json':'x','merges.txt':'x','model.safetensors':'weight'}
            proof={'status':'passed','training_performed':False,'gpu_uuid':GPU,
                   'container':'xfs-grad-trajectory169-gpu4-v2','bundle_sha256':hexdigest(bundle.read_bytes()),
                   'lock':'/desay200T/ct/dev/uid06604/dev/gpu169_4_operator.lock','lock_held_during_run':True,
                   'source_commit':'synthetic','inference':{'results_sha256':hexdigest(results.read_bytes()),'queries':45,
                     'revision':'revision','weight_sha256':'weight','checkpoint_files_sha256':checkpoint,
                     'tokenizer_sha256':{'vocab.json':'x'},'runtime_versions':{'torch':'synthetic'},
                     'loaded_code_sha256':{'model_class':{'sha256':'x'},'tokenizer_class':{'sha256':'x'}}},
                   'inference_gpu':{'records':[{'gpu_uuid':GPU,'pid':1}]},
                   'resource_before':{'card':f'4, {GPU}, 0, 0','compute_processes':[],'carla_ports':[]},
                   'resource_after':{'card':f'4, {GPU}, 0, 0','compute_processes':[]}}
            receipt.write_text(json.dumps(proof),encoding='utf-8')
            summary=analyse(results,root/'analysis',receipt,bundle)
            self.assertEqual(summary['queries'],45)
            self.assertEqual(summary['paired_sample_orders'],5)
            self.assertIn('state_legacy->state_events',summary['pairs'])
            self.assertEqual(summary['same_input_repeats']['disagreement_groups'],0)
            self.assertEqual(summary['by_original_replay_match']['state_legacy->state_events|legacy_mismatch']['pairs'],5)
            self.assertEqual(summary['dedup_changed_by_source_and_order']['state_legacy->state_dedup|episode/recent|order_0']['pairs'],1)
            self.assertEqual(summary['event_history_strata']['state_only->state_events|initialization_only']['pairs'],5)
            old_summary=(root/'analysis/summary.json').read_bytes()
            with self.assertRaises(FileExistsError):analyse(results,root/'analysis',receipt,bundle)
            self.assertEqual((root/'analysis/summary.json').read_bytes(),old_summary)
            for row in rows:
                if row['order']==0:row['image_sha256']=['fake']*3
            write_results(rows)
            proof['inference']['results_sha256']=hexdigest(results.read_bytes())
            receipt.write_text(json.dumps(proof),encoding='utf-8')
            with self.assertRaises(ValueError):verified_records(results,bundle,receipt)

    def test_merged_initial_event_with_policy_activation_is_not_initialization_only(self):
        history=[{'origin':'initialization','intent_activations':[{'origin':'initialization'},
                                                                   {'origin':'policy_submission'}]}]
        self.assertEqual(event_history_class(history),'contains_policy_submission')


if __name__=='__main__':unittest.main()
