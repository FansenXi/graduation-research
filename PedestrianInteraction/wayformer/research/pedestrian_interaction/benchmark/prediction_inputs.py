"""Read frozen benchmark inputs with per-file checksums and source identities."""
from collections import OrderedDict
import hashlib
import io
import json
import mmap
from pathlib import Path
import numpy as np
import torch
from torch.utils.data import Dataset

FIELDS = ['agent_history', 'agent_history_mask', 'agent_interactions', 'agent_interactions_mask',
          'road_graph', 'road_graph_mask', 'traffic_light', 'traffic_light_mask', 'agent_future', 'agent_future_mask']
ROLE_CODES = {'development': 0, 'reserved_test': 1}


def file_digest(path):
    result = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):result.update(block)
    return result.hexdigest()


class FrozenPredictionInputs(Dataset):
    def __init__(self, data_root, index, registry_path, role_offsets, cache_clips=2):
        self.root, self.index = Path(data_root), index
        registry = json.loads(Path(registry_path).read_text())
        if registry['status'] != 'COMPLETE':raise ValueError('Unreleased source anchor registry')
        self.shards = []
        for entry in registry['shards']:
            if entry['role'] not in role_offsets or not entry['samples']:continue
            self.shards.append(dict(entry, global_offset=role_offsets[entry['role']] + entry['role_manifest_offset']))
        self.shards.sort(key=lambda e: e['global_offset'])
        total = 0
        for entry in self.shards:
            if entry['global_offset'] != total:raise ValueError('Input shards overlap or leave a gap')
            total += entry['samples']
        if total != index['samples']:raise ValueError('Input manifest and sidecar registry differ')
        self.ends = np.asarray([e['global_offset'] + e['samples'] for e in self.shards], dtype=np.int64)
        self.cache_clips = cache_clips
        self._file = self._mapping = self._offsets = None
        self._cache = OrderedDict()

    def __len__(self):return self.index['samples']

    def _open(self):
        if self._mapping is None:
            self._file = open(self.index['manifest'], 'rb')
            self._mapping = mmap.mmap(self._file.fileno(), 0, access=mmap.ACCESS_READ)
            self._offsets = np.load(self.index['offsets'], mmap_mode='r', allow_pickle=False)
            if len(self._offsets) != len(self) + 1 or self._offsets[-1] != self.index['bytes']:
                raise ValueError('Invalid frozen input manifest index')

    def _sidecar(self, code):
        if code not in self._cache:
            entry = self.shards[code]
            if file_digest(entry['sidecar_path']) != entry['sidecar_sha256']:raise ValueError('Anchor sidecar changed')
            with np.load(entry['sidecar_path'], allow_pickle=False) as z:
                self._cache[code] = {k: z[k] for k in ['natural_receipt_rows', 'natural_npz_sha256', 'track_id', 'timestamp_us']}
            if self._cache[code]['natural_npz_sha256'].shape != (entry['samples'], 32):
                raise ValueError('Invalid source checksum table')
            while len(self._cache) > self.cache_clips:self._cache.popitem(last=False)
        self._cache.move_to_end(code)
        return self._cache[code]

    def __getitem__(self, index):
        self._open()
        code = int(np.searchsorted(self.ends, index, side='right'))
        entry = self.shards[code];local = index - entry['global_offset']
        metadata = self._sidecar(code);row = int(metadata['natural_receipt_rows'][local])
        start, end = int(self._offsets[index]), int(self._offsets[index + 1])
        relative = self._mapping[start:end].decode().rstrip('\n')
        if not relative.startswith('raw/' + entry['clip'] + '/') or '..' in Path(relative).parts:
            raise ValueError('Input path does not belong to its source clip')
        stamp, tid = (int(v) for v in Path(relative).stem.rsplit('_', 1))
        if stamp != metadata['timestamp_us'][row] or tid != metadata['track_id'][row]:
            raise ValueError('Input path and source target identity differ')
        raw = (self.root / relative).read_bytes()
        if hashlib.sha256(raw).digest() != metadata['natural_npz_sha256'][local].tobytes():
            raise ValueError('Source input NPZ changed: ' + relative)
        with np.load(io.BytesIO(raw), allow_pickle=False) as z:
            values = [np.array(z[name], dtype=np.float32, copy=True) for name in FIELDS]
        bad = sum((1 << i) for i, value in enumerate(values[:8]) if not np.isfinite(value).all())
        if not np.all(values[1] == 1.) or not np.all(values[9][:10] == 1.) or not np.isfinite(values[8][:10]).all():
            raise ValueError('Input violates released complete-history/one-second target coverage')
        return {'inputs': tuple(torch.from_numpy(value) for value in values), 'index': int(index),
                'clip_code': code, 'receipt_row': row, 'track_id': tid, 'timestamp_us': stamp,
                'role_code': ROLE_CODES[entry['role']], 'input_valid': bad == 0, 'input_nonfinite_bits': bad}

    def __getstate__(self):
        state = dict(self.__dict__)
        state.update(_file=None, _mapping=None, _offsets=None, _cache=OrderedDict())
        return state
