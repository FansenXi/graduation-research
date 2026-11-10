from pathlib import Path
from PIL import Image, ImageOps, ImageDraw
import sys
root=Path(sys.argv[1]); out=root/'montages';out.mkdir(exist_ok=True)
for kind,cols,group,w in [('slides',2,6,800),('选题报告',3,9,450),('论文工作计划表',3,9,450)]:
    imgs=sorted((root/kind).glob('*.png'))
    for base in range(0,len(imgs),group):
        subset=imgs[base:base+group]; thumbs=[]
        for p in subset:
            im=Image.open(p).convert('RGB'); h=round(im.height*w/im.width); im=im.resize((w,h));
            canvas=Image.new('RGB',(w,h+30),'white');canvas.paste(im,(0,30));
            ImageDraw.Draw(canvas).text((8,8),p.stem,fill='black');thumbs.append(canvas)
        height=max(im.height for im in thumbs); rows=(len(thumbs)+cols-1)//cols
        sheet=Image.new('RGB',(cols*w,rows*height),'#d0d0d0')
        for i,im in enumerate(thumbs):sheet.paste(im,((i%cols)*w,(i//cols)*height))
        sheet.save(out/f'{kind}-{base//group+1}.jpg',quality=87)
        print(out/f'{kind}-{base//group+1}.jpg')
