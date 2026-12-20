// An immutable stack with bounded copying on append and tail removal. Blocks
// shared by earlier snapshots are never mutated.
const blockSize=32;
type Block<T>={previous?:Block<T>;items:readonly T[];end:number};
export type VisitStack<T>={length:number;tail?:Block<T>};

export function emptyVisits<T>():VisitStack<T>{return {length:0};}
export function pushVisit<T>(stack:VisitStack<T>,item:T):VisitStack<T>{
  const tail=stack.tail;
  const block=tail&&tail.items.length<blockSize
    ?{previous:tail.previous,items:[...tail.items,item],end:stack.length+1}
    :{previous:tail,items:[item],end:stack.length+1};
  return {length:stack.length+1,tail:block};
}
export function visitsFrom<T>(items:readonly T[]):VisitStack<T>{
  let stack=emptyVisits<T>();
  for(const item of items)stack=pushVisit(stack,item);
  return stack;
}
export function takeVisits<T>(stack:VisitStack<T>,length:number):VisitStack<T>{
  const count=Math.max(0,Math.min(stack.length,length));
  if(count===stack.length)return stack;
  if(count===0)return emptyVisits();
  let tail=stack.tail!;
  while(count<=tail.end-tail.items.length)tail=tail.previous!;
  if(count===tail.end)return {length:count,tail};
  return {length:count,tail:{previous:tail.previous,items:tail.items.slice(0,count-(tail.end-tail.items.length)),end:count}};
}
export function visitAt<T>(stack:VisitStack<T>,index:number):T|undefined{
  if(index<0||index>=stack.length)return;
  let tail=stack.tail!;
  while(index<tail.end-tail.items.length)tail=tail.previous!;
  return tail.items[index-(tail.end-tail.items.length)];
}
export function* reverseVisits<T>(stack:VisitStack<T>):IterableIterator<T>{
  for(let block=stack.tail;block;block=block.previous)
    for(let i=block.items.length-1;i>=0;i--)yield block.items[i]!;
}
export function visitsArray<T>(stack:VisitStack<T>,limit=stack.length):T[]{
  const values:T[]=[];
  for(const value of reverseVisits(stack)){
    if(values.length>=limit)break;
    values.push(value);
  }
  return values.reverse();
}
export function filterVisits<T>(stack:VisitStack<T>,keep:(item:T)=>boolean):VisitStack<T>{
  return visitsFrom(visitsArray(stack).filter(keep));
}
