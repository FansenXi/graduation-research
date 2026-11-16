"""CPU tests for schedule binding, worker identity, cleanup, and result evidence."""
from copy import deepcopy
from hashlib import sha256
import io
import json
from pathlib import Path
import struct
import sys
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

BATCH=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(BATCH))
import supplement_launch as launch
from supplement import REPEATS
from supplement_runner import validate_prepared_bundle
from supplement_trace import (build_matrix_mode, make_repeat_schedule, check_repeat_equivalence,
                              count_nonfinite_bits, matrix_decision, verify_worker_output)


def original_plan():
    rows=[]
    for process in ('A','B'):
        for round_no in range(5):
            order=list(REPEATS[round_no:]+REPEATS[:round_no])
            if process=='B':order.reverse()
            for position,sample in enumerate(order):
                rows.append({'process':process,'round':round_no,'position':position,'sample_id':sample,
                             'hook_mode':'no_hook','actual_tokens':'not_captured','logits':'not_captured',
                             'choices':['STOP'],'prompt':'test','prompt_sha256':sha256(b'test').hexdigest()})
    return rows


def repeat_rows(schedule,process):
    pixel={'sha256':'a'*64,'shape':[3,3,448,448],'dtype':'bfloat16','byte_order':'little','bytes':3*3*448*448*2}
    rows=[];blob=bytearray();identity={'process':process,'container_pid':23,'start_ticks':42}
    environment=b'{}\n';environment_sha=sha256(environment).hexdigest()
    for index,item in enumerate(row for row in schedule if row['process']==process):
        mode=item['hook_mode'];capture=None;first=None;steps=[]
        if mode!='no_hook':
            capture={'pixel_tensor':pixel,'input_ids':[[1]],'attention_mask':[[1]],'generated_token_ids':[[2]]}
        if mode=='full_hook':
            raw=struct.pack('<fff',.25,.5,1.25);first={'offset':len(blob),'length':len(raw),'sha256':sha256(raw).hexdigest(),
                'shape':[1,3],'dtype':'torch.float32','byte_order':'little',
                'nonfinite_counts':{'nan':0,'positive_infinity':0,'negative_infinity':0}}
            blob.extend(raw);steps=[{'input_ids':[1],'allowed_token_ids':[2],'pre_mask_logits':[1.25]}]
        rows.append(dict(item,kind='repeat',container_pid=23,start_ticks=42,sequence=index,
                         environment_sha256=environment_sha,pixel_tensor=pixel,token_capture=capture,
                         first_logits=first,allowed_logits=steps,raw_response='{"action":"STOP"}',action='STOP'))
    return rows,bytes(blob),environment,identity


def archive(members):
    output=io.BytesIO()
    with tarfile.open(fileobj=output,mode='w:gz') as tar:
        for name,data in members:
            info=tarfile.TarInfo(name);info.size=len(data);tar.addfile(info,io.BytesIO(data))
    return output.getvalue()


class RunnerTests(unittest.TestCase):
    def test_each_sample_position_and_process_covers_three_modes(self):
        original=original_plan();rows=make_repeat_schedule(original,REPEATS)
        self.assertEqual(len(rows),150)
        for process in ('A','B'):
            for sample in REPEATS:
                for position in range(5):
                    group=[row for row in rows if row['process']==process and row['sample_id']==sample and row['position']==position]
                    self.assertEqual({row['cycle'] for row in group},{0,1,2})
                    self.assertEqual({row['hook_mode'] for row in group},{'no_hook','io_hook','full_hook'})
        altered=deepcopy(original);altered[0]['position']=4
        with self.assertRaises(ValueError):make_repeat_schedule(altered,REPEATS)

    def test_repeat_variation_falls_back_but_bad_input_or_fabricated_tokens_fails(self):
        rows,_,_,_=repeat_rows(make_repeat_schedule(original_plan(),REPEATS),'A')
        self.assertEqual(check_repeat_equivalence(rows,REPEATS,'A')['recommended_matrix_hook'],'full_hook')
        altered=deepcopy(rows);altered[0]['raw_response']='{ "action": "STOP" }'
        self.assertEqual(check_repeat_equivalence(altered,REPEATS,'A')['recommended_matrix_hook'],'no_hook')
        altered=deepcopy(rows);row=next(item for item in altered if item['hook_mode']=='no_hook');row['token_capture']={}
        with self.assertRaises(ValueError):check_repeat_equivalence(altered,REPEATS,'A')
        altered=deepcopy(rows);row=next(item for item in altered if item['hook_mode']=='io_hook');row['token_capture']['input_ids']=[[99]]
        with self.assertRaises(ValueError):check_repeat_equivalence(altered,REPEATS,'A')
        altered=deepcopy(rows);row=next(item for item in altered if item['hook_mode']=='full_hook');row['allowed_logits'][0]['pre_mask_logits']=['nan']
        with self.assertRaises(ValueError):check_repeat_equivalence(altered,REPEATS,'A')

    def test_nonfinite_bit_counts_cover_numpy_and_standard_library(self):
        cases=[('torch.float32','<IIII',[0x3f800000,0x7f800000,0xff800000,0x7fc00001]),
               ('torch.float16','<HHHH',[0x3c00,0x7c00,0xfc00,0x7e01]),
               ('torch.bfloat16','<HHHH',[0x3f80,0x7f80,0xff80,0x7fc1]),
               ('torch.float64','<QQQQ',[0x3ff0000000000000,0x7ff0000000000000,0xfff0000000000000,0x7ff8000000000001])]
        expected={'nan':1,'positive_infinity':1,'negative_infinity':1}
        for dtype,fmt,words in cases:
            raw=struct.pack(fmt,*words)
            self.assertEqual(count_nonfinite_bits(raw,dtype,'little'),expected)
            with patch('supplement_trace._np',None):self.assertEqual(count_nonfinite_bits(raw,dtype,'little'),expected)

    def test_matrix_mode_uses_both_processes_and_cross_process_stability(self):
        schedule=make_repeat_schedule(original_plan(),REPEATS)
        rows_a,_,_,_=repeat_rows(schedule,'A');rows_b,_,_,_=repeat_rows(schedule,'B')
        for row in rows_b:row.update(container_pid=24,start_ticks=43)
        keys=('revision','weight_sha256','checkpoint_files_sha256','tokenizer_files_sha256','loaded_code_sha256',
              'versions','python_version','torch_cuda_version','visible_device_name','preprocessing','prepared_summary_sha256')
        env_a={key:'same' for key in keys};env_b=deepcopy(env_a)
        env_a['identity']={'process':'A','container_pid':23,'start_ticks':42}
        env_b['identity']={'process':'B','container_pid':24,'start_ticks':43}
        uuid='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
        gpu_a={'status':'verified','process':'A','host_pid':101,'container_pid':23,'start_ticks':42,'gpu_uuid':uuid}
        gpu_b={'status':'verified','process':'B','host_pid':102,'container_pid':24,'start_ticks':43,'gpu_uuid':uuid}
        decide=lambda a,b,ea=env_a,eb=env_b:matrix_decision(a,b,ea,eb,gpu_a,gpu_b,REPEATS)
        self.assertEqual(decide(rows_a,rows_b)['hook_mode'],'full_hook')
        changed=deepcopy(rows_b);changed[0]['raw_response']='{ "action": "STOP" }'
        self.assertEqual(decide(rows_a,changed)['hook_mode'],'no_hook')
        changed=deepcopy(rows_b)
        for row in changed:
            if row['sample_id']==REPEATS[0]:row['raw_response']='{ "action": "STOP" }'
        decision=decide(rows_a,changed)
        self.assertEqual(decision['hook_mode'],'no_hook');self.assertIn('cross_process_response_variation',decision['reasons'])
        altered=deepcopy(env_b);altered['revision']='other'
        with self.assertRaises(ValueError):decide(rows_a,rows_b,env_a,altered)
        changed=deepcopy(rows_b);row=next(item for item in changed if item['hook_mode']=='full_hook')
        row['token_capture']['generated_token_ids']=[]
        with self.assertRaises(ValueError):decide(rows_a,changed)
        changed=deepcopy(rows_b);row=next(item for item in changed if item['hook_mode']=='full_hook');row['first_logits']={}
        with self.assertRaises(ValueError):decide(rows_a,changed)
        changed=deepcopy(rows_b)
        for row in changed:
            if row['sample_id']==REPEATS[0]:row['pixel_tensor']={'sha256':'other'}
        with self.assertRaises(ValueError):decide(rows_a,changed)

    def test_worker_output_binds_process_schedule_and_logit_bytes(self):
        schedule=make_repeat_schedule(original_plan(),REPEATS)
        rows,blob,environment,identity=repeat_rows(schedule,'A')
        with TemporaryDirectory() as directory:
            root=Path(directory);(root/'environment.json').write_bytes(environment)
            (root/'results.jsonl').write_text(''.join(json.dumps(row)+'\n' for row in rows),encoding='utf-8')
            (root/'first_logits.bin').write_bytes(blob)
            (root/'hook_equivalence.json').write_text(json.dumps(check_repeat_equivalence(rows,REPEATS,'A')),encoding='utf-8')
            self.assertEqual(verify_worker_output(root,identity,schedule,[],REPEATS)['queries'],75)
            (root/'first_logits.bin').write_bytes(b'X'+blob[1:])
            with self.assertRaises(ValueError):verify_worker_output(root,identity,schedule,[],REPEATS)
            (root/'first_logits.bin').write_bytes(blob)
            changed=deepcopy(identity);changed['start_ticks']+=1
            with self.assertRaises(ValueError):verify_worker_output(root,changed,schedule,[],REPEATS)

    def test_b_repeat_binary_is_verified_before_matrix(self):
        schedule=make_repeat_schedule(original_plan(),REPEATS)
        rows,blob,environment,identity=repeat_rows(schedule,'B')
        with TemporaryDirectory() as directory:
            root=Path(directory);(root/'environment.json').write_bytes(environment)
            (root/'results.jsonl').write_text(''.join(json.dumps(row)+'\n' for row in rows),encoding='utf-8')
            (root/'first_logits.bin').write_bytes(blob)
            (root/'hook_equivalence.json').write_text(json.dumps(check_repeat_equivalence(rows,REPEATS,'B')),encoding='utf-8')
            verify_worker_output(root,identity,schedule,[],REPEATS,repeats_only=True)
            (root/'first_logits.bin').write_bytes(blob+b'extra')
            with self.assertRaises(ValueError):verify_worker_output(root,identity,schedule,[],REPEATS,repeats_only=True)
            (root/'first_logits.bin').write_bytes(b'X'+blob[1:])
            with self.assertRaises(ValueError):verify_worker_output(root,identity,schedule,[],REPEATS,repeats_only=True)

    def test_full_matrix_verifier_binds_every_row_to_two_repeat_proofs(self):
        schedule=make_repeat_schedule(original_plan(),REPEATS)
        keys=('revision','weight_sha256','checkpoint_files_sha256','tokenizer_files_sha256','loaded_code_sha256',
              'versions','python_version','torch_cuda_version','visible_device_name','preprocessing','prepared_summary_sha256')
        uuid='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
        for varies in (False,True):
            with self.subTest(varies=varies),TemporaryDirectory() as directory:
                root=Path(directory);device=root/'device';device.mkdir();outputs={};rows_by_process={};blobs={}
                identities={'A':{'process':'A','container_pid':23,'start_ticks':42},
                            'B':{'process':'B','container_pid':24,'start_ticks':43}}
                for process in ('A','B'):
                    out=root/('process_'+process);out.mkdir();outputs[process]=out
                    rows,blob,_,_=repeat_rows(schedule,process);identity=identities[process]
                    env={key:'same' for key in keys};env['identity']=identity
                    environment=(json.dumps(env)+'\n').encode();(out/'environment.json').write_bytes(environment)
                    env_sha=sha256(environment).hexdigest()
                    for row in rows:row.update(container_pid=identity['container_pid'],start_ticks=identity['start_ticks'],environment_sha256=env_sha)
                    if varies and process=='B':rows[0]['raw_response']='{ "action": "STOP" }'
                    (out/'results.jsonl').write_text(''.join(json.dumps(row)+'\n' for row in rows),encoding='utf-8')
                    (out/'first_logits.bin').write_bytes(blob);(out/'ready.json').write_text(json.dumps(identity))
                    proof=check_repeat_equivalence(rows,REPEATS,process)
                    (out/'hook_equivalence.json').write_text(json.dumps(proof))
                    gpu={'status':'verified','process':process,'host_pid':101 if process=='A' else 102,
                         'container_pid':identity['container_pid'],'start_ticks':identity['start_ticks'],'gpu_uuid':uuid}
                    (device/('worker_'+process+'_attribution.json')).write_text(json.dumps(gpu))
                    (out/'gpu_verified.json').write_text(json.dumps(gpu))
                    rows_by_process[process]=rows;blobs[process]=bytearray(blob)
                a=outputs['A'];b=outputs['B']
                h=lambda path:sha256(path.read_bytes()).hexdigest()
                receipt={'status':'passed','identity':identities['A'],'results_sha256':h(a/'results.jsonl'),
                         'first_logits_sha256':h(a/'first_logits.bin'),'environment_sha256':h(a/'environment.json'),
                         'hook_equivalence_sha256':h(a/'hook_equivalence.json')}
                (a/'receipt.json').write_text(json.dumps(receipt))
                mode=build_matrix_mode(a,b,schedule,REPEATS);expected_mode='no_hook' if varies else 'full_hook'
                self.assertEqual(mode['decision']['hook_mode'],expected_mode)
                (b/'matrix_mode.json').write_text(json.dumps(mode));mode_sha=h(b/'matrix_mode.json')
                matrix=[{'sample_id':REPEATS[0],'choices':['STOP'],'prompt':'synthetic','test_index':index} for index in range(4080)]
                rows=rows_by_process['B'];blob=blobs['B'];pixel=rows[0]['pixel_tensor'];env_sha=h(b/'environment.json')
                repeat_evidence={key:mode['evidence_sha256'][key] for key in ('repeat_A','repeat_B')}
                for index,planned in enumerate(matrix):
                    capture=first=None;steps=[]
                    if expected_mode=='full_hook':
                        capture={'pixel_tensor':pixel,'input_ids':[[1]],'attention_mask':[[1]],'generated_token_ids':[[2]]}
                        raw=struct.pack('<fff',.25,.5,1.25)
                        first={'offset':len(blob),'length':len(raw),'sha256':sha256(raw).hexdigest(),
                               'shape':[1,3],'dtype':'torch.float32','byte_order':'little',
                               'nonfinite_counts':{'nan':0,'positive_infinity':0,'negative_infinity':0}}
                        blob.extend(raw);steps=[{'input_ids':[1],'allowed_token_ids':[2],'pre_mask_logits':[1.25]}]
                    rows.append(dict(planned,kind='matrix',hook_mode=expected_mode,process='B',container_pid=24,start_ticks=43,
                        sequence=75+index,environment_sha256=env_sha,pixel_tensor=pixel,token_capture=capture,first_logits=first,
                        allowed_logits=steps,raw_response='{"action":"STOP"}',action='STOP',matrix_mode_sha256=mode_sha,
                        matrix_repeat_evidence_sha256=repeat_evidence,matrix_mode_reasons=mode['decision']['reasons']))
                (b/'results.jsonl').write_text(''.join(json.dumps(row)+'\n' for row in rows),encoding='utf-8')
                (b/'first_logits.bin').write_bytes(blob)
                verified=verify_worker_output(b,identities['B'],schedule,matrix,REPEATS)
                self.assertEqual(verified['queries'],4155)
                rows[75]['matrix_repeat_evidence_sha256']=dict(repeat_evidence,repeat_A='0'*64)
                (b/'results.jsonl').write_text(''.join(json.dumps(row)+'\n' for row in rows),encoding='utf-8')
                with self.assertRaises(ValueError):verify_worker_output(b,identities['B'],schedule,matrix,REPEATS)

    def test_archive_rejects_tamper_duplicate_and_path_escape(self):
        payload=b'input';manifest={'files_sha256':{'input.txt':sha256(payload).hexdigest()}}
        meta=json.dumps(manifest).encode()
        result=launch.verified_archive(archive([('manifest.json',meta),('input.txt',payload)]))
        self.assertEqual(result[1]['input.txt'],payload)
        with self.assertRaises(ValueError):launch.verified_archive(archive([('manifest.json',meta),('input.txt',b'changed')]))
        with self.assertRaises(ValueError):launch.verified_archive(archive([('manifest.json',meta),('input.txt',payload),('input.txt',payload)]))
        bad={'files_sha256':{'../escape':sha256(payload).hexdigest()}}
        with self.assertRaises(ValueError):launch.verified_archive(archive([('manifest.json',json.dumps(bad).encode()),('../escape',payload)]))
        with TemporaryDirectory() as directory:
            path=Path(directory)/'fake.tar.gz';path.write_bytes(b'bad')
            with self.assertRaises(ValueError):validate_prepared_bundle(path)

    def test_process_proof_rejects_wrong_gpu_or_reused_pid(self):
        top='PID COMMAND\n101 python /run/worker.py --process A\n'
        uuid='GPU-required';xml='<root><gpu><uuid>GPU-required</uuid><processes><process_info><pid>101</pid></process_info></processes></gpu></root>'
        ready={'process':'A','container_pid':12,'start_ticks':34}
        lookup=lambda pid:{'namespace_pids':[pid,12],'start_ticks':34,'process_start_utc':'time'}
        self.assertEqual(launch.process_proof(top,xml,'/run/worker.py','A',ready,lookup,uuid)['host_pid'],101)
        with self.assertRaises(ValueError):launch.process_proof(top,xml.replace(uuid,'GPU-other'),'/run/worker.py','A',ready,lookup,uuid)
        reused=lambda pid:{'namespace_pids':[pid,12],'start_ticks':35,'process_start_utc':'time'}
        with self.assertRaises(ValueError):launch.process_proof(top,xml,'/run/worker.py','A',ready,reused,uuid)

    def test_running_gpu_has_only_the_verified_worker(self):
        uuid='GPU-required'
        state={'card':'4, GPU-required, 1000, 20','compute_processes':['GPU-required, 101, python, 1000'],
               'carla_ports':[]}
        launch.require_worker_only(state,uuid,101)
        for changed in [dict(state,compute_processes=[]),
                        dict(state,compute_processes=state['compute_processes']+['GPU-required, 202, python, 10']),
                        dict(state,carla_ports=['LISTEN :22600'])]:
            with self.assertRaises(RuntimeError):launch.require_worker_only(changed,uuid,101)

    def test_cleanup_finds_worker_before_ready_and_rejects_pid_reuse(self):
        top='PID COMMAND\n101 python /run/worker.py --process A\n';empty='PID COMMAND\n'
        lookup=lambda pid:{'namespace_pids':[pid,12],'start_ticks':34,'process_start_utc':'time'}
        with patch.object(launch,'command',side_effect=[top,empty,empty]),patch.object(launch,'lookup_process',lookup), \
             patch.object(launch,'terminate_worker') as terminate,patch.object(launch.time,'sleep'):
            result=launch.cleanup_worker('container','/run/worker.py','A',None)
        self.assertEqual(result['status'],'gone');self.assertEqual(terminate.call_args.args[3]['start_ticks'],34)
        known={'host_pid':101,'container_pid':12,'start_ticks':33}
        with patch.object(launch,'command',return_value=top),patch.object(launch,'lookup_process',lookup), \
             patch.object(launch,'terminate_worker') as terminate:
            with self.assertRaises(RuntimeError):launch.cleanup_worker('container','/run/worker.py','A',known)
            terminate.assert_not_called()

    def test_loading_failure_and_timeout_still_cleanup(self):
        for timeout in (False,True):
            with self.subTest(timeout=timeout),TemporaryDirectory() as directory:
                root=Path(directory);device=root/'device';device.mkdir()
                cfg={'gpu':'g','container':'c','resources':'/r','checkpoint':'/checkpoint','slot':'slot'}
                child=MagicMock();child.poll.return_value=None if timeout else 1
                with patch.object(launch.subprocess,'Popen',return_value=child), \
                     patch.object(launch,'cleanup_worker',return_value={'status':'gone','identity':None,'signal':None}) as clean, \
                     patch.object(launch.time,'monotonic',side_effect=[0,241] if timeout else [0]), \
                     patch.object(launch,'command',return_value='PID COMMAND\n'):
                    with self.assertRaises((RuntimeError,TimeoutError)):launch.supervise_worker(cfg,root,'A',device)
                clean.assert_called_once()
                result=json.loads((device/'worker_A_cleanup.json').read_text())
                self.assertEqual(result['status'],'gone');self.assertTrue(result['original_error'])

    def test_cleanup_retries_own_worker_until_exit(self):
        with TemporaryDirectory() as directory:
            root=Path(directory);device=root/'device';device.mkdir()
            cfg={'container':'c','gpu':'GPU-required'}
            idle={'card':'4, GPU-required, 0, 0','compute_processes':[],'carla_ports':[]}
            busy={'card':'4, GPU-required, 100, 10','compute_processes':['GPU-required, 101, python, 100'],
                  'carla_ports':[]}
            with patch.object(launch,'command',return_value='PID COMMAND\n'), \
                 patch.object(launch,'find_worker',side_effect=[{'host_pid':101},None,None,None,None,None]), \
                 patch.object(launch,'resource_state',side_effect=[busy,idle,idle]),patch.object(launch.time,'sleep'):
                result=launch.wait_for_clear(cfg,root,device)
            self.assertEqual(result['status'],'clear');self.assertEqual(result['resource_state'],idle)

    def test_cleanup_reports_external_gpu_and_ports_without_terminating_them(self):
        with TemporaryDirectory() as directory:
            root=Path(directory);device=root/'device';device.mkdir();cfg={'container':'c','gpu':'GPU-required'}
            state={'card':'4, GPU-required, 100, 10','compute_processes':['GPU-required, 202, python, 100'],
                   'carla_ports':['LISTEN :22600']}
            with patch.object(launch,'command',return_value='PID COMMAND\n'),patch.object(launch,'find_worker',return_value=None), \
                 patch.object(launch,'resource_state',return_value=state),patch.object(launch,'terminate_worker') as terminate:
                result=launch.wait_for_clear(cfg,root,device)
            self.assertEqual(result['status'],'external_or_unattributed_occupancy')
            self.assertEqual(result['external_gpu_pids'],[202]);terminate.assert_not_called()

    def test_cleanup_query_failure_is_bounded_and_pid_reuse_is_external(self):
        with TemporaryDirectory() as directory:
            root=Path(directory);device=root/'device';device.mkdir();cfg={'container':'c','gpu':'GPU-required'}
            with patch.object(launch,'command',side_effect=OSError('device query failed')) as command,patch.object(launch.time,'sleep'):
                result=launch.wait_for_clear(cfg,root,device,attempts=3)
            self.assertEqual(result['status'],'unverified');self.assertEqual(command.call_count,3)
            (device/'worker_A_start.json').write_text(json.dumps({'host_pid':101,'start_ticks':33}))
            state={'card':'4, GPU-required, 10, 1','compute_processes':['GPU-required, 101, python, 10'],'carla_ports':[]}
            with patch.object(launch,'command',return_value='PID COMMAND\n'),patch.object(launch,'find_worker',return_value=None), \
                 patch.object(launch,'lookup_process',return_value={'start_ticks':34}),patch.object(launch,'resource_state',return_value=state), \
                 patch.object(launch,'terminate_worker') as terminate:
                result=launch.wait_for_clear(cfg,root,device)
            self.assertEqual(result['external_gpu_pids'],[101]);terminate.assert_not_called()


if __name__=='__main__':unittest.main()
