// Generate a self-contained evidence viewer. The two paths to the same record
// may differ, so retain each original action from steps.json and each unedited PNG.
import {readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';

const [folder,output]=process.argv.slice(2);
if(!folder||!output)throw Error('Expected folder with before/ and after/, and a destination .html');
const root=resolve(folder);
const scenarios=[
  ['哈雷','reading',6,'panorama',6],
  ['《原理》','reading',7,'panorama',7],
  ['引力','reading',4,'panorama',4],
  ['印刷决定','reading',5,'panorama',5],
  ['编辑 · 四层','alllayers',9,'alllayers',9],
  ['编辑 · 初版','alllayers',10,'alllayers',10],
  ['临时定位','explore',7,'explore',7],
  ['初始总览','reading',2,'reading',2],
];
const cases=[];
for(const [title,before,i,after,j] of scenarios){
  const frames={};
  for(const width of [1440,1024]){
    frames[width]=[];
    for(const [stage,name,number] of [['before',before,i],['after',after,j]]){
      const path=join(root,stage,name+'-'+width);
      const run=JSON.parse(await readFile(join(path,'steps.json'),'utf8'));
      const step=run.steps[number-1];
      assert.ok(step&&step.status==='ok'&&run.width===width);
      assert.match(step.image,/^\d+\.png$/);
      const raw=await readFile(join(path,step.image));
      assert.equal(raw.readUInt32BE(16),width);
      assert.equal(raw.readUInt32BE(20),run.height);
      frames[width].push({action:step.action,file:name+'-'+width+'/'+step.image,
        image:'data:image/png;base64,'+raw.toString('base64')});
    }
  }
  cases.push({title,frames});
}
const html=await readFile(new URL('reading-review.html',import.meta.url),'utf8');
await writeFile(output,html.replace('/*CAPTURES*/',()=>JSON.stringify(cases).replaceAll('<','\\u003c')));
