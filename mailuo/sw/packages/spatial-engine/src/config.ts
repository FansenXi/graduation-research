import type {ID, RecordEntity, RelationEntity, ViewDefinition} from '../../core-model/src/index.js';
import type {CrossScaleAnchor, EdgeVisualRule, MesoGroupConfig, NodeVisualRule, SemanticTiers, SpatialConfig, SpatialLayer, SpatialStrata, SpatialVisuals} from './types.js';

const FINITE=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
const STRING=(value:unknown):value is string=>typeof value==='string'&&value.length>0;

const DEFAULT_STRATA:SpatialStrata[]=[
  {id:'practice',label:'仪器与实践',types:['history.instrument','history.instrument_technology','history.practice','history.research_practice'],offsetY:1.7},
  {id:'event',label:'事件与争论',types:['history.event'],offsetY:.55},
  {id:'document',label:'书信与文献',types:['history.document','history.work'],offsetY:-.7},
  {id:'people',label:'人物与机构',types:['history.person','history.institution','history.economic'],offsetY:-1.9},
];

export function defaultSpatialConfig():SpatialConfig {
  return {
    version:1,
    unitScale:.01,
    layers:[
      {id:'overview',label:'宏观知识层',semanticLevel:'overview',depth:0,localScale:1},
      {id:'meso',label:'专题与技术层',semanticLevel:'meso',depth:-5.5,localScale:.7},
      {id:'research',label:'研究活动与文献层',semanticLevel:'research',depth:-11,localScale:.46,strata:DEFAULT_STRATA.map(stratum=>({...stratum,types:[...stratum.types]}))},
    ],
    anchorEmphasis:.85,
    contextOpacity:.3,
    layerBands:{mesoStart:1.05,mesoFull:1.35},
  };
}

function validateLayer(input:unknown,index:number):SpatialLayer {
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error(`spatial layer ${index} must be an object`);
  const raw=input as Record<string,unknown>;
  if(!STRING(raw.id))throw Error(`spatial layer ${index} requires an id`);
  if(!STRING(raw.semanticLevel))throw Error(`spatial layer ${raw.id} requires a semanticLevel`);
  if(!FINITE(raw.depth))throw Error(`spatial layer ${raw.id} requires a finite depth`);
  if(!FINITE(raw.localScale)||raw.localScale<=0)throw Error(`spatial layer ${raw.id} requires a positive localScale`);
  const strata=raw.strata===undefined?undefined:validateStrata(raw.strata,raw.id);
  return {id:raw.id,label:STRING(raw.label)?raw.label:undefined,semanticLevel:raw.semanticLevel,depth:raw.depth,localScale:raw.localScale,strata};
}

function validateStrata(input:unknown,layerId:string):SpatialStrata[] {
  if(!Array.isArray(input))throw Error(`spatial layer ${layerId} strata must be an array`);
  const seen=new Set<string>();
  return input.map((entry,index)=>{
    if(!entry||typeof entry!=='object'||Array.isArray(entry))throw Error(`spatial stratum ${layerId}[${index}] must be an object`);
    const raw=entry as Record<string,unknown>;
    if(!STRING(raw.id)||seen.has(raw.id))throw Error(`spatial stratum ${layerId}[${index}] requires a unique id`);
    if(!FINITE(raw.offsetY))throw Error(`spatial stratum ${raw.id} requires a finite offsetY`);
    if(!Array.isArray(raw.types)||!raw.types.every(STRING))throw Error(`spatial stratum ${raw.id} requires a types array`);
    seen.add(raw.id);
    if(raw.offsetZ!==undefined&&!FINITE(raw.offsetZ))throw Error(`spatial stratum ${raw.id} offsetZ must be finite`);
    return {id:raw.id,label:STRING(raw.label)?raw.label:undefined,types:[...raw.types],offsetY:raw.offsetY,offsetZ:FINITE(raw.offsetZ)?raw.offsetZ:undefined};
  });
}


function validateGroups(input:unknown):MesoGroupConfig[] {
  if(!Array.isArray(input))throw Error('view.spatial.groups must be an array');
  const seen=new Set<string>();
  return input.map((entry,index)=>{
    if(!entry||typeof entry!=='object'||Array.isArray(entry))throw Error(`spatial group ${index} must be an object`);
    const raw=entry as Record<string,unknown>;
    if(!STRING(raw.id)||seen.has(raw.id))throw Error(`spatial group ${index} requires a unique id`);
    if(!STRING(raw.label))throw Error(`spatial group ${raw.id} requires a label`);
    if(!Array.isArray(raw.macroIds)||!raw.macroIds.length||!raw.macroIds.every(STRING))throw Error(`spatial group ${raw.id} requires a non-empty macroIds array`);
    const memberIds=raw.memberIds===undefined?undefined:raw.memberIds;
    if(memberIds!==undefined&&(!Array.isArray(memberIds)||!memberIds.every(STRING)))throw Error(`spatial group ${raw.id} memberIds must be strings`);
    seen.add(raw.id);
    return {
      id:raw.id,label:raw.label,macroIds:[...raw.macroIds],
      memberIds:memberIds?[...memberIds]:undefined,
      offsetX:FINITE(raw.offsetX)?raw.offsetX:undefined,
      offsetY:FINITE(raw.offsetY)?raw.offsetY:undefined,
    };
  });
}

/** Parse `view.spatial`, failing loudly on an explicitly provided but invalid policy. */
export function parseSpatialConfig(view:ViewDefinition):SpatialConfig {
  const raw=view.spatial;
  if(raw===undefined)return defaultSpatialConfig();
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('view.spatial must be an object');
  const value=raw as Record<string,unknown>;
  if(!FINITE(value.unitScale)||value.unitScale<=0)throw Error('view.spatial.unitScale must be a positive number');
  if(!Array.isArray(value.layers)||!value.layers.length)throw Error('view.spatial.layers must be a non-empty array');
  const layers=value.layers.map(validateLayer);
  if(new Set(layers.map(layer=>layer.id)).size!==layers.length)throw Error('spatial layer ids must be unique');
  return {
    version:FINITE(value.version)?value.version:1,
    unitScale:value.unitScale,
    layers,
    groups:value.groups===undefined?undefined:validateGroups(value.groups),
    anchorEmphasis:FINITE(value.anchorEmphasis)?Math.max(0,Math.min(1,value.anchorEmphasis)):undefined,
    contextOpacity:FINITE(value.contextOpacity)?Math.max(0,Math.min(1,value.contextOpacity)):undefined,
    layerBands:(()=>{
      const raw=value.layerBands;
      if(raw===undefined)return undefined;
      if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('view.spatial.layerBands must be an object');
      const bands=raw as Record<string,unknown>;
      if(!FINITE(bands.mesoStart)||!FINITE(bands.mesoFull))throw Error('view.spatial.layerBands requires mesoStart/mesoFull numbers');
      if(bands.mesoFull<=bands.mesoStart)throw Error('view.spatial.layerBands.mesoFull must exceed mesoStart');
      return {mesoStart:bands.mesoStart,mesoFull:bands.mesoFull};
    })(),
  };
}

/** Cross-tier relations are the only automatic anchor evidence; explicit view config overrides them. */
export function deriveAnchorsFromRelations(records:ReadonlyMap<ID,RecordEntity>,relations:readonly RelationEntity[],tiers:SemanticTiers):CrossScaleAnchor[] {
  const macro=new Set(tiers.overviewTiers),detail=new Set(tiers.detailTiers);
  const tierOf=(id:ID)=>records.get(id)?.fields[tiers.granularityField];
  const anchors:CrossScaleAnchor[]=[];
  const seen=new Set<string>();
  for(const relation of relations){
    const participants=[...new Set(Object.values(relation.roles).flat())].filter(id=>records.has(id));
    const macroIds=participants.filter(id=>macro.has(String(tierOf(id))));
    const detailIds=participants.filter(id=>detail.has(String(tierOf(id))));
    for(const recordId of detailIds)for(const macroRecordId of macroIds){
      const key=`${recordId}\u0000${macroRecordId}`;
      if(seen.has(key))continue;
      seen.add(key);
      anchors.push({recordId,macroRecordId,weight:1,mappingType:relation.typeId,basis:`relation:${relation.id}`});
    }
  }
  return anchors;
}

export interface AnchorParseResult {anchors:CrossScaleAnchor[];warnings:string[];}
/** Parse `view.crossScaleAnchors`; malformed explicit anchors fail loudly, dangling references are dropped with warnings. */
export function parseAnchors(view:ViewDefinition,records:ReadonlyMap<ID,RecordEntity>,relations:readonly RelationEntity[],tiers:SemanticTiers):AnchorParseResult {
  const raw=view.crossScaleAnchors;
  const macro=new Set(tiers.overviewTiers),detail=new Set(tiers.detailTiers);
  const tierOf=(id:ID)=>records.get(id)?.fields[tiers.granularityField];
  if(raw===undefined)return {anchors:deriveAnchorsFromRelations(records,relations,tiers),warnings:[]};
  if(!Array.isArray(raw))throw Error('view.crossScaleAnchors must be an array');
  const warnings:string[]=[];
  const byPair=new Map<string,CrossScaleAnchor>();
  for(const [index,entry] of raw.entries()){
    if(!entry||typeof entry!=='object'||Array.isArray(entry))throw Error(`cross-scale anchor ${index} must be an object`);
    const value=entry as Record<string,unknown>;
    if(!STRING(value.recordId)||!STRING(value.macroRecordId))throw Error(`cross-scale anchor ${index} requires recordId and macroRecordId`);
    if(!FINITE(value.weight)||value.weight<0||value.weight>1)throw Error(`cross-scale anchor ${value.recordId}->${value.macroRecordId} weight must be within 0..1`);
    if(!STRING(value.mappingType))throw Error(`cross-scale anchor ${value.recordId}->${value.macroRecordId} requires mappingType`);
    if(!records.has(value.recordId)){warnings.push(`dropped anchor with missing record ${value.recordId}`);continue;}
    if(!records.has(value.macroRecordId)){warnings.push(`dropped anchor with missing macro record ${value.macroRecordId}`);continue;}
    if(!macro.has(String(tierOf(value.macroRecordId))))warnings.push(`anchor target ${value.macroRecordId} is not an overview-tier record`);
    if(!detail.has(String(tierOf(value.recordId))))warnings.push(`anchor source ${value.recordId} is not a detail-tier record`);
    const anchor:CrossScaleAnchor={recordId:value.recordId,macroRecordId:value.macroRecordId,weight:value.weight,mappingType:value.mappingType,basis:STRING(value.basis)?value.basis:undefined};
    const key=`${anchor.recordId}\u0000${anchor.macroRecordId}`;
    const existing=byPair.get(key);
    if(!existing||existing.weight<anchor.weight)byPair.set(key,anchor);
  }
  return {anchors:[...byPair.values()],warnings};
}

export function parseVisuals(view:ViewDefinition):SpatialVisuals {
  const raw=view.visuals;
  if(raw===undefined)return {};
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('view.visuals must be an object');
  const value=raw as Record<string,unknown>;
  const nodeTypes=parseNodeRules(value.nodeTypes,'nodeTypes');
  const relationTypes=parseEdgeRules(value.relationTypes,'relationTypes');
  const defaultNode=parseNodeRule(value.defaultNode,'defaultNode');
  const defaultEdge=parseEdgeRule(value.defaultEdge,'defaultEdge');
  return {nodeTypes,relationTypes,defaultNode,defaultEdge};
}

function parseNodeRules(input:unknown,label:string):Record<string,NodeVisualRule>|undefined {
  if(input===undefined)return undefined;
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error(`view.visuals.${label} must be an object`);
  const output:Record<string,NodeVisualRule>={};
  for(const [key,value] of Object.entries(input as Record<string,unknown>))output[key]=parseNodeRule(value,`${label}.${key}`)??{};
  return output;
}

function parseNodeRule(input:unknown,label:string):NodeVisualRule|undefined {
  if(input===undefined)return undefined;
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error(`view.visuals.${label} must be an object`);
  const value=input as Record<string,unknown>;
  if(value.shape!==undefined&&value.shape!=='record'&&value.shape!=='aggregate')throw Error(`view.visuals.${label}.shape must be record|aggregate`);
  if(value.size!==undefined&&(!FINITE(value.size)||value.size<=0))throw Error(`view.visuals.${label}.size must be positive`);
  return {shape:value.shape as 'record'|'aggregate'|undefined,tone:STRING(value.tone)?value.tone:undefined,size:FINITE(value.size)?value.size:undefined};
}

function parseEdgeRules(input:unknown,label:string):Record<string,EdgeVisualRule>|undefined {
  if(input===undefined)return undefined;
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error(`view.visuals.${label} must be an object`);
  const output:Record<string,EdgeVisualRule>={};
  for(const [key,value] of Object.entries(input as Record<string,unknown>))output[key]=parseEdgeRule(value,`${label}.${key}`)??{};
  return output;
}

function parseEdgeRule(input:unknown,label:string):EdgeVisualRule|undefined {
  if(input===undefined)return undefined;
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error(`view.visuals.${label} must be an object`);
  const value=input as Record<string,unknown>;
  if(value.line!==undefined&&value.line!=='solid'&&value.line!=='dashed')throw Error(`view.visuals.${label}.line must be solid|dashed`);
  if(value.dynamic!==undefined&&!['none','pulse','paint'].includes(String(value.dynamic)))throw Error(`view.visuals.${label}.dynamic must be none|pulse|paint`);
  if(value.directed!==undefined&&typeof value.directed!=='boolean')throw Error(`view.visuals.${label}.directed must be boolean`);
  return {line:value.line as 'solid'|'dashed'|undefined,directed:value.directed as boolean|undefined,dynamic:value.dynamic as 'none'|'pulse'|'paint'|undefined,tone:STRING(value.tone)?value.tone:undefined};
}
