type Obj=Record<string,any>;
const object=(x:unknown):x is Obj=>!!x&&typeof x==='object'&&!Array.isArray(x);
const validId=(x:unknown):x is string=>typeof x==='string'&&!!x.trim();

/** Project-owned identity evidence created only by an explicit fusion. */
export function readFusionAliases(value:unknown):{from:string;to:string}[]{
  if(value===undefined)return [];
  if(!object(value)||value.format!=='mailuo-record-fusion-aliases'||value.version!==1||
    Object.keys(value).some(k=>!['format','version','aliases'].includes(k))||!Array.isArray(value.aliases))throw Error('融合身份记录格式无法识别。');
  const seen=new Set<string>();
  for(const item of value.aliases){
    if(!object(item)||Object.keys(item).some(k=>!['from','to'].includes(k))||!validId(item.from)||!validId(item.to)||item.from===item.to||seen.has(item.from))throw Error('融合身份记录有冲突。');
    seen.add(item.from);
  }
  const edges=new Map(value.aliases.map((x:Obj)=>[x.from,x.to]));
  for(const from of seen){const chain=new Set<string>();let current:string=from;while(edges.has(current)){if(chain.has(current))throw Error('融合身份记录存在循环。');chain.add(current);current=edges.get(current) as string;}}
  return structuredClone(value.aliases);
}

export function addFusionAlias(workspace:Obj,from:string,to:string):void{
  const aliases=readFusionAliases(workspace.mailuoRecordFusionAliases);
  if(aliases.some(x=>x.from===from||x.from===to))throw Error('融合身份与已有映射冲突。');
  for(const alias of aliases)if(alias.to===from)alias.to=to;
  aliases.push({from,to});
  workspace.mailuoRecordFusionAliases={format:'mailuo-record-fusion-aliases',version:1,aliases};
}
