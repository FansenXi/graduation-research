import {open,link,unlink} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {writeFileContents} from './write-file-contents.mjs';

/** Publish a complete file with an exclusive link. The temporary file is on the same filesystem. */
export async function publishNewFile(path,contents,beforeLink){
  const destination=resolve(path);
  const temporary=join(dirname(destination),`.${basename(destination)}.${randomUUID()}.tmp`);
  let created=false;
  let failure;
  try{
    const handle=await open(temporary,'wx',0o600);
    created=true;
    try{await writeFileContents(handle,contents);await handle.sync();}finally{await handle.close();}
    // Last synchronous check before we ask the filesystem to publish.
    beforeLink?.();
    await link(temporary,destination);
  }catch(error){failure=error;}
  if(created){
    try{await unlink(temporary);}
    catch(error){
      const detail=error instanceof Error?error.message:String(error);
      if(failure)throw Error(`${String(failure)}; cannot remove temporary file ${temporary}: ${detail}`,{cause:failure});
      return `Output was created, but its temporary file ${temporary} could not be removed: ${detail}`;
    }
  }
  if(failure)throw failure;
}
