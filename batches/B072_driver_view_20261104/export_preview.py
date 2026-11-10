"""Export the original driver frame and a synchronized two-arm driver clip."""

import argparse
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw, ImageFont


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--ffmpeg',type=Path,required=True)
    parser.add_argument('--font',type=Path,default=Path('C:/Windows/Fonts/msyh.ttc'))
    args = parser.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    wait, hold = [args.run/'cases'/name/name/'driver.mp4' for name in ('triad_early_wait','triad_early_hold')]
    ffmpeg = [str(args.ffmpeg),'-hide_banner','-loglevel','error','-y']
    subprocess.run([*ffmpeg,'-i',str(wait),'-vf','select=eq(n\\,50)','-frames:v','1',
                    str(args.out/'主驾视角.png')],check=True)
    with TemporaryDirectory() as folder:
        header_path = Path(folder)/'header.png'
        header = Image.new('RGB',(1920,82),'#14202b')
        draw = ImageDraw.Draw(header)
        heading = ImageFont.truetype(str(args.font),30)
        small = ImageFont.truetype(str(args.font),18)
        draw.text((24,10),'自车先停车',font=heading,fill='#f4f7f9')
        draw.text((984,10),'自车先保持速度',font=heading,fill='#f4f7f9')
        draw.text((24,52),'早汇入 · 主驾视角',font=small,fill='#b9cbd7')
        draw.text((984,52),'同一初态 · 时间同步',font=small,fill='#b9cbd7')
        draw.line((960,0,960,81),fill='#536676',width=1)
        header.save(header_path)
        filters = ('[0:v]trim=start_frame=35:end_frame=390,setpts=PTS-STARTPTS[left];'
                   '[1:v]trim=start_frame=35:end_frame=390,setpts=PTS-STARTPTS[right];'
                   '[left][right]hstack=shortest=1[pair];[2:v]format=yuv420p[head];'
                   '[head][pair]vstack=shortest=1[out]')
        subprocess.run([*ffmpeg,'-i',str(wait),'-i',str(hold),'-loop','1','-framerate','20','-i',str(header_path),
                        '-filter_complex',filters,'-map','[out]','-an','-c:v','libx264','-crf','20','-pix_fmt','yuv420p',
                        '-movflags','+faststart',str(args.out/'早汇入主驾同步对照.mp4')],check=True)


if __name__ == '__main__':
    main()
