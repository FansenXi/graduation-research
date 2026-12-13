// Run after build:project, with a new evidence directory and optional group name.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';

const original=['extend','reading','explore','create','semantics'];
const followup=['roles','inspect','compare','temporary','copy'];
const reading=['readingactions','editfocus','readingviews','panorama','alllayers','focus','diagnostics','properties','fulltext'];
const linked=['pyramid','pyramidwheel','pyramidedit','pyramidviews','pyramidcurve','space','spacewheel','linked','investigate','lookuphistory','observations','inspections'];
const group=process.argv[3]??'all';
if(!['all','original','followup','reading','linked'].includes(group))throw Error('Unknown journey group');
const names=group==='all'?[...linked,...reading,...followup,...original]:group==='linked'?linked:group==='reading'?reading:group==='followup'?followup:original;
if(!process.argv[2])throw Error('Specify a new evidence directory');
const dir=resolve(process.argv[2]);
await mkdir(dir);
const run=fileURLToPath(new URL('./run.mjs',import.meta.url));
const results=[];
async function checkWidth(width){
  for(const name of names){
    const code=await new Promise((done,reject)=>{
      const proc=spawn(process.execPath,[run,name,dir,String(width)],{stdio:['ignore','pipe','pipe']});
      const chunks=[];
      for(const stream of [proc.stdout,proc.stderr])stream.on('data',chunk=>chunks.push(chunk));
      proc.once('error',reject);
      proc.once('close',code=>writeFile(join(dir,name+'-'+width+'.log'),Buffer.concat(chunks))
        .then(()=>done(code),reject));
    });
    console.log(name,width,code===0?'passed':'failed');
    results.push({name,width,code});
  }
}
await Promise.all([checkWidth(1440),checkWidth(1024)]);
await writeFile(join(dir,'runs.json'),JSON.stringify(results,null,2));
if(results.some(test=>test.code!==0))process.exitCode=1;
