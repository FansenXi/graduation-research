"""Export selected raw RLDS episodes with immutable trajectory-level train/validation splits."""
import argparse,json,hashlib
from pathlib import Path
import numpy as np
from pilot_core import task_name,validate_episode,file_hash,array_hash,digest
from runtime import ROOT

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--dataset-dir',required=True,help='TFDS version directory containing dataset_info.json')
    p.add_argument('--output',required=True);a=p.parse_args()
    import tensorflow as tf
    tf.config.set_visible_devices([],'GPU')
    import tensorflow_datasets as tfds
    output=Path(a.output).resolve();output.mkdir(parents=True,exist_ok=False)
    if file_hash(Path(a.dataset_dir)/'dataset_info.json')!=file_hash(ROOT/'upstream/data/dataset_info.json'):
        raise ValueError('Dataset metadata differs from pinned source')
    pilot=json.loads((ROOT/'pilot.json').read_text());selected={pilot['target_task'],*pilot['old_tasks']}
    builder=tfds.builder_from_directory(a.dataset_dir)
    entries=[]
    for episode in builder.as_dataset(split='train',shuffle_files=False):
        steps=list(tfds.as_numpy(episode['steps']))
        if not steps:raise ValueError('Empty episode')
        languages={s['language_instruction'] for s in steps}
        if len(languages)!=1:raise ValueError('Instruction changes within episode')
        language=next(iter(languages));name=task_name(language)
        if name not in selected:continue
        data={k:np.stack([s['observation'][k] for s in steps]) for k in ['image','wrist_image','state']}
        data['action']=np.stack([s['action'] for s in steps]);validate_episode(data)
        eid=digest([name,*[array_hash(data[k]) for k in ['image','wrist_image','state','action']]])
        dest=output/(eid+'.npz')
        if dest.exists():raise ValueError('Duplicate trajectory contents detected')
        np.savez_compressed(dest,**data)
        source_path=episode['episode_metadata']['file_path'].numpy().decode()
        entries.append({'id':eid,'task':name,'language':language.decode(),'path':dest.name,
              'sha256':file_hash(dest),'steps':len(steps),'source_file_path':source_path})
    for name in sorted(selected):
        group=sorted([e for e in entries if e['task']==name],key=lambda e:e['id'])
        if len(group)<2:raise ValueError(f'Insufficient complete episodes for {name}')
        nval=max(1,len(group)//5)
        for i,e in enumerate(group):e['split']='validation' if i<nval else 'train'
    manifest={'format':'raw_libero_npz_v1','expected_source':json.loads((ROOT/'source_lock.json').read_text())['dataset'],
         'source_revision_verified':False,
         'actual_shard_sha256':{p.name:file_hash(p) for p in sorted(Path(a.dataset_dir).glob('*tfrecord*')) if p.is_file()},
         'dataset_info_sha256':file_hash(Path(a.dataset_dir)/'dataset_info.json'),
         'split_rule':'per-task sorted content digest; first max(1,floor(n/5)) validation',
         'action_encoding':'raw_rlds_gripper_before_libero_transform','images':'decoded_RLDS_no_extra_rotation',
         'episodes':entries}
    (output/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
    print(output/'manifest.json')

if __name__=='__main__':main()
