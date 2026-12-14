// Offline downgrade for the named checkpoint codec. The original sessions
// remain intact. Each new history starts at file zero with the entire session
// and independent checkpoint workspaces, readable by the preceding store.
import {lstat,mkdir,mkdtemp,readFile,realpath,rename,rm,rmdir} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {LocalProjectAuthority,projectSessionIds} from './local-project-authority.mjs';
import {createNodeWorkspaceHistoryStore,historyForRollback} from './workspace-history-node-store.mjs';
import {publishNewFile} from './publish-new-file.mjs';

async function writeNew(file,bytes){
  const warning=await publishNewFile(file,bytes);
  if(warning)throw Error(warning);
}

async function copySession(source,destination){
  const history=join(source,'history');
  if(!(await lstat(history)).isDirectory())throw Error('会话历史目录无效');
  const {record,revision,sourceSequence}=await historyForRollback(history);
  await mkdir(destination,{mode:0o700});
  for(const name of ['source.mlproj','session.json']){
    const file=join(source,name);
    if(!(await lstat(file)).isFile())throw Error('会话资源文件无效');
    await writeNew(join(destination,name),await readFile(file));
  }
  const output=join(destination,'history');
  await mkdir(output,{mode:0o700});
  await writeNew(join(output,'0000000000000000.json'),JSON.stringify(record)+'\n');
  const loaded=await createNodeWorkspaceHistoryStore(output,{compactHistory:true}).inspect();
  if(loaded.inspection.revision!==revision||!isDeepStrictEqual(loaded.record,record))
    throw Error('历史副本与原会话不一致');
  return {revision,sourceSequence,checkpoints:record.checkpoints.length};
}

export async function exportSessionCopy(input,output){
  const source=await realpath(input),path=resolve(output);
  const destination=join(await realpath(dirname(path)),basename(path));
  const diff=relative(source,destination);
  if(!isAbsolute(diff)&&diff!=='..'&&!diff.startsWith('..'+sep))throw Error('请指定原会话目录外的新目录。');
  const ids=await projectSessionIds(source);
  if(!ids.length)throw Error('未找到本地项目会话。');
  await mkdir(destination,{mode:0o700});
  let staging;
  try{
    staging=await mkdtemp(join(destination,'.checking-'));
    const sessions=[];
    for(const id of ids){
      const result=await copySession(join(source,id),join(staging,id));
      sessions.push({id,...result});
    }
    const checked=await new LocalProjectAuthority(staging).list();
    if(checked.length!==ids.length||checked.some(item=>item.error))throw Error('原项目、附件或会话身份未通过核对。');
    const root=join(destination,'sessions');
    await rename(staging,root);
    return {root,sessions};
  }catch(error){
    if(staging)await rm(staging,{recursive:true,force:true});
    await rmdir(destination).catch(()=>{});
    throw error;
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length!==4)throw Error('用法为 node tools/export-session-copy.mjs 原会话目录 新输出目录');
  console.log(JSON.stringify(await exportSessionCopy(process.argv[2],process.argv[3]),null,2));
}
