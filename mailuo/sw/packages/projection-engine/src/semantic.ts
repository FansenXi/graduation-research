import type {ProjectionPlugin,GraphProjection,ID,RecordEntity,RelationEntity,ProjectionContext,ProjectedNode,ProjectedEdge} from '../../core-model/src/index.js';

export interface SemanticRule {
  id:string;
  /** Optional display label for the UI. Levels remain view policy, not historical identity. */
  label?:string;
  enterZoom:number;
  exitZoom:number;
  allowedTiers:string[];
}
export interface SemanticConfig {
  /** Granularity field; presentation `fieldRoles.tier` is the fallback when omitted. */
  granularityField?:string;
  overviewTiers:string[];
  rules:SemanticRule[];
  portalLinks:Record<string,ID[]>;
  /** At detail levels, reveal records whose value in this field matches a focused record (for example a research domain). */
  detailScopeField?:string;
  /** Display field roles from the presentation contract (tier/scope fallbacks only here). */
  fieldRoles?:{tier?:string;scope?:string};
  detailBundles?:{id:string;label:string;macroIds:ID[];memberIds:ID[]}[];
}
/** Semantic config after presentation fallbacks are applied; granularity is always concrete. */
export type ResolvedSemanticConfig=SemanticConfig&{granularityField:string;detailScopeField?:string};

/** A view policy, never part of a historical record's identity or asserted causal links. */
export class SemanticProjector implements ProjectionPlugin {
  readonly id='core.semantic-lod';
  readonly config:ResolvedSemanticConfig;
  private level=0;
  private activeBundle:NonNullable<SemanticConfig['detailBundles']>[number]|undefined;
  constructor(config:SemanticConfig){
    if(config.fieldRoles!==undefined&&(typeof config.fieldRoles!=='object'||config.fieldRoles===null))throw Error('semantic fieldRoles must be an object');
    const granularityField=config.granularityField??config.fieldRoles?.tier;
    const detailScopeField=config.detailScopeField??config.fieldRoles?.scope;
    if(!granularityField||!config.overviewTiers?.length||!config.rules.length)throw Error('semantic configuration requires granularity field, overview tiers and rules');
    if(detailScopeField!==undefined&&(typeof detailScopeField!=='string'||!detailScopeField))throw Error('detail scope field must be a non-empty string');
    if(config.rules[0]!.enterZoom>0)throw Error('initial semantic level must support zoom zero');
    let previous=-Infinity;
    const ids=new Set<string>();
    for(let i=0;i<config.rules.length;i++){
      const r=config.rules[i]!;
      if(!r.id||ids.has(r.id)||!Number.isFinite(r.enterZoom)||!Number.isFinite(r.exitZoom)||r.enterZoom<previous||r.exitZoom>r.enterZoom||!r.allowedTiers.length)throw Error(`invalid semantic rule ${r.id}`);
      if(r.label!==undefined&&(typeof r.label!=='string'||!r.label))throw Error(`invalid semantic rule label ${r.id}`);
      if(i>0&&r.exitZoom<config.rules[i-1]!.enterZoom)throw Error('semantic exit threshold overlaps previous level');
      ids.add(r.id);previous=r.enterZoom;
    }
    this.config={...config,granularityField,detailScopeField:detailScopeField||undefined};
  }
  get activeLevel(){return this.config.rules[this.level]!.id;}
  reset(){this.level=0;this.activeBundle=undefined;}
  project(records:ReadonlyMap<ID,RecordEntity>,relations:readonly RelationEntity[],ctx:ProjectionContext):GraphProjection {
    if(!Number.isFinite(ctx.zoom)||ctx.zoom<0)throw Error('invalid zoom');
    while(this.level+1<this.config.rules.length&&ctx.zoom>=this.config.rules[this.level+1]!.enterZoom)this.level++;
    while(this.level>0&&ctx.zoom<this.config.rules[this.level]!.exitZoom)this.level--;
    const rule=this.config.rules[this.level]!,focus=new Set(ctx.focusIds),expanded=new Set(ctx.expandedIds);
    const bundles=this.config.detailBundles;
    const bundleMatches=(bundle:NonNullable<typeof bundles>[number])=>
      ctx.focusIds.some(id=>bundle.memberIds.includes(id)||bundle.macroIds.includes(id));
    this.activeBundle=bundles?.find(bundle=>focus.has('group:'+bundle.id))
      ?? (this.activeBundle&&this.level>0&&bundleMatches(this.activeBundle)?this.activeBundle:undefined)
      ?? bundles?.find(bundle=>ctx.focusIds.includes(bundle.macroIds[0]!))
      ?? bundles?.find(bundleMatches);
    const bundleMembers=new Set(this.activeBundle?.memberIds);
    const nearby=new Set<ID>([...focus,...expanded]);
    for(const relation of relations){const ids=Object.values(relation.roles).flat();if(ids.some(id=>focus.has(id)||expanded.has(id)))ids.forEach(id=>nearby.add(id));}
    for(const id of [...focus,...expanded])for(const child of this.config.portalLinks[id]??[])nearby.add(child);
    // Detail scope: at a detail level a focused object opens every detail record sharing its scope
    // (for example the telescope's optics domain). It never affects the overview level.
    const scopeField=this.config.detailScopeField,scopeValues=new Set<string>();
    if(this.level>0&&scopeField){
      for(const id of focus){const value=records.get(id)?.fields[scopeField];if(typeof value==='string'&&value)scopeValues.add(value);}
    }
    const shown=new Set<ID>();
    for(const [id,r] of records){
      const tier=r.fields[this.config.granularityField];
      if(typeof tier!=='string')continue;
      if(!rule.allowedTiers.includes(tier))continue;
      const scopeMatch=scopeValues.size>0&&typeof scopeField==='string'&&typeof r.fields[scopeField]==='string'&&scopeValues.has(r.fields[scopeField] as string);
      if(this.config.overviewTiers.includes(tier)||(bundles?bundleMembers.has(id):nearby.has(id)||scopeMatch))shown.add(id);
    }
    for(const id of focus)if(records.has(id)&&(!bundles||this.level>0))shown.add(id);
    const nodes:ProjectedNode[]=[...shown].map(id=>({renderId:`record:${id}`,entityId:id,kind:'record'}));
    for(const [parent,children] of Object.entries(this.config.portalLinks))if(shown.has(parent)&&children.some(id=>records.has(id)&&!shown.has(id)))nodes.push({renderId:`portal:${parent}`,kind:'portal',memberIds:children.filter(id=>records.has(id))});
    const edges:ProjectedEdge[]=[];
    for(const relation of relations){
      const participants=[...new Set(Object.values(relation.roles).flat().filter(id=>shown.has(id)))];
      if(participants.length<2)continue;
      if(participants.length===2)edges.push({renderId:`relation:${relation.id}`,relationId:relation.id,source:`record:${participants[0]}`,target:`record:${participants[1]}`});
      else {
        const hub=`relation-hub:${relation.id}`;
        nodes.push({renderId:hub,kind:'aggregate',memberIds:participants});
        for(const id of participants)edges.push({renderId:`relation-spoke:${relation.id}:${id}`,relationId:relation.id,source:hub,target:`record:${id}`});
      }
    }
    return {nodes,edges,hiddenCount:records.size-shown.size,level:rule.id};
  }
}
