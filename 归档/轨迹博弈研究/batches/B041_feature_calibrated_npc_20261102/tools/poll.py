from remote import host,BATCH,BASE
import sys
v=sys.argv[1] if len(sys.argv)>1 else 'v3'
assert v in ['v2','v3']
print(host('from pathlib import Path\nimport json\nb=Path('+repr(BASE)+')\nfor s in '+repr(['results/source_aggregate_'+v+'/status.json','logs/source_aggregate_'+v+'.log'])+':\n p=b/s\n print(s,p.read_text()[-2500:] if p.is_file() else "PENDING")\n'))
