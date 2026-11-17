"""Check exact process matching, missing contexts, and physical-device rejection."""
from pathlib import Path
import sys

root=Path(__file__).resolve().parents[3];sys.path.insert(0,str(root/'src'))
from trajectory_game.gpu_evidence import parse_attribution

uuid='GPU-synthetic-fixture'  # Synthetic test identifier.
script='/run/B003/source/method_loop.py'
top='PID COMMAND\n101 python '+script+' --config /run/config.json\n102 python /another/job.py\n'
xml=f'<nvidia_smi_log><gpu><uuid>{uuid}</uuid><processes><process_info><pid>101</pid><type>C</type></process_info></processes></gpu><gpu><uuid>GPU-other</uuid><processes><process_info><pid>102</pid><type>C</type></process_info></processes></gpu></nvidia_smi_log>'
assert parse_attribution(top,xml,script,uuid)==[{'pid':101,'gpu_uuid':uuid,'process_type':'C'}]
assert not parse_attribution(top,xml,'/absent/client.py',uuid)
assert not parse_attribution(top,'<nvidia_smi_log/>',script,uuid)
try:parse_attribution(top,xml.replace(uuid,'GPU-wrong'),script,uuid)
except RuntimeError:pass
else:raise AssertionError('A mismatched physical GPU was accepted')
print('passed: exact client matching, empty CUDA contexts and wrong-device rejection')
