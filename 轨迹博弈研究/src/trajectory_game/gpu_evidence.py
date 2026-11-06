"""Match an exact client script to host NVML records for physical-device evidence."""
from datetime import datetime,timezone
import subprocess
import xml.etree.ElementTree as ET


def parse_attribution(top,xml,client_script,required_uuid):
    pids={int(line.split()[0]) for line in top.splitlines()[1:] if client_script in line}
    records=[]
    for gpu in ET.fromstring(xml).findall('gpu'):
        for process in gpu.findall('./processes/process_info'):
            pid=int(process.findtext('pid','-1'))
            if pid in pids:
                records.append({'pid':pid,'gpu_uuid':gpu.findtext('uuid'),'process_type':process.findtext('type')})
    if records and any(r['gpu_uuid']!=required_uuid for r in records):
        raise RuntimeError('Inference process uses a physical GPU outside the required GPU4')
    return records


def capture_attribution(container,client_script,required_uuid):
    top=subprocess.check_output(['docker','top',container,'-eo','pid,args'],text=True,timeout=20)
    xml=subprocess.check_output(['nvidia-smi','-q','-x'],text=True,timeout=20)
    records=parse_attribution(top,xml,client_script,required_uuid)
    if not records:return None
    return {'captured_at':datetime.now(timezone.utc).isoformat(),'records':records,'client_script':client_script}
