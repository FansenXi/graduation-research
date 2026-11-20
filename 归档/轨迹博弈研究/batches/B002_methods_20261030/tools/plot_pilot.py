"""Render pilot trajectories and observed collision frames with CPU Matplotlib."""
from pathlib import Path
import argparse
import hashlib
import json
import math
import os

os.environ['CUDA_VISIBLE_DEVICES']=''
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import cv2


def read(path):return json.loads(path.read_text())


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=True)
    episodes=read(args.run/'pilot_summary.json')['episodes']
    names={'simlingo':'SimLingo','cv':'Constant velocity','response':'Conditional response'}
    colors={'ego':'#1764ad','other':'#d27620','target':'#48a69b'}
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':10,'axes.spines.top':False,'axes.spines.right':False,
        'svg.fonttype':'none','axes.titlesize':12})
    fig,axes=plt.subplots(3,len(episodes),figsize=(13.2,8.4),sharex='col',squeeze=False)
    maximum_speed=0.
    for column,episode in enumerate(episodes):
        folder=args.run/episode['episode_id'];rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text().splitlines()]
        time=[r['time_s'] for r in rows]
        ax=axes[0,column]
        ax.plot(time,[r['ego_progress_m'] for r in rows],color=colors['ego'],label='Ego')
        ax.plot(time,[r['other_progress_m'] for r in rows],color=colors['other'],label='Other vehicle')
        ax.axhline(40,color='#777777',lw=.9,ls=':',label='Ego goal')
        ax.set_title(names[episode['method']]+' / '+episode['status'])
        ax.set_ylabel('Progress (m)' if column==0 else '');ax.set_ylim(-1,49)
        axes[1,column].plot(time,[r['ego_speed_mps'] for r in rows],color=colors['ego'],label='Ego speed')
        axes[1,column].plot(time,[r['other_speed_mps'] for r in rows],color=colors['other'],label='Other speed')
        goal_time=episode['ego_goal_time_s']
        targets=[r['ego_target_speed_mps'] if goal_time is None or r['time_s']<goal_time else 0. for r in rows]
        axes[1,column].plot(time,targets,color=colors['target'],lw=.9,alpha=.75,label='Speed proposal / target')
        maximum_speed=max(maximum_speed,max(max(r['ego_speed_mps'],r['other_speed_mps'],target or 0.) for r,target in zip(rows,targets)))
        axes[1,column].set_ylabel('Speed (m/s)' if column==0 else '')
        axes[2,column].plot(time,[r['other_lateral_m'] for r in rows],color=colors['other'],label='Other lateral position')
        axes[2,column].axhspan(-1.75,1.75,color='#ebf0f4',label='Shared lane')
        axes[2,column].set_ylim(-3.8,1.9);axes[2,column].set_xlabel('Simulation time (s)')
        axes[2,column].set_ylabel('Lateral position (m)' if column==0 else '')
        for row in range(3):
            a=axes[row,column];a.grid(alpha=.17);a.set_xlim(0,time[-1]+.15)
            if episode['other_start_time_s'] is not None:a.axvline(episode['other_start_time_s'],color='#777777',ls='--',lw=.8)
        if episode['collision']:
            for a in axes[:,column]:a.axvline(time[-1],color='#ba3535',lw=1.2)
    for ax in axes[1,:]:ax.set_ylim(-.2,math.ceil(maximum_speed)+.2)
    for row in range(3):axes[row,0].legend(frameon=False,fontsize=8,loc='upper left')
    fig.suptitle('Vehicle merge pilot, seed 43: actual motion and selected speed',x=.5,y=.995)
    fig.tight_layout(rect=[0,0,1,.97]);outputs=[]
    for ext in ['svg','png']:
        path=args.out/('pilot_trajectories.'+ext);fig.savefig(path,dpi=170);outputs.append(path)
    plt.close(fig)
    collision=next(e for e in episodes if e['method']=='simlingo')
    folder=args.run/collision['episode_id'];rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text().splitlines()]
    targets=[('Other starts merging',collision['other_start_time_s']),('Ego starts moving',next(r['time_s'] for r in rows if r['ego_speed_mps']>.2)),('Collision record',rows[-1]['time_s'])]
    fig,axes=plt.subplots(1,3,figsize=(13.2,3.2))
    cap=cv2.VideoCapture(str(folder/'front.mp4'))
    for ax,(label,time_s) in zip(axes,targets):
        step=round(time_s/.05);video_index=min(math.ceil(step/4),(len(rows)-1)//4)
        cap.set(cv2.CAP_PROP_POS_FRAMES,video_index);ok,frame=cap.read();assert ok
        ax.imshow(cv2.cvtColor(frame,cv2.COLOR_BGR2RGB));ax.set_title(f'{label} at {time_s:.2f} s\nRGB at {video_index*.2:.2f} s',fontsize=11);ax.axis('off')
    cap.release();fig.tight_layout()
    for ext in ['svg','png']:
        path=args.out/('pilot_collision_frames.'+ext);fig.savefig(path,dpi=170);outputs.append(path)
    plt.close(fig)
    receipt={'run_id':args.run.name,'backend':'Matplotlib Agg CPU','matplotlib':matplotlib.__version__,
        'source_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'files':[{'path':p.name,'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in outputs]}
    (args.out/'plot_receipt.json').write_text(json.dumps(receipt,indent=2))
    print(json.dumps(receipt))


if __name__=='__main__':main()
