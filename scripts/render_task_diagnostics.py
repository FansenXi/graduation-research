"""Render first saved success/failure policy-query frames, not terminal-state video."""
import argparse
import json
from pathlib import Path
import numpy as np
from PIL import Image,ImageDraw


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('folder');a=p.parse_args();folder=Path(a.folder)
    task='open_the_top_drawer_and_put_the_bowl_inside'
    rows=[json.loads(line) for path in (folder/'jobs').glob('screen-*/episodes.jsonl') for line in path.read_text().splitlines()]
    selected=[]
    for status in ('success','failure'):
        examples=[r for r in rows if r['task']==task and r['status']==status and 'diagnostic_inputs' in r]
        if not examples:raise ValueError('Missing saved success/failure query example')
        selected.append(min(examples,key=lambda r:r['initial_state_id']))
    canvas=Image.new('RGB',(960,600),'white');draw=ImageDraw.Draw(canvas)
    for row,record in enumerate(selected):
        with np.load(record['diagnostic_inputs'],allow_pickle=False) as data:
            images=data['full_image'];steps=data['query_step'];choices=[0,len(images)//2,len(images)-1]
            for col,i in enumerate(choices):
                image=Image.fromarray(images[i]);image.thumbnail((300,250))
                x=col*320;y=row*300;canvas.paste(image,(x+(300-image.width)//2,y+35))
                draw.text((x+5,y+5),f"Parent {record['status']}, initial {record['initial_state_id']}, query step {int(steps[i])}",fill='black')
    directory=folder/'diagnostics';directory.mkdir(exist_ok=True)
    destination=directory/'drawer-query-frames.png';canvas.save(destination)
    (directory/'receipt.json').write_text(json.dumps({'file':str(destination),'selection':'First saved success/failure in ascending initial-state index',
        'scope':'First/middle/last policy-query images; final panel is not necessarily a terminal observation',
        'source':[{'initial_state_id':r['initial_state_id'],'status':r['status'],'inputs':r['diagnostic_inputs'],'sha256':r['diagnostic_inputs_sha256']} for r in selected]},indent=2))
    print(destination)


if __name__=='__main__':main()
