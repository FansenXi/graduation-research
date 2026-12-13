// Synthetic editorial work, not historical statements about the Newton corpus.
export const groups=['序言','定义','公理','命题','附图','索引'];
export const stages=['初校','复校','核签','定稿'];
export const workshop='模拟校勘 · 分册流转';
export const archive='模拟校勘 · 复核档案';
export const names=stages.flatMap(stage=>groups.map(group=>group+stage));
export const papers=['校样','勘误表'].flatMap(stage=>groups.map(g=>g+stage));
export const root='校勘工作总览';
export const strands=stages.slice(1).flatMap((stage,row)=>groups.map(group=>[group+stages[row],group+stage]));
const chain=row=>groups.slice(1).map((g,i)=>[groups[i]+row,g+row]);
export const cross=[...chain('初校'),...chain('定稿'),...groups.slice(1).map((g,i)=>[groups[i]+'复校',g+'核签'])];
export const checks=[...groups.map(g=>[g+'校样',g+'勘误表']),...chain('勘误表')];
export const routes=groups.flatMap(g=>[[g+'定稿',g+'校样'],[g+'复校',g+'勘误表']]);
export const paths=[
  ...groups.map(g=>['图层0',root,workshop,g+'定稿']),
  ...routes.map(([a,b])=>[workshop,a,archive,b])
];
