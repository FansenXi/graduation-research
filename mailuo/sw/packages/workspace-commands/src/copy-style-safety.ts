import type {AuthoredStylesConfig} from '../../core-model/src/index.js';

const isObject=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const only=(value:unknown,keys:readonly string[])=>isObject(value)&&Object.keys(value).every(key=>keys.includes(key));
const array=(value:unknown,check:(item:unknown)=>boolean)=>value===undefined||Array.isArray(value)&&value.every(check);

/** Unknown style fields may contain references or matching semantics that cannot be copied safely. */
export function supportsExistingLayerStyleCopy(styles:AuthoredStylesConfig):boolean{
  function label(value:unknown):boolean{
    if(!only(value,['fields','separator','fallback']))return false;
    return array((value as Record<string,unknown>).fields,field=>only(field,['fieldId','fallback']));
  }
  function style(value:unknown,kind:'node'|'edge'):boolean{
    const keys=kind==='node'?['shape','fill','stroke','labels']:
      ['line','widthPx','color','lightness','opacity','name','direction','roleLabels'];
    if(!only(value,keys))return false;
    const item=value as Record<string,unknown>;
    if(kind==='node'&&item.labels!==undefined){
      if(!only(item.labels,['overview','detail','selected']))return false;
      if(!Object.values(item.labels as Record<string,unknown>).every(label))return false;
    }
    if(kind==='edge'){
      if(item.widthPx!==undefined&&typeof item.widthPx==='object'&&
        !only(item.widthPx,['fieldId','domain','rangePx','fallback']))return false;
      if(item.direction!==undefined&&item.direction!=='none'&&!only(item.direction,['fromRole','toRole']))return false;
    }
    return true;
  }
  function match(value:unknown):boolean{
    if(!only(value,['layerId','typeId','field']))return false;
    const field=(value as Record<string,unknown>).field;
    return field===undefined||only(field,['fieldId','equals']);
  }
  function scope(value:unknown,kind:'node'|'edge'):boolean{
    if(value===undefined)return true;
    if(!only(value,['defaults','layers','rules','displays']))return false;
    const item=value as Record<string,unknown>;
    if(item.defaults!==undefined&&!style(item.defaults,kind))return false;
    if(!array(item.layers,layer=>only(layer,['layerId','style'])&&style((layer as Record<string,unknown>).style,kind)))return false;
    if(!array(item.rules,rule=>only(rule,['id','priority','match','style'])&&
      match((rule as Record<string,unknown>).match)&&style((rule as Record<string,unknown>).style,kind)))return false;
    return array(item.displays,display=>{
      if(kind==='node')return only(display,['nodeDisplayId','style'])&&style((display as Record<string,unknown>).style,'node');
      if(!only(display,['displayId','style','branches']))return false;
      const entry=display as Record<string,unknown>;
      return (entry.style===undefined||style(entry.style,'edge'))&&array(entry.branches,branch=>
        only(branch,['branchId','style'])&&style((branch as Record<string,unknown>).style,'edge'));
    });
  }
  return only(styles,['format','version','node','edge'])&&scope(styles.node,'node')&&scope(styles.edge,'edge');
}
