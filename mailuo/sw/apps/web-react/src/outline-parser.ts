export type OutlineItem={name:string;depth:number};
export type OutlineParseResult={items:OutlineItem[];error?:string};

/** Read indentation as part of the pasted text, never guessing a hierarchy
 * from a mixture of tabs and spaces. The first space indent fixes the unit. */
export function parseOutline(text:string):OutlineParseResult{
  const items:OutlineItem[]=[];
  let base:string|undefined,indentKind:'space'|'tab'|undefined,spaceUnit:number|undefined;
  const fail=(line:number,message:string):OutlineParseResult=>({items:[],error:`第 ${line} 行：${message}`});
  for(const [index,line] of text.split(/\r\n?|\n/).entries()){
    if(!line.trim())continue;
    const prefix=line.match(/^[ \t]*/)?.[0]??'';
    let body=line.slice(prefix.length);
    if(/^\s/u.test(body))return fail(index+1,'请只用 Tab 或普通空格缩进。');
    if(prefix.includes(' ')&&prefix.includes('\t'))return fail(index+1,'缩进不能混用 Tab 和空格。');
    const kind=prefix.includes('\t')?'tab':prefix.includes(' ')?'space':undefined;
    if(kind&&indentKind&&kind!==indentKind)return fail(index+1,'缩进不能混用 Tab 和空格。');
    if(kind)indentKind=kind;
    if(base===undefined)base=prefix;
    if(!prefix.startsWith(base))return fail(index+1,'缩进不能少于首行。');
    const width=prefix.length-base.length;
    let depth=0;
    if(width){
      if(indentKind==='tab')depth=width;
      else{
        spaceUnit??=width;
        if(width%spaceUnit!==0)return fail(index+1,`空格缩进应为 ${spaceUnit} 的倍数。`);
        depth=width/spaceUnit;
      }
    }
    if(items.length&&depth>items[items.length-1].depth+1)return fail(index+1,'缩进不能跳级。');
    // Bullet marks need a separator. A numbered mark can also precede text
    // directly, while decimal names such as “1.2 版本” remain intact.
    const marker=body.match(/^(?:[-*+•](?=[ \t]|$)|\d+[.．](?!\d)|\d+[)）、]|[（(]\d+[)）])[ \t]*/)?.[0];
    if(marker)body=body.slice(marker.length);
    const name=body.trim();
    if(!name)return fail(index+1,'请填写主题名称。');
    items.push({name,depth});
  }
  return {items};
}
