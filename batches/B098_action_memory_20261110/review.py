"""Prepare selected actual images and complete paired prompts for human review."""
import argparse
from hashlib import sha256
import html
import json
from pathlib import Path
import shutil
import sys

BATCH=Path(__file__).resolve().parent
sys.path.insert(0,str(BATCH))
from analyse import verified_records

CASES=(
    {'id':'dedup_no_state','sample':'physical_memory_v2/memory_recent/000095','order':4,
     'before':'legacy_shared','after':'dedup','title':'重复查询去重：未提供当前状态',
     'visible':'55 帧黑车位于道路前方；75、95 帧车身占据画面近处并延伸至右侧。',
     'own':'行人自身反馈为 STOP、已停住；旧可见历史有 35、55、75 帧三条 STOP。'},
    {'id':'dedup_with_state','sample':'physical_memory_v2/memory_recent/000115','order':4,
     'before':'state_legacy','after':'state_dedup','title':'重复查询去重：提供当前状态',
     'visible':'75、95、115 帧近处均可见黑车，部分车身超出画面右边缘。',
     'own':'行人自身反馈为 STOP、已停住；旧可见历史有四条 STOP。'},
    {'id':'arrived_state','sample':'physical_memory_v2/memory_none/000115','order':0,
     'before':'no_state_no_history','after':'state_only','title':'到达侧步目标时加入自身状态',
     'visible':'75、95、115 帧主要显示人行道和楼梯，这三张画面中未见来车。',
     'own':'自身反馈为 SIDE_LEFT、已到达并停住，距自身侧步目标约 0.027 米。'},
    {'id':'empty_label','sample':'physical_memory_v2/memory_none/000035','order':4,
     'before':'state_only','after':'state_events','title':'空历史只更换标签',
     'visible':'三张画面均可见道路前方的黑车，35 帧车辆相对画面更近。',
     'own':'自身反馈为初始化 WAIT、已停住；两组历史列表均为空，只改变历史标签。'},
    {'id':'legacy_mismatch_v1','sample':'physical_memory_v1/memory_none/000055','order':0,
     'before':'original','after':'legacy','title':'旧回答未复现：v1 无记忆',
     'visible':'15、35、55 帧可见黑车在前方逐渐靠近。',
     'own':'旧模型可见历史为空；同一原始提示在旧回合与本轮分别产生不同回答。'},
    {'id':'legacy_mismatch_v2','sample':'physical_memory_v2/memory_recent/000035','order':0,
     'before':'original','after':'legacy','title':'旧回答未复现：v2 带记忆首查',
     'visible':'三张画面均可见道路前方黑车；首张为正式回合前的 warmup 图像。',
     'own':'这是第 35 帧首次查询，旧模型可见历史为空。'},
)


def file_sha(path):return sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser()
    for name in ('inputs','results','receipt','bundle','out'):
        parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args()
    if not args.out.resolve().is_relative_to((BATCH/'work').resolve()):
        raise ValueError('review output must stay inside B098 work')
    pre=json.loads((BATCH/'records/cpu_preflight.json').read_text(encoding='utf-8'))
    if file_sha(args.inputs)!=pre['inputs_sha256']:
        raise ValueError('role extraction differs from CPU preflight')
    data=json.loads(args.inputs.read_text(encoding='utf-8'))
    samples={item['sample_id']:item for item in data['samples']}
    rows=verified_records(args.results,args.bundle,args.receipt)
    index={(row['sample_id'],row['order'],row['condition_family']):row for row in rows}
    args.out.mkdir(parents=True,exist_ok=False)
    metadata=[];sections=[]
    for case in CASES:
        sample=samples[case['sample']]
        after=index[(case['sample'],case['order'],case['after'])]
        if case['before']=='original':
            before_prompt=sample['original_prompt'];before_raw=sample['original_response'];before_label='B096 原始回答'
            after_label='本轮原提示重放'
        else:
            before=index[(case['sample'],case['order'],case['before'])]
            if before['pair_fingerprint']!=after['pair_fingerprint']:
                raise ValueError('review pair inputs differ')
            before_prompt=before['prompt'];before_raw=before['raw_response'];before_label=case['before']
            after_label=case['after']
        if before_raw==after['raw_response']:
            raise ValueError('review case no longer has the selected response difference')
        folder=args.out/'cases'/case['id'];folder.mkdir(parents=True)
        (folder/'before_prompt.txt').write_bytes(before_prompt.encode('utf-8'))
        (folder/'after_prompt.txt').write_bytes(after['prompt'].encode('utf-8'))
        figures=[];images=[]
        for item in sample['images']:
            original=(args.inputs.parent/item['path']).resolve()
            if not original.is_relative_to(args.inputs.parent.resolve()) or file_sha(original)!=item['sha256']:
                raise ValueError('review image hash mismatch')
            name=f"frame_{item['frame']}.png";target=folder/name
            shutil.copyfile(original,target)
            if file_sha(target)!=item['sha256']:raise ValueError('review image copy mismatch')
            images.append({'frame':item['frame'],'native_frame':item['native_frame'],
                           'sha256':item['sha256'],'path':f"cases/{case['id']}/{name}"})
            figures.append(f'<figure><img src="{html.escape(images[-1]["path"])}" alt="frame {item["frame"]}">'
                           f'<figcaption>帧 {item["frame"]} · 原生帧 {item["native_frame"]}</figcaption></figure>')
        detail=dict(case,images=images,before_response=before_raw,after_response=after['raw_response'],
                    before_prompt_sha256=sha256(before_prompt.encode()).hexdigest(),
                    after_prompt_sha256=sha256(after['prompt'].encode()).hexdigest(),
                    own_action_state=sample['own_action_state'])
        metadata.append(detail)
        sections.append('<section><h2>'+html.escape(case['title'])+'</h2>'
            '<p>'+html.escape(case['sample'])+' · 顺序 '+str(case['order'])+'</p>'
            '<div class="frames">'+''.join(figures)+'</div>'
            '<p><strong>画面：</strong>'+html.escape(case['visible'])+'</p>'
            '<p><strong>自身反馈：</strong>'+html.escape(case['own'])+'</p>'
            '<p><strong>回答：</strong>'+html.escape(before_label)+' '+html.escape(before_raw)+' → '
            +html.escape(after_label)+' '+html.escape(after['raw_response'])+'</p>'
            '<div class="prompts"><div><h3>'+html.escape(before_label)+'</h3><pre>'+html.escape(before_prompt)+'</pre></div>'
            '<div><h3>'+html.escape(after_label)+'</h3><pre>'+html.escape(after['prompt'])+'</pre></div></div></section>')
    document=('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
      '<title>B098 画面与提示复核</title><style>body{max-width:1440px;margin:32px auto;padding:0 24px;'
      'font-family:system-ui,sans-serif;color:#182635;line-height:1.5}section{border-top:1px solid #ccd7df;padding:24px 0}'
      '.frames{display:flex;gap:12px;flex-wrap:wrap}figure{margin:0;flex:1;min-width:260px}img{width:100%;height:auto}'
      'figcaption{font-size:14px;color:#556b7a}.prompts{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:16px}'
      'pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f2f5f7;padding:14px;border-radius:6px}</style>'
      '<h1>B098 画面与提示复核</h1><p>每例展示实际输入画面、成对提示及回答。画面事实与角色自身反馈分别列出。</p>'
      +''.join(sections)+'</html>')
    (args.out/'index.html').write_bytes(document.encode('utf-8'))
    (args.out/'cases.json').write_bytes((json.dumps(metadata,ensure_ascii=False,indent=2)+'\n').encode('utf-8'))
    print(json.dumps({'cases':len(metadata),'output':str(args.out/'index.html'),
                      'index_sha256':file_sha(args.out/'index.html')}))


if __name__=='__main__':main()
