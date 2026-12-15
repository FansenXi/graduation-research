import {createHash,randomUUID} from 'node:crypto';
import {lstat,open,readFile,rename,unlink} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {publishNewFile} from './publish-new-file.mjs';
import {writeFileContents} from './write-file-contents.mjs';
import {ProjectWriteError} from '../dist/project-files/src/index.js';

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

/** Node target: exclusive new-file publication and explicitly optimistic writeback. */
export function projectFileTarget(path){
  const target=resolve(path);
  async function read(){
    try{
      const info=await lstat(target);
      if(!info.isFile()||info.isSymbolicLink())throw Error('project source must be a regular file');
      return new Uint8Array(await readFile(target));
    }catch(error){if(error.code==='ENOENT')return null;throw error;}
  }
  return {
    read,
    async createNew(bytes){
      const warning=await publishNewFile(target,bytes);
      return warning?{warning}:undefined;
    },
    async replaceWithChecks(expected,bytes){
      const temp=join(dirname(target),`.${basename(target)}.${randomUUID()}.tmp`);
      const backup=join(dirname(target),`${basename(target)}.backup-${randomUUID()}`);
      const desired=sha256(bytes);let staged=false,backedUp=false,renameAttempted=false,result,failure,warning;
      const current=async()=>{const data=await read();return {data,hash:data===null?null:sha256(data)};};
      try{
        let observed=await current();
        if(observed.hash!==expected)result={status:'conflict',actual:observed.hash};
        else{
          const handle=await open(temp,'wx',0o600);staged=true;
          try{await writeFileContents(handle,bytes);await handle.sync();}finally{await handle.close();}
          if(sha256(await readFile(temp))!==desired)throw Error('staged project checksum mismatch');
          observed=await current();
          if(observed.hash!==expected)result={status:'conflict',actual:observed.hash};
          else{
            warning=await publishNewFile(backup,observed.data);backedUp=true;
            if(sha256(await readFile(backup))!==expected)throw Error('project backup checksum mismatch');
            observed=await current();
            if(observed.hash!==expected)result={status:'conflict',actual:observed.hash,backup};
            else{
              renameAttempted=true;await rename(temp,target);staged=false;
              const written=await current();
              if(written.hash!==desired)throw Error('project save outcome is uncertain after replacement');
              result={status:'saved',backup};
            }
          }
        }
      }catch(error){failure=error;}
      if(staged){
        try{await unlink(temp);}catch(error){if(error.code!=='ENOENT')warning=[warning,`cannot remove temporary file ${temp}: ${error.message}`].filter(Boolean).join('; ');}
      }
      if(failure)throw new ProjectWriteError(`project save failed: ${failure.message}${backedUp?`; backup preserved at ${backup}`:''}${warning?`; ${warning}`:''}`,
        {cause:failure,...(backedUp?{backup}:{}),outcome:renameAttempted?'unknown':'not-committed'});
      if(warning&&result.status==='saved')result.warning=warning;
      return result;
    },
  };
}
