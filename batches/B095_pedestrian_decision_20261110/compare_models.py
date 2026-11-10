"""Compare frozen models on exactly matched image, memory and option inputs."""
import argparse
from collections import Counter,defaultdict
from hashlib import sha256
import json
from pathlib import Path


def digest(path):return sha256(Path(path).read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--first',type=Path,required=True)
    parser.add_argument('--second',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();first=json.loads(args.first.read_bytes());second=json.loads(args.second.read_bytes())
    assert first['manifest_sha256']==second['manifest_sha256'] and first['prior_sha256']==second['prior_sha256']
    assert not first['training_performed'] and not second['training_performed']
    key=lambda row:(row['clip_id'],row['content'],row['memory_kind'],row['order_index'])
    a={key(row):row for row in first['predictions']};b={key(row):row for row in second['predictions']}
    assert len(a)==len(first['predictions']) and len(b)==len(second['predictions']) and a.keys()==b.keys()
    groups=defaultdict(list)
    for k in sorted(a):
        left,right=a[k],b[k]
        assert all(left[name]==right[name] for name in ('image_hashes','prompt_sha256','memory','order'))
        groups[(left['content'],left['memory_kind'])].append((left,right))
    comparisons={}
    for (content,memory),pairs in groups.items():
        comparisons[f'{content}/{memory}']={'pairs':len(pairs),'different_actions':sum(x['action']!=y['action'] for x,y in pairs),
            'first_actions':dict(Counter(x['action'] for x,y in pairs)),'second_actions':dict(Counter(y['action'] for x,y in pairs))}
    result={'status':'passed','first_revision':first['revision'],'second_revision':second['revision'],
            'first_sha256':digest(args.first),'second_sha256':digest(args.second),'pairs':len(a),
            'comparisons':comparisons,'training_performed':False}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'result.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n',encoding='utf-8')
    print(json.dumps({'status':'passed','pairs':len(a)}))


if __name__=='__main__':main()
