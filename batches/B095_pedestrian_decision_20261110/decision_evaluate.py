"""Evaluate matched visual decision comparisons without using simulation truth."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--result',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    source = json.loads(args.result.read_bytes())
    assert source['status']=='passed' and not source['training_performed']
    rows = source['predictions']
    grouped = defaultdict(list)
    lookup = {}
    for row in rows:
        key = (row['clip_id'],row['profile'],row['mode'])
        grouped[key].append(row)
        lookup[key+(row['order_index'],)] = row
        if row['profile']=='distracted':
            assert max(row['frame_indices'])==5
            assert row['tracks'] is None or all(t['last_observed_offset_s']<=1.0 for t in row['tracks'])
    summaries=[]
    for (clip,profile,mode),items in sorted(grouped.items()):
        assert len(items)==10 and len({tuple(i['order']) for i in items})==10
        counts=Counter(i['action'] for i in items)
        canonical=next(i['action'] for i in items if i['order_index']==0)
        summaries.append({'clip_id':clip,'profile':profile,'mode':mode,'counts':dict(counts),
                          'distinct_actions':len(counts),'canonical_action':canonical,
                          'canonical_fraction':counts[canonical]/len(items)})
    stability={}
    for profile in source['profiles']:
        for mode in source['modes']:
            s=[x for x in summaries if x['profile']==profile and x['mode']==mode]
            stability[f'{profile}/{mode}']={'states':len(s),
                 'same_action_all_orders':sum(x['distinct_actions']==1 for x in s),
                 'mean_canonical_fraction':sum(x['canonical_fraction'] for x in s)/len(s),
                 'canonical_actions':dict(Counter(x['canonical_action'] for x in s))}
    cue=[]
    for row in rows:
        if row['mode']!='raw_rgb':continue
        other=lookup[(row['clip_id'],row['profile'],'rgb_tracks',row['order_index'])]
        assert row['memory']==other['memory'] and row['frame_hashes']==other['frame_hashes'] and row['order']==other['order']
        cue.append({'clip_id':row['clip_id'],'profile':row['profile'],'order_index':row['order_index'],
                    'raw_rgb':row['action'],'rgb_tracks':other['action'],'changed':row['action']!=other['action']})
    attention=[]
    for row in rows:
        if row['profile']!='normal':continue
        other=lookup[(row['clip_id'],'distracted',row['mode'],row['order_index'])]
        attention.append({'clip_id':row['clip_id'],'mode':row['mode'],'order_index':row['order_index'],
                          'same_prior_memory':row['memory']==other['memory'],
                          'normal':row['action'],'distracted':other['action'],'changed':row['action']!=other['action']})
    same_memory=[x for x in attention if x['same_prior_memory']]
    baseline=[r for r in rows if r['mode']=='rgb_tracks' and r['order_index']==0]
    args.out.mkdir(parents=True,exist_ok=False)
    output={'status':'passed','source_sha256':sha256(args.result.read_bytes()).hexdigest(),
            'clips':source['clips'],'predictions':len(rows),'stability':stability,
            'visual_cue_comparison':{'pairs':len(cue),'changed':sum(x['changed'] for x in cue),
                                     'examples':[x for x in cue if x['changed']][:20]},
            'attention_comparison':{'pairs':len(attention),'changed':sum(x['changed'] for x in attention),
                                    'same_prior_memory_pairs':len(same_memory),
                                    'same_prior_memory_changed':sum(x['changed'] for x in same_memory),
                                    'note':'Profiles maintain separate memories; matching prior memories allow a cleaner comparison.'},
            'reference_actions':dict(Counter(x['reference']['action'] for x in baseline)),
            'case_summaries':summaries,'training_performed':False}
    (args.out/'result.json').write_text(json.dumps(output,indent=2,allow_nan=False)+'\n',encoding='utf-8')
    print(json.dumps({'status':'passed','clips':output['clips'],'predictions':output['predictions'],
                      'cue_changes':output['visual_cue_comparison']['changed']}))


if __name__=='__main__':
    main()
