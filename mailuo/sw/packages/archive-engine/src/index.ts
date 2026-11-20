/** Dependency-free ZIP stored-entry (method 0) codec for deterministic portable domain packages.
 * No executable files or paths outside archive root are permitted. */
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
function crc32(bytes:Uint8Array){let crc=0xffffffff;for(const b of bytes){crc^=b;for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function checkPath(path:string){if(!path||path.startsWith('/')||path.includes('\\')||path.split('/').some(v=>v===''||v==='.'||v==='..')||path.includes('\0'))throw Error(`unsafe archive path: ${path}`);}
function concat(items:Uint8Array[]){const bytes=new Uint8Array(items.reduce((n,x)=>n+x.length,0));let at=0;for(const b of items){bytes.set(b,at);at+=b.length;}return bytes;}
function write16(view:DataView,at:number,v:number){view.setUint16(at,v,true);}function write32(view:DataView,at:number,v:number){view.setUint32(at,v,true);}
export function encodeZip(files:Record<string,string>):Uint8Array {
  const locals:Uint8Array[]=[],centrals:Uint8Array[]=[];let offset=0;
  for(const name of Object.keys(files).sort()){
    checkPath(name);const filename=enc.encode(name),value=enc.encode(files[name]!);
    if(filename.length>65535||value.length>0xffffffff)throw Error('zip field size exceeded');
    const hash=crc32(value),local=new Uint8Array(30+filename.length),lv=new DataView(local.buffer);
    write32(lv,0,0x04034b50);write16(lv,4,20);write16(lv,6,0x800);write16(lv,8,0);write32(lv,14,hash);write32(lv,18,value.length);write32(lv,22,value.length);write16(lv,26,filename.length);local.set(filename,30);locals.push(local,value);
    const central=new Uint8Array(46+filename.length),cv=new DataView(central.buffer);
    write32(cv,0,0x02014b50);write16(cv,4,20);write16(cv,6,20);write16(cv,8,0x800);write32(cv,16,hash);write32(cv,20,value.length);write32(cv,24,value.length);write16(cv,28,filename.length);write32(cv,42,offset);central.set(filename,46);centrals.push(central);
    offset+=local.length+value.length;
  }
  if(centrals.length>65535)throw Error('too many archive entries');
  const cdSize=centrals.reduce((s,x)=>s+x.length,0),footer=new Uint8Array(22),fv=new DataView(footer.buffer);
  write32(fv,0,0x06054b50);write16(fv,8,centrals.length);write16(fv,10,centrals.length);write32(fv,12,cdSize);write32(fv,16,offset);
  return concat([...locals,...centrals,footer]);
}
export function decodeZip(data:Uint8Array,options:{maxBytes?:number;maxEntries?:number}={}):Record<string,string>{
  const maxBytes=options.maxBytes??64*1024*1024,maxEntries=options.maxEntries??2000;
  if(data.length>maxBytes||data.length<22)throw Error('archive size invalid');
  const view=new DataView(data.buffer,data.byteOffset,data.byteLength),read16=(at:number)=>view.getUint16(at,true),read32=(at:number)=>view.getUint32(at,true);
  const eocd=data.length-22;
  if(read32(eocd)!==0x06054b50||read16(eocd+20)!==0)throw Error('unsupported zip layout');
  const count=read16(eocd+10),cdSize=read32(eocd+12),cdOffset=read32(eocd+16);
  if(count>maxEntries||cdOffset+cdSize!==eocd)throw Error('invalid central directory');
  const out:Record<string,string>={};let pos=cdOffset,total=0;
  for(let i=0;i<count;i++){
    if(pos+46>eocd||read32(pos)!==0x02014b50)throw Error('invalid zip entry');
    const flags=read16(pos+8),method=read16(pos+10),crc=read32(pos+16),size=read32(pos+20),rawSize=read32(pos+24),nameLen=read16(pos+28),extra=read16(pos+30),comment=read16(pos+32),location=read32(pos+42);
    if(method!==0||flags!==0x800||size!==rawSize||pos+46+nameLen+extra+comment>eocd)throw Error('unsupported zip entry');
    const name=dec.decode(data.subarray(pos+46,pos+46+nameLen));checkPath(name);
    if(Object.prototype.hasOwnProperty.call(out,name))throw Error('duplicate archive entry');
    if(location+30>cdOffset||read32(location)!==0x04034b50)throw Error('invalid local entry');
    const localName=read16(location+26),localExtra=read16(location+28),start=location+30+localName+localExtra;
    if(start+size>cdOffset||dec.decode(data.subarray(location+30,location+30+localName))!==name)throw Error('invalid zip offset');
    const bytes=data.subarray(start,start+size);if(crc32(bytes)!==crc)throw Error('archive CRC mismatch');
    total+=size;if(total>maxBytes)throw Error('archive expansion exceeds limit');out[name]=dec.decode(bytes);
    pos+=46+nameLen+extra+comment;
  }
  if(pos!==eocd)throw Error('unexpected central directory bytes');
  return out;
}

/** Binary stored-entry ZIP subset. Entries are copied and never decoded as text. */
export function encodeZipBytes(files:ReadonlyMap<string,Uint8Array>):Uint8Array{
  const locals:Uint8Array[]=[],centrals:Uint8Array[]=[];let offset=0;
  if(files.size>2000)throw Error('too many archive entries');
  for(const [name,input] of [...files.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0)){
    checkPath(name);
    if(!(input instanceof Uint8Array))throw Error(`invalid archive bytes: ${name}`);
    const filename=enc.encode(name),value=Uint8Array.from(input);
    if(filename.length>65535||value.length>64*1024*1024)throw Error('zip field size exceeded');
    const hash=crc32(value),local=new Uint8Array(30+filename.length),lv=new DataView(local.buffer);
    write32(lv,0,0x04034b50);write16(lv,4,20);write16(lv,6,0x800);write16(lv,8,0);write32(lv,14,hash);write32(lv,18,value.length);write32(lv,22,value.length);write16(lv,26,filename.length);local.set(filename,30);locals.push(local,value);
    const central=new Uint8Array(46+filename.length),cv=new DataView(central.buffer);
    write32(cv,0,0x02014b50);write16(cv,4,20);write16(cv,6,20);write16(cv,8,0x800);write32(cv,16,hash);write32(cv,20,value.length);write32(cv,24,value.length);write16(cv,28,filename.length);write32(cv,42,offset);central.set(filename,46);centrals.push(central);
    offset+=local.length+value.length;
    if(offset>64*1024*1024)throw Error('archive size invalid');
  }
  const cdSize=centrals.reduce((sum,item)=>sum+item.length,0),footer=new Uint8Array(22),fv=new DataView(footer.buffer);
  if(offset+cdSize+footer.length>64*1024*1024)throw Error('archive size invalid');
  write32(fv,0,0x06054b50);write16(fv,8,centrals.length);write16(fv,10,centrals.length);write32(fv,12,cdSize);write32(fv,16,offset);
  return concat([...locals,...centrals,footer]);
}

/** Reject ambiguous, overlapping, compressed or undeclared ZIP structures. */
export function decodeZipBytes(data:Uint8Array,options:{maxBytes?:number;maxEntries?:number}={}):Map<string,Uint8Array>{
  const maxBytes=options.maxBytes??64*1024*1024,maxEntries=options.maxEntries??2000;
  if(!(data instanceof Uint8Array)||data.length>maxBytes||data.length<22)throw Error('archive size invalid');
  const view=new DataView(data.buffer,data.byteOffset,data.byteLength),read16=(at:number)=>view.getUint16(at,true),read32=(at:number)=>view.getUint32(at,true);
  const eocd=data.length-22;
  if(read32(eocd)!==0x06054b50||read16(eocd+20)!==0||read16(eocd+4)!==0||read16(eocd+6)!==0||read16(eocd+8)!==read16(eocd+10))throw Error('unsupported zip layout');
  const count=read16(eocd+10),cdSize=read32(eocd+12),cdOffset=read32(eocd+16);
  if(count>maxEntries||cdOffset+cdSize!==eocd)throw Error('invalid central directory');
  const out=new Map<string,Uint8Array>(),ranges:{start:number;end:number}[]=[];let pos=cdOffset,total=0;
  for(let i=0;i<count;i++){
    if(pos+46>eocd||read32(pos)!==0x02014b50)throw Error('invalid zip entry');
    const flags=read16(pos+8),method=read16(pos+10),crc=read32(pos+16),size=read32(pos+20),rawSize=read32(pos+24);
    const nameLen=read16(pos+28),extra=read16(pos+30),comment=read16(pos+32),disk=read16(pos+34),location=read32(pos+42);
    if(method!==0||flags!==0x800||size!==rawSize||extra!==0||comment!==0||disk!==0||pos+46+nameLen>eocd)throw Error('unsupported zip entry');
    const name=dec.decode(data.subarray(pos+46,pos+46+nameLen));checkPath(name);
    if(out.has(name))throw Error(`duplicate archive entry: ${name}`);
    if(location+30>cdOffset||read32(location)!==0x04034b50)throw Error('invalid local entry');
    const localName=read16(location+26),localExtra=read16(location+28),start=location+30+localName+localExtra;
    if(localExtra!==0||read16(location+6)!==flags||read16(location+8)!==method||read32(location+14)!==crc||
      read32(location+18)!==size||read32(location+22)!==rawSize||start+size>cdOffset||
      dec.decode(data.subarray(location+30,location+30+localName))!==name)throw Error('invalid zip local entry');
    const bytes=data.subarray(start,start+size);if(crc32(bytes)!==crc)throw Error('archive CRC mismatch');
    total+=size;if(total>maxBytes)throw Error('archive expansion exceeds limit');
    out.set(name,Uint8Array.from(bytes));ranges.push({start:location,end:start+size});pos+=46+nameLen;
  }
  if(pos!==eocd)throw Error('unexpected central directory bytes');
  ranges.sort((a,b)=>a.start-b.start);let end=0;
  for(const range of ranges){if(range.start!==end)throw Error('overlapping or unexpected local archive data');end=range.end;}
  if(end!==cdOffset)throw Error('unexpected local archive data');
  return out;
}
