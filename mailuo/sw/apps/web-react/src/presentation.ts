import {resolvePresentation} from '../../../packages/presentation-engine/src/index.js';
import {visualTokens} from './spatial/visual-tokens.js';

/**
 * Frontend-side resolution of presentation policy values.
 *
 * The kernel contract (packages/presentation-engine) never knows about the app's colour tokens or
 * Chinese year formatting; those live here as the single rendering-side default table. When a pack
 * declares `presentation.toneColors`, configured tones win; otherwise the pre-contract defaults below
 * reproduce the exact previous colours.
 */
export * from '../../../packages/presentation-engine/src/index.js';

/** Legacy presentation used when code runs before a workspace is loaded and as the final fallback. */
export const legacyPresentation=resolvePresentation(undefined,undefined);

/** Layer names distinguish occurrences. The record or its styled heading can already give that name. */
export function withLayerName(heading:string,layer?:string,recordName=heading):string{
  const name=layer?.trim();
  if(!name||name===heading.trim()||name===recordName.trim())return heading;
  return heading?heading+' · '+name:name;
}

export function formatYearLabel(value:number|undefined):string{
  if(value===undefined||!Number.isFinite(value))return '';
  return value<0?`前 ${Math.abs(Math.round(value))}`:String(Math.round(value));
}

/** Resolve a colour token path (`edge.drilldown`) or a literal #hex value against the shared token table. */
export function resolveColorToken(spec:string):string|undefined{
  if(spec.startsWith('#'))return spec;
  let current:unknown=visualTokens.color;
  for(const part of spec.split('.')){
    if(typeof current!=='object'||current===null)return undefined;
    current=(current as Record<string,unknown>)[part];
  }
  return typeof current==='string'?current:undefined;
}

/** Pre-contract node tone colours (moved out of NodeField); aggregate/portal are renderer kinds, not pack tones. */
const LEGACY_NODE_TONE_COLORS:Record<string,string>={
  topic:visualTokens.color.node.topic,
  instrument:visualTokens.color.node.instrument,
  practice:visualTokens.color.node.practice,
  person:visualTokens.color.node.person,
  document:visualTokens.color.node.document,
  work:visualTokens.color.node.work,
  event:visualTokens.color.node.event,
  institution:visualTokens.color.node.institution,
  economic:visualTokens.color.node.economic,
  infrastructure:visualTokens.color.node.infrastructure,
  unknown:visualTokens.color.node.unknown,
  aggregate:visualTokens.color.warmFaint,
  portal:visualTokens.color.warmSoft,
};

/** Pre-contract edge tone colours (moved out of EdgeField). */
const LEGACY_EDGE_TONE_COLORS:Record<string,string>={
  correspondence:visualTokens.color.coolSoft,
  drilldown:visualTokens.color.edge.drilldown,
  dependency:visualTokens.color.warmFaint,
};

type ToneColorSource={toneColors?:Record<string,string>}|undefined;

export function resolveNodeToneColor(tone:string,presentation:ToneColorSource):string{
  const declared=presentation?.toneColors?.[tone];
  const configured=declared===undefined?undefined:resolveColorToken(declared);
  if(configured)return configured;
  const legacy=LEGACY_NODE_TONE_COLORS[tone];
  if(legacy)return legacy;
  const unknown=presentation?.toneColors?.unknown;
  const resolvedUnknown=unknown===undefined?undefined:resolveColorToken(unknown);
  return resolvedUnknown??LEGACY_NODE_TONE_COLORS.unknown!;
}

export function resolveEdgeToneColor(tone:string,presentation:ToneColorSource):string{
  const declared=presentation?.toneColors?.[tone];
  const configured=declared===undefined?undefined:resolveColorToken(declared);
  if(configured)return configured;
  return LEGACY_EDGE_TONE_COLORS[tone]??visualTokens.color.edge.base;
}
