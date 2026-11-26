"""Ordered JSONL traces and per-episode manifests."""
from dataclasses import fields,is_dataclass
from collections.abc import Mapping
from pathlib import Path
import hashlib,json
__all__=['Recorder']

def _payload(value):
    if is_dataclass(value):return {f.name:_payload(getattr(value,f.name)) for f in fields(value)}
    if isinstance(value,Mapping):return {str(k):_payload(v) for k,v in value.items()}
    if isinstance(value,(tuple,list)):return [_payload(v) for v in value]
    return value

def _write(path,value):
    path.write_text(json.dumps(_payload(value),ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf-8')

class Recorder:
    def __init__(self,output_path):self.output=Path(output_path);self.stream=None;self.last_frame=-1;self.count=0
    def begin(self,run_spec,source_manifest):
        self.output.mkdir(parents=True,exist_ok=False)
        _write(self.output/'resolved_run_spec.json',run_spec);_write(self.output/'source_manifest.json',source_manifest)
        self.stream=(self.output/'steps.jsonl').open('w',encoding='utf-8',newline='\n');self.count=0;self.last_frame=-1
    def write_frame(self,frame):
        if self.stream is None:raise RuntimeError('recorder not started')
        number=frame.world_frame.frame
        if number!=self.last_frame+1:raise ValueError('trace frame gap or duplicate')
        self.stream.write(json.dumps(_payload(frame),ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n')
        self.count+=1;self.last_frame=number
    def finish(self,summary):
        if self.stream is not None:self.stream.flush();self.stream.close();self.stream=None
        data=_payload(summary);step_path=self.output/'steps.jsonl'
        if step_path.is_file():
            digest = hashlib.sha256()
            with step_path.open('rb') as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
            data['artifact_manifest'].update(steps_sha256=digest.hexdigest(),steps_rows=self.count)
        _write(self.output/'episode_summary.json',data)
