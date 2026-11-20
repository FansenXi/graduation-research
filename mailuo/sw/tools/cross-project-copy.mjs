#!/usr/bin/env node
import {open,readFile,lstat,unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {parseExactJson} from '../dist/package-io/src/index.js';
import {planCrossProjectSelectionCopy,commitCrossProjectSelectionCopy,restoreCrossProjectSelectionCopy} from '../dist/workspace-commands/src/index.js';

const usage=`Cross-project project copy (V3 workspaces)
  preview --source source.mlproj --target target.mlproj --request request.json
  apply   --source source.mlproj --target target.mlproj --plan plan.json --output copy.mlproj
  restore --input copy.mlproj --history history.json --direction undo|redo --output restored.mlproj

Preview prints the plan as JSON. Apply creates a new output exclusively and prints a JSON history;
save that history separately to undo or redo. Source and target files are never written.`;

function argumentsFor(args,allowed,required){
  const result=new Map();
  for(let i=0;i<args.length;i+=2){
    const name=args[i],value=args[i+1];
    if(!name?.startsWith('--')||!allowed.includes(name)||!value||value.startsWith('--')||result.has(name))throw Error(`invalid argument: ${name??''}`);
    result.set(name,value);
  }
  for(const name of required)if(!result.has(name))throw Error(`missing argument: ${name}`);
  return result;
}
const json=async(path,label)=>parseExactJson(await readFile(path,'utf8'),label);

// The exclusive handle prevents replacing an existing file. Remove an incomplete
// file only when it is still the same file created by this invocation.
async function writeNew(path,bytes){
  const handle=await open(path,'wx');let closed=false;
  try{await handle.writeFile(bytes);await handle.sync();}
  catch(error){
    let same=false;
    try{const created=await handle.stat(),current=await lstat(path);same=created.dev===current.dev&&created.ino===current.ino;}
    catch{/* Keep an unidentifiable path rather than remove another file. */}
    await handle.close();closed=true;
    if(same)try{await unlink(path);}catch{/* Report the original write failure. */}
    throw error;
  }finally{if(!closed)await handle.close();}
}

async function main(){
  const [command,...args]=process.argv.slice(2);
  if(command==='--help'||command==='-h'){process.stdout.write(`${usage}\n`);return;}
  if(command==='preview'){
    const o=argumentsFor(args,['--source','--target','--request'],['--source','--target','--request']);
    const [source,target,request]=await Promise.all([readFile(o.get('--source')),readFile(o.get('--target')),json(o.get('--request'),'copy request')]);
    const plan=await planCrossProjectSelectionCopy(source,target,request,kind=>`cross-copy:${kind}:${randomUUID()}`);
    process.stdout.write(`${JSON.stringify(plan)}\n`);return;
  }
  if(command==='apply'){
    const o=argumentsFor(args,['--source','--target','--plan','--output'],['--source','--target','--plan','--output']);
    const [source,target,plan]=await Promise.all([readFile(o.get('--source')),readFile(o.get('--target')),json(o.get('--plan'),'copy preview')]);
    const result=await commitCrossProjectSelectionCopy(source,target,plan);
    const [currentSource,currentTarget]=await Promise.all([readFile(o.get('--source')),readFile(o.get('--target'))]);
    if(!source.equals(currentSource)||!target.equals(currentTarget))throw Error('copy preview is stale: source or target file changed');
    await writeNew(o.get('--output'),result.projectBytes);
    process.stdout.write(`${JSON.stringify(result.history)}\n`);return;
  }
  if(command==='restore'){
    const o=argumentsFor(args,['--input','--history','--direction','--output'],['--input','--history','--direction','--output']);
    const [input,history]=await Promise.all([readFile(o.get('--input')),json(o.get('--history'),'copy history')]);
    const output=await restoreCrossProjectSelectionCopy(input,history,o.get('--direction'));
    await writeNew(o.get('--output'),output);process.stdout.write(`${JSON.stringify({direction:o.get('--direction')})}\n`);return;
  }
  throw Error(usage);
}
main().catch(error=>{process.stderr.write(`${error instanceof Error?error.message:String(error)}\n`);process.exitCode=1;});
