// Private to a node store. A byte count is not a receipt proof: callers
// still validate every ID and digest and recheck the entire disk chain.
const hasHooks=()=>Object.hasOwn(Object.prototype,'toJSON')||Object.hasOwn(Array.prototype,'toJSON');
const standard=item=>Object.keys(item).length===3&&Object.hasOwn(item,'requestId')&&typeof item.requestId==='string'&&
  Object.hasOwn(item,'digest')&&typeof item.digest==='string'&&Object.hasOwn(item,'committedRevision')&&Number.isSafeInteger(item.committedRevision);

export function createReceiptByteIndex(){
  // Bytes inside the brackets, including the commas between elements.
  // Only our own frozen, scalar-only receipts qualify. Unknown metadata
  // continues through the ordinary complete JSON encoding.
  const sizes=new WeakMap();
  function adopt(items){
    // Called only on a private JSON tree, after cold receipt validation.
    if(!items?.length||hasHooks()||!items.every(standard))return;
    for(const item of items)Object.freeze(item);
    Object.freeze(items);
    sizes.set(items,Buffer.byteLength(JSON.stringify(items))-2);
  }
  function append(previous,item){
    const count=previous?.length??0;
    const known=count?sizes.get(previous):0;
    if(known===undefined||hasHooks()||!standard(item))return [...(previous??[]),item];
    const next=new Array(count+1);
    for(let i=0;i<count;i++)next[i]=previous[i];
    next[count]=Object.freeze(item);
    Object.freeze(next);
    sizes.set(next,known+(count?1:0)+Buffer.byteLength(JSON.stringify(item)));
    return next;
  }
  return {adopt,append,bytes:items=>sizes.get(items)};
}
