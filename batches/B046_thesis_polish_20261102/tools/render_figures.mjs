import fs from 'node:fs/promises';
import sharp from 'sharp';
const batch='D:/Grad/轨迹博弈研究/batches/B046_thesis_polish_20261102';
const dir=`${batch}/work/figures`;
const qa=`${batch}/qa/figures`;
await fs.mkdir(qa,{recursive:true});
for(const file of await fs.readdir(dir)){
 if(!file.endsWith('.svg')) continue;
 const stem=file.slice(0,-4);
 let size;
 try{size=await sharp(`${batch}/backup/plans/figures/${stem}.png`).metadata();}
 catch{size={width:1500};}
 await sharp(`${dir}/${file}`,{density:144}).resize({width:size.width}).png().toFile(`${qa}/${stem}.png`);
 console.log(file,size.width);
}
