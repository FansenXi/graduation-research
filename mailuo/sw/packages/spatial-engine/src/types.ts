import type {GraphProjection, ID, RecordEntity, RelationEntity, ViewDefinition} from '../../core-model/src/index.js';
import type {PresentationConfig} from '../../presentation-engine/src/index.js';

export type Vec3=[number,number,number];
export type NodeState='default'|'hover'|'selected'|'related'|'dimmed'|'pending'|'aggregate'|'expanding';
export type SpatialNodeKind='record'|'aggregate'|'portal'|'group';
/** Synthetic mid-scale group (专题与技术层). View policy only, never a historical record. */
export interface MesoGroupConfig {id:string;label:string;macroIds:ID[];memberIds?:ID[];offsetX?:number;offsetY?:number;}
export type EdgeState='default'|'active'|'context';

/** A cross-scale navigation anchor: view policy, never a historical assertion. */
export interface CrossScaleAnchor {
  recordId:ID;
  macroRecordId:ID;
  weight:number;
  mappingType:string;
  basis?:string;
}

export interface SpatialStrata {id:string;label?:string;types:string[];offsetY:number;/** Depth offset of this category sub-layer inside the detail layer. */offsetZ?:number;}
export interface SpatialLayer {id:string;label?:string;semanticLevel:string;depth:number;localScale:number;strata?:SpatialStrata[];/** World XY offset of the layer's local origin. */origin?:{x:number;y:number};}
export interface SpatialConfig {version:number;unitScale:number;layers:SpatialLayer[];groups?:MesoGroupConfig[];anchorEmphasis?:number;contextOpacity?:number;layerBands?:{mesoStart:number;mesoFull:number};}

export interface NodeVisualRule {shape?:'record'|'aggregate';tone?:string;size?:number;}
export type EdgeLine='solid'|'dashed';
export type EdgeDynamic='none'|'pulse'|'paint';
export interface EdgeVisualRule {line?:EdgeLine;directed?:boolean;dynamic?:EdgeDynamic;tone?:string;}
export interface SpatialVisuals {nodeTypes?:Record<string,NodeVisualRule>;relationTypes?:Record<string,EdgeVisualRule>;defaultNode?:NodeVisualRule;defaultEdge?:EdgeVisualRule;}

export interface SpatialNode {
  /** Non-semantic, display-local hierarchy. Never a relation/pick target. */
  topic?:{parentRenderId?:string;childCount:number;collapsed:boolean;foldedCount:number};
  renderId:string;
  entityId?:ID;
  kind:SpatialNodeKind;
  /** Final (expanded) position in world space. */
  position:Vec3;
  /** Collapsed origin used while expanding/collapsing; macro nodes equal position. */
  anchorPosition:Vec3;
  layerId:string;
  semanticLevel:number;
  visualType:string;
  state:NodeState;
  priority:number;
  anchorIds:ID[];
  /** 0..1 highlighting of macro navigation anchors while a detail layer is active. */
  emphasis:number;
  /** 0..1 coverage-like confidence hint derived from review status; not evidence strength. */
  reviewWeight:number;
  /** Layout-owned label side; the DOM label renderer must prefer it over its own heuristic. */
  labelPlacement?:'above'|'below'|'left'|'right';
}

export interface SpatialEdge {
  renderId:string;
  relationId:string;
  endpointRenderIds:string[];
  visualType:string;
  state:EdgeState;
  directed:boolean;
  line:EdgeLine;
  dynamic:EdgeDynamic;
  priority:number;
  /** Layout-owned caption position on this exact branch; absent on legacy edges. */
  edgeLabelPlacement?:{t:number;side:'above'|'below'};
}

export interface SpatialLayerState {id:string;label?:string;depth:number;weightTarget:number;semanticLevel:string;/** Author-derived world scale for this layer's local→world mapping. */localScale?:number;/** Author-derived world XY origin for this layer's local→world mapping. */origin?:{x:number;y:number};/** Author-derived world-space diagonal of this layer's content (0 for an empty layer). */worldExtent?:number;}
/** Visible vertical connector between stacked semantic layers (view-only guide). */
/** Vertical mapping guide. `requiresLayer` binds its visibility to the layer it is explaining, so a
 *  guide can never float in empty space while its target layer is hidden. */
export interface SpatialStem {id:string;from:Vec3;to:Vec3;tone:'anchor'|'layer';opacity:number;requiresLayer:'meso'|'research';
  /** Endpoints are resolved from the live frames so a guide always connects the rendered nodes. */
  fromRenderId?:string;toRenderId?:string;}

export interface SpatialProjection {
  nodes:SpatialNode[];
  edges:SpatialEdge[];
  focusIds:string[];
  transitionMap:Record<string,string>;
  level:string;
  semanticZoom?:number;
  layers:SpatialLayerState[];
  stems:SpatialStem[];
  /** Centroid of the research plane nodes, used as the dive camera target. */
  researchCenter:Vec3;
  /** Per-skeleton-anchor centroid of the detail nodes grouped under it (entry framing). */
  detailCenters:Record<string,Vec3>;
  /** Authored coordinates at the overview plane's world origin. */
  overviewOrigin?:{x:number;y:number};
  /** Active data-organization lineage (rendering hint; organization itself lives in pack data). */
  lineageId?:string;
  /** Depth to frame when a lineage is active; frontend must not hardcode domain depth. */
  focusDepth?:number;
}

/** Additional author identities survive the spatial conversion for hit testing. */
export interface AuthoredSpatialRecord extends SpatialNode {
  kind:'record';entityId:ID;viewId:string;nodeDisplayId:string;
}
export interface AuthoredSpatialHub extends SpatialNode {
  kind:'aggregate';viewId:string;displayId:string;relationId:ID;
  /** All members used for the stable centroid, including temporarily hidden nodes. */
  memberRenderIds:string[];
  visibleMemberRenderIds:string[];
}
export interface AuthoredSpatialEdge extends SpatialEdge {
  semanticId?:ID;
  visibleSemanticIds?:readonly ID[];
  viewId:string;layerId:string;displayId:string;branchId:string;role:string;participantId:ID;nodeDisplayId:string;
  partial?:{missing:{role:string;participantId:ID}[]};
}
export interface AuthoredSpatialProjection extends SpatialProjection {
  nodes:(AuthoredSpatialRecord|AuthoredSpatialHub)[];
  edges:AuthoredSpatialEdge[];
}

export interface SemanticTiers {granularityField:string;overviewTiers:string[];detailTiers:string[];}

export interface SpatialBuildInput {
  graph:GraphProjection;
  records:ReadonlyMap<ID,RecordEntity>;
  relations:readonly RelationEntity[];
  view:ViewDefinition;
  spatial:SpatialConfig;
  anchors:readonly CrossScaleAnchor[];
  visuals:SpatialVisuals;
  tiers:SemanticTiers;
  /** Resolved presentation contract; absent means "resolve from the view presentation / legacy defaults". */
  presentation?:PresentationConfig;
  level:string;
  focusIds:ID[];
  selectedId?:ID;
  semanticZoom:number;
}

export interface Bounds3 {min:Vec3;max:Vec3;center:Vec3;radius:number;}

export interface NavigationContext {
  activeViewId:string;
  focusRecordIds:ID[];
  cameraPosition:Vec3;
  cameraTarget:Vec3;
  navigationHistory:string[];
  scale:number;
}

export interface ScaleProjectionResult {
  targetViewId:string;
  projectedFocus:Vec3;
  emphasizedRecordIds:ID[];
  transitions:{recordId:ID;from:Vec3;to:Vec3}[];
  reason:string;
}

export interface MacroCandidate {
  macroRecordId:ID;
  score:number;
  anchorCount:number;
}

export interface RemapOptions {
  /** Minimum score ratio the new winner must beat the current macro target by. */
  switchMargin?:number;
  /** Two macro candidates within this ratio are shown together with a midpoint camera. */
  midpointRatio?:number;
  /** Minimum spacing between remap evaluations. */
  minIntervalMs?:number;
  /** True to force the entry macro instead of a mapped target (explicit return). */
  explicit?:boolean;
}
