// Version 3 is private to the Node history store. A named checkpoint still
// contains a full, independently verifiable workspace at the API boundary.
// Inside one generation, every group starts with a complete workspace. Only
// the workspace field can be a delta, always against its immediate predecessor.
import {applyJsonDelta,diffJson} from './history-json-delta.mjs';

export const CHECKPOINT_VERSION=3;
const interval=16;

function unpack(record,index,previous){
  const value=record.checkpoints[index]?.workspace;
  if(!Array.isArray(value))return value;
  if(record.version!==CHECKPOINT_VERSION||index%interval===0||!previous)
    throw Error('invalid checkpoint base');
  return applyJsonDelta(previous,value);
}

// One pass for verification and exports. The generator retains at most the
// last reconstructed root. It never becomes part of the cached generation.
export function* checkpointEntries(record){
  let workspace;
  for(let i=0;i<record.checkpoints.length;i++){
    workspace=unpack(record,i,workspace);
    yield {...record.checkpoints[i],workspace};
  }
}

export function checkpointWorkspace(record,index){
  let start=index;
  while(start%interval&&Array.isArray(record.checkpoints[start].workspace))start--;
  let workspace;
  for(let i=start;i<=index;i++)workspace=unpack(record,i,workspace);
  return workspace;
}

export function withCheckpoint(record,item,compact){
  const items=record.checkpoints;
  let stored=item;
  if(compact&&items.length%interval){
    const base=checkpointWorkspace(record,items.length-1);
    const delta=diffJson(base,item.workspace);
    if(delta[0]==='same'||Buffer.byteLength(JSON.stringify(delta))<Buffer.byteLength(JSON.stringify(item.workspace)))
      stored={...item,workspace:delta};
  }
  return {...record,version:stored===item?record.version:CHECKPOINT_VERSION,checkpoints:[...items,stored]};
}
