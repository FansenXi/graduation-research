import {createHash} from 'node:crypto';
import {diffJson} from './history-json-delta.mjs';

// Only the HTTP response negotiates a representation. The action, persisted
// receipt, current session and CLI/MCP contracts are independent of it.
// Both snapshots are private, verified, immutable sessions. diffJson can
// skip every unchanged subtree by reference; it never edits either snapshot.
export function committedWorkspace(current,result,format,copyWorkspace=structuredClone){
  const next=result.session;
  if(format==='delta-v1'&&!result.receipt.replayed&&current.workspaceId===next.workspaceId&&
      current.revision+1===next.revision&&result.receipt.committedRevision===next.revision){
    try{
      const changes=diffJson(current.workspace,next.workspace);
      const text=JSON.stringify(next.workspace);
      // A large import can have a delta bigger than the workspace itself.
      // Keep the plain reply when there is no useful reduction.
      if(JSON.stringify(changes).length+160<text.length){
        return {workspaceDelta:{version:1,baseRevision:current.revision,changes,
          sha256:createHash('sha256').update(text).digest('hex')}};
      }
    }catch{
      // Publication succeeded. A transport optimization must not turn that
      // into a rejected edit, even when inputs exceed the diff recursion limit.
    }
  }
  return {workspace:copyWorkspace(next.workspace)};
}
