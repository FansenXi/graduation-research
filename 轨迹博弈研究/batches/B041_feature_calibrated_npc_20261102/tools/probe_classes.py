from remote import host,BATCH,save
import json
script=r'''
from pathlib import Path
from collections import Counter
import json,subprocess
root=Path('/desay2PB/ct/file_warehouse/lake/L270VY/20250902/173736')
label=root/'post_proc/3D_box/training_pre/R8/labels_occluded_all.json'
d=json.loads(label.read_bytes());count=Counter()
for frame in d.values():count.update(frame.get('labels',[]))
out={'label_counts':dict(count),'frame_keys':list(next(iter(d.values()))),'frames':len(d),
     'image':subprocess.check_output(['docker','inspect','xfs-grad-trajectory169-gpu4-v2','--format','{{.Config.Image}}'],text=True).strip()}
p=Path('/desay2PB/ct/archive/wayformer_label_dataset/pedestrian_v1_20261029/provenance.json')
out['provenance']=json.loads(p.read_bytes()) if p.is_file() else None
print(json.dumps(out))
'''
d=json.loads(host(script));save(BATCH/'records/raw_class_probe.json',d);print(json.dumps(d))
