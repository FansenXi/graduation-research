import type {GraphSnapshot} from '../../core-model/src/index.js';
import type {PortablePackV3} from '../../package-io/src/index.js';

// Both callers already checked the document, including unique IDs. The maps
// are private to the operation. Neither a mutable editor nor another operation
// receives ownership of the rows of the original document.
export function indexWorkspaceGraph(document:PortablePackV3):GraphSnapshot{
  const index=<T extends {id:string}>(items:T[])=>{
    const entries=new Map<string,T>();
    for(const item of items)entries.set(item.id,item);
    return entries;
  };
  return {records:index(document.records),relations:index(document.relations),
    sources:index(document.sources),revision:0};
}
