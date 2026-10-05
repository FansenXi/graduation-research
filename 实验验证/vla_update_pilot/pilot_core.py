"""CPU-testable data contracts and rollout loop. No robot/model imports."""
from collections import deque
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from time import perf_counter
import json
import numpy as np


def file_hash(path):
    h = sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(8 * 1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def array_hash(value):
    a = np.ascontiguousarray(value)
    return sha256(str((a.shape, a.dtype.str)).encode() + a.tobytes()).hexdigest()


def normalize_q99(values, stats):
    """Match the pinned training normalization, including constant dimensions."""
    x = np.asarray(values, dtype=np.float32)
    lo, hi = np.asarray(stats['q01']), np.asarray(stats['q99'])
    mask = np.asarray(stats.get('mask', np.ones_like(lo, dtype=bool)))
    z = np.where(mask, np.clip(2 * (x-lo)/(hi-lo+1e-8)-1, -1, 1), x)
    z = np.where(np.asarray(stats['min']) == np.asarray(stats['max']), 0, z)
    if not np.isfinite(z).all():
        raise ValueError('Nonfinite normalized data')
    return z.astype(np.float32)


def task_name(language):
    if isinstance(language, bytes):
        language = language.decode('utf-8')
    return '_'.join(language.strip().lower().split())


def validate_episode(data):
    required = ['image', 'wrist_image', 'state', 'action']
    n = len(data['action'])
    if n < 8 or any(len(data[k]) != n for k in required):
        raise ValueError('Episode too short or unaligned')
    if data['action'].shape != (n, 7) or data['state'].shape != (n, 8):
        raise ValueError('Expected LIBERO action/state dimensions')
    for k in ['action', 'state']:
        if not np.isfinite(data[k]).all():
            raise ValueError(f'Nonfinite {k}')
    for k in ['image', 'wrist_image']:
        if data[k].ndim != 4 or data[k].shape[-1] != 3 or data[k].dtype != np.uint8:
            raise ValueError(f'Invalid RGB array: {k}')


def load_manifest(path, verify_files=True):
    path = Path(path).resolve()
    m = json.loads(path.read_text(encoding='utf-8'))
    seen_ids, seen_hashes = set(), set()
    for e in m['episodes']:
        if e['id'] in seen_ids or e['sha256'] in seen_hashes:
            raise ValueError('Duplicate episode identity/content; possible split leakage')
        seen_ids.add(e['id']); seen_hashes.add(e['sha256'])
        if e['split'] not in ['train', 'validation']:
            raise ValueError('Unknown episode split')
        p = (path.parent/e['path']).resolve()
        if not p.is_relative_to(path.parent):
            raise ValueError('Episode path escapes export directory')
        if verify_files and file_hash(p) != e['sha256']:
            raise ValueError(f'Episode hash mismatch: {p}')
    return m


def rollout(env, initial_state, prepare, infer, process_action, dummy_action,
            max_steps=300, wait_steps=10, chunk_size=8, sync=lambda: None,
            capture=False):
    """Return technical errors separately; always give inference a private input copy."""
    row = {'status':'error', 'success':None, 'steps':0, 'queries':0,
           'reset_seconds':0., 'inference_seconds':0., 'environment_seconds':0.,
           'error':None}
    trace = {'full_image':[], 'wrist_image':[], 'state':[], 'action_chunks':[],
             'query_step':[], 'executed_actions':[]}
    start = perf_counter()
    try:
        t = perf_counter(); env.reset(); obs = env.set_init_state(initial_state)
        row['reset_seconds'] = perf_counter()-t
        for _ in range(wait_steps):
            t = perf_counter(); obs, _, _, _ = env.step(dummy_action)
            row['environment_seconds'] += perf_counter()-t
        queue = deque()
        for step in range(max_steps):
            if not queue:
                observation = prepare(obs)
                snapshot = deepcopy(observation)
                sync(); t = perf_counter()
                actions = np.asarray(infer(deepcopy(observation)), dtype=np.float32)
                sync(); row['inference_seconds'] += perf_counter()-t
                if actions.shape != (chunk_size, 7) or not np.isfinite(actions).all():
                    raise ValueError(f'Invalid action chunk: {actions.shape}')
                queue.extend(actions.copy())
                row['queries'] += 1
                if capture:
                    for key in ['full_image','wrist_image','state']:
                        trace[key].append(snapshot[key])
                    trace['action_chunks'].append(actions.copy()); trace['query_step'].append(step)
            action = np.asarray(process_action(queue.popleft().copy()))
            if action.shape != (7,) or not np.isfinite(action).all():
                raise ValueError('Invalid executed command')
            if capture: trace['executed_actions'].append(action.copy())
            t = perf_counter(); obs, _, done, _ = env.step(action.tolist())
            row['environment_seconds'] += perf_counter()-t; row['steps'] = step+1
            if done:
                row.update(status='success', success=True); break
        else:
            row.update(status='failure', success=False)
    except Exception as exc:
        row.update(status='error', success=None, error=f'{type(exc).__name__}: {exc}')
    row['rollout_seconds'] = perf_counter()-start
    return row, {k:np.asarray(v) for k,v in trace.items()}


def summarize_pairs(parent, child):
    """Fixed-pool descriptive comparison; no release decision or iid confidence claim."""
    def index(rows):
        out = {}
        for r in rows:
            key=(r['task'],r['initial_state_id'],r['seed'])
            if key in out: raise ValueError(f'Duplicate scenario: {key}')
            if r['status'] not in ['success','failure','error']:
                raise ValueError('Unknown rollout status')
            expected = {'success':True,'failure':False,'error':None}[r['status']]
            if r['success'] is not expected: raise ValueError('Status/result mismatch')
            out[key]=r
        return out
    p,c=index(parent),index(child)
    if set(p)!=set(c): raise ValueError('Parent/child scenario sets differ')
    grouped={}
    for key,a in p.items():
        b=c[key]
        for field in ['initial_state_sha256','execution_config_sha256']:
            if a[field]!=b[field]: raise ValueError(f'Pair mismatch in {field}: {key}')
        g=grouped.setdefault(a['task'], {'requested_pairs':0,'technical_error_pairs':0,
                  'n11':0,'n10':0,'n01':0,'n00':0})
        g['requested_pairs']+=1
        if a['status']=='error' or b['status']=='error':
            g['technical_error_pairs']+=1; continue
        g[f"n{int(a['success'])}{int(b['success'])}"]+=1
    for g in grouped.values():
        n=sum(g[k] for k in ['n11','n10','n01','n00']);g['valid_pairs']=n
        for name,num in [('parent_success',(g['n11']+g['n10'])),('child_success',(g['n11']+g['n01'])),
                         ('q_loss',g['n10']),('q_repair',g['n01']),('delta_success',g['n01']-g['n10'])]:
            g[name]=num/n if n else None
        g['complete']=g['technical_error_pairs']==0
    return grouped
