// Render an offline comparison. Inputs are original per-journey steps.json and PNG files.
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';

const [base,beforeVersion,afterVersion,preview]=process.argv.slice(2);
if(!afterVersion)throw Error('Specify evidence root, before version, after version and optional preview.html');
const root=resolve(base);
const titles={roles:'角色方向',inspect:'就地编辑',compare:'返回视点',temporary:'临时图层',copy:'下载与重开',
  extend:'补充语义',reading:'跨层阅读',explore:'搜索定位',create:'从零建图',semantics:'编辑与重开'};
const focus={roles:[4,5,7],inspect:[4,5,6],compare:[10,11,15],temporary:[5,8,14,20],copy:[5,7,8,9,11],
  extend:[5,8,9,11],reading:[4,8],explore:[3,4,6],create:[7,9,20],semantics:[4,8,15]};
const runs=[];
const entries=await readdir(join(root,'before'));
const names=Object.keys(titles).filter(name=>entries.includes(name+'-1024')||entries.includes(name+'-1440'));
assert.ok(names.length,'No journeys to compare');
for(const name of names)for(const width of [1024,1440]){
  const slug=name+'-'+width;
  const sides=[];
  for(const stage of ['before','after']){
    const dir=join(root,stage,slug);
    const data=JSON.parse(await readFile(join(dir,'steps.json'),'utf8'));
    assert.equal(data.width,width);
    assert.equal(data.name,name);
    const files=await readdir(dir);
    for(const step of data.steps){
      assert.match(step.image,/^\d+\.png$/);
      assert.ok(files.includes(step.image));
      step.path=stage+'/'+slug+'/'+step.image;
    }
    sides.push(data);
  }
  const [before,after]=sides;
  // Successful flows can omit workarounds. Align by action, never by screenshot number.
  const pairs=after.steps.map(step=>({action:step.action,after:step}));
  let cursor=0;
  for(const step of before.steps){
    const i=pairs.findIndex((entry,index)=>index>=cursor&&entry.action===step.action);
    if(i<0)pairs.splice(cursor++,0,{action:step.action,before:step});
    else{pairs[i].before=step;cursor=i+1;}
  }
  runs.push({name,title:titles[name],width,height:after.height,pairs,focus:focus[name][0],
    before:before.outcome,after:after.outcome,beforeReason:before.reason,afterReason:after.reason});
}
async function render(path,compact){
  const data=structuredClone(runs);
  if(compact)for(const run of data){
    run.pairs=run.pairs.filter(row=>row.after&&focus[run.name].includes(parseInt(row.after.image,10)));
    for(const row of run.pairs)for(const entry of [row.before,row.after]){
      if(entry)entry.path='data:image/png;base64,'+(await readFile(join(root,entry.path))).toString('base64');
    }
  }
  const html=await readFile(new URL('./review.html',import.meta.url),'utf8');
  const json=JSON.stringify({runs:data,beforeVersion,afterVersion,compact}).replaceAll('<','\\u003c');
  await writeFile(path,html.replace('/*__DATA__*/',()=>json));
}
await render(join(root,'index.html'),false);
if(preview)await render(resolve(preview),true);
