"""Small manifest-backed pilot dataset; preserves complete 8-action windows."""
from collections import Counter
import json,os,random
from pathlib import Path
from types import SimpleNamespace
import numpy as np
import torch
from torch.utils.data import IterableDataset
from pilot_core import load_manifest,normalize_q99,validate_episode,file_hash
from runtime import ROOT,checkpoint_identity,check_repo

def validate_training(cfg):
    if int(os.environ.get('WORLD_SIZE','1'))!=1:
        raise ValueError('Pilot supports one GPU; distributed episode sampling is not implemented')
    if cfg.resume or cfg.use_diffusion or cfg.use_film or not cfg.use_lora or not cfg.use_l1_regression:
        raise ValueError('Pilot requires fresh LoRA on merged L1 parent, no FiLM, no resume')
    if not cfg.use_proprio or cfg.num_images_in_input!=2 or cfg.lora_dropout!=0:
        raise ValueError('Pilot requires two images, proprio and zero LoRA dropout')
    if cfg.image_aug or cfg.use_val_set or not cfg.merge_lora_during_training or cfg.save_latest_checkpoint_only:
        raise ValueError('Pilot uses fixed eval-style preprocessing, external validation and separate merged saves')
    if cfg.max_steps<1 or cfg.grad_accumulation_steps<1 or cfg.save_freq<1:
        raise ValueError('Invalid training step configuration')
    if cfg.dataset_name!='libero_goal_no_noops':raise ValueError('Use the fixed LIBERO dataset key')
    if any(int(s)<=0 for s in cfg.pilot_save_steps.split(',')):raise ValueError('Invalid save steps')
    check_repo(Path.cwd())
    if not Path(cfg.vla_path).is_dir():raise ValueError('Use a pinned local merged parent snapshot')
    load_manifest(cfg.pilot_manifest)
    if not cfg.pilot_prepare_only:
        gate=json.loads(Path(cfg.pilot_gate_report).read_text())
        expected={'parent_sha256':checkpoint_identity(cfg.vla_path)['sha256'],
                  'manifest_sha256':file_hash(cfg.pilot_manifest),
                  'training_source_sha256':file_hash(cfg.pilot_training_source)}
        if gate.get('passed') is not True or any(gate.get(k)!=v for k,v in expected.items()):
            raise ValueError('Missing/passed-for-different-inputs zero-update gate report')
        if gate.get('initialization')!=initialization_settings(cfg):
            raise ValueError('Initialization settings changed since zero-update check')
        if gate.get('training_helpers_sha256')!=training_helpers_hash():
            raise ValueError('Training helpers changed since zero-update check')
    random.seed(cfg.pilot_seed);np.random.seed(cfg.pilot_seed);torch.manual_seed(cfg.pilot_seed)
    torch.cuda.manual_seed_all(cfg.pilot_seed)

def initialization_settings(cfg):
    return {k:getattr(cfg,k) for k in ['pilot_seed','pilot_component_step','lora_rank','lora_dropout',
        'use_l1_regression','use_diffusion','use_film','use_proprio','num_images_in_input']}

def assert_zero_adapter(vla):
    matrices=[v for n,v in vla.named_parameters() if 'lora_B' in n]
    if not matrices or any(torch.count_nonzero(v).item()!=0 for v in matrices):
        raise ValueError('New adapter must be an exact zero update at initialization')

def training_helpers_hash():
    from pilot_core import digest
    return digest({f:file_hash(ROOT/f) for f in ['pilot_data.py','pilot_core.py','runtime.py','pilot.json']})

class PilotDataset(IterableDataset):
    def __init__(self,cfg,batch_transform):
        self.cfg=cfg;self.batch_transform=batch_transform
        path=Path(cfg.pilot_manifest).resolve();self.manifest=load_manifest(path)
        self.parent_stats=json.loads((Path(cfg.vla_path)/'dataset_statistics.json').read_text())
        self.dataset_statistics=self.parent_stats
        self.key='libero_goal_no_noops';stats=self.parent_stats[self.key]
        pilot=json.loads((ROOT/'pilot.json').read_text());self.target=pilot['target_task'];self.old=pilot['old_tasks']
        self.entries={k:[] for k in [self.target]+self.old};self.buffers={}
        for e in self.manifest['episodes']:
            if e['split']!='train':continue
            if e['task'] not in self.entries:raise ValueError('Unexpected training task')
            with np.load(path.parent/e['path'],allow_pickle=False) as f:d={k:f[k] for k in f.files}
            validate_episode(d)
            raw=d['action'].copy();raw[:,-1]=1-np.clip(raw[:,-1],0,1)
            d['action']=normalize_q99(raw,stats['action']);d['state']=normalize_q99(d['state'],stats['proprio'])
            self.entries[e['task']].append(e);self.buffers[e['id']]=d
        if any(not v for v in self.entries.values()):raise ValueError('Missing target/replay task training episodes')
        if not 0<=cfg.pilot_replay_fraction<1:raise ValueError('Invalid replay fraction')
        self.counts=Counter();self.episode_counts=Counter();self.dataset_length=sum(e['steps']-7 for es in self.entries.values() for e in es)
    def __len__(self):return self.dataset_length
    def __iter__(self):
        from experiments.robot.openvla_utils import prepare_images_for_vla
        rng=np.random.default_rng(self.cfg.pilot_seed)
        while True:
            replay=bool(rng.random()<self.cfg.pilot_replay_fraction)
            task=self.old[int(rng.integers(len(self.old)))] if replay else self.target
            episodes=self.entries[task];e=episodes[int(rng.integers(len(episodes)))];d=self.buffers[e['id']]
            t=int(rng.integers(len(d['action'])-7))
            images=prepare_images_for_vla([d['image'][t],d['wrist_image'][t]],SimpleNamespace(center_crop=True))
            sample={'dataset_name':self.key.encode(),'action':d['action'][t:t+8],
                'task':{'language_instruction':e['language'].encode()},'observation':{
                'image_primary':np.asarray(images[0])[None], 'image_wrist':np.asarray(images[1])[None],
                'proprio':d['state'][t][None]}}
            transformed=self.batch_transform(sample)
            self.counts[task]+=1;self.episode_counts[e['id']]+=1
            yield transformed
    def receipt(self):
        return {'task_sample_counts':dict(self.counts),'episode_sample_counts':dict(self.episode_counts),
                'sampling':'source Bernoulli; replay tasks equal; episodes equal; full chunk starts uniform',
                'parent_statistics_sha256':file_hash(Path(self.cfg.vla_path)/'dataset_statistics.json'),
                'manifest_sha256':file_hash(self.cfg.pilot_manifest)}

def save_receipt(cfg,run_dir,step,dataset):
    expected=step*cfg.batch_size*cfg.grad_accumulation_steps
    if sum(dataset.counts.values())!=expected:
        raise ValueError('Sample exposure does not match completed optimizer steps')
    result={'optimizer_updates':step,'initialization':initialization_settings(cfg),
       'parent_sha256':checkpoint_identity(cfg.vla_path)['sha256'],
       'training_source_sha256':file_hash(cfg.pilot_training_source),
       'training_helpers_sha256':training_helpers_hash(),
       'batch_size':cfg.batch_size,'gradient_accumulation':cfg.grad_accumulation_steps,
       'learning_rate':cfg.learning_rate,'requested_replay_fraction':cfg.pilot_replay_fraction,
       'preprocessing':'pinned evaluation resize and 90-percent-area center crop; no augmentation',
       'torch_version':torch.__version__,**dataset.receipt()}
    target=Path(str(run_dir)+f'--{step}_chkpt')/'pilot_receipt.json'
    target.write_text(json.dumps(result,indent=2),encoding='utf-8')

def pilot_collator(base_cls):
    class Collator(base_cls):
        def __call__(self,instances):
            result=super().__call__(instances)
            # Upstream squeeze removes batch dimension when per-GPU batch size is 1.
            if result['proprio'] is not None:result['proprio']=result['proprio'].reshape(len(instances),8)
            return result
    return Collator
