/**
 * Visual tokens for the 3D knowledge space. Colours and sizes are shared by WebGL materials,
 * DOM labels and the surrounding workspace; do not scatter literals in components.
 */
export const visualTokens={
  color:{
    background:'#05070a',
    terrace:{floor:'#2b485a',line:'#90b4c7'},
    backgroundLift:'#141414',
    ink:'#f4f4f4',
    inkMuted:'#c9c9c9',
    inkFaint:'#9a9a9a',
    grid:'#2c2c2c',
    warm:'#ffffff',
    warmSoft:'#d8d8d8',
    warmFaint:'#9c9c9c',
    cool:'#e6e6e6',
    coolSoft:'#b8b8b8',
    node:{
      topic:'#d6d6d6',
      instrument:'#c9c9c9',
      practice:'#c2c2c2',
      person:'#d2d2d2',
      document:'#c4c4c4',
      work:'#cecece',
      event:'#e2e2e2',
      institution:'#bdbdbd',
      economic:'#c6c6c6',
      infrastructure:'#cccccc',
      unknown:'#bcbcbc',
      group:'#eeeeee',
    },
    edge:{
      base:'#e8e8e8',
      context:'#9e9e9e',
      active:'#ffffff',
      pending:'#c2c2c2',
      drilldown:'#d8d8d8',
    },
    /** Cross-layer reading thread: vivid cyan-to-azure, clearly apart from the pale relation lines. */
    reading:{
      near:'#8ae8ff',
      far:'#3a7bff',
    },
    layer:{
      overview:'#e0e0e0',
      research:'#ffffff',
    },
    state:{
      selected:'#ffffff',
      related:'#d2d2d2',
      dimmed:'#8a8a8a',
      pending:'#b0b0b0',
      hover:'#ffffff',
    },
  },
  opacity:{
    overview:1,
    context:0.3,
    edge:0.5,
    edgeContext:0.18,
    edgeActive:0.9,
    label:0.92,
    labelMuted:0.5,
    nodeFadeMin:0.08,
    readingLink:1,
  },
  size:{
    nodeBase:0.24,
    nodeBasePx:7,
    nodeSelectedPx:9.5,
    subjectRingPx:15,
    previousRingPx:12,
    nodeHoverPx:7,
    nodeAggregatePx:3.6,
    nodePortalPx:6.5,
    nodeSelected:0.33,
    nodeHover:0.3,
    nodeAggregate:0.17,
    nodePortal:0.26,
    lineBase:0.012,
    lineActive:0.02,
    labelGapPx:7,
    labelLinePx:12,
  },
  typography:{
    family:'Inter, ui-sans-serif, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
    labelPx:11,
    labelSelectedPx:13,
    labelDetailPx:9.5,
    hudPx:11,
    panelPx:12,
  },
  depth:{
    dofFocusRange:5.5,
    dofBokehScale:1.3,
    near:0.1,
    far:600,
    fogNear:40,
    fogFar:150,
  },
  motion:{},
} as const;

export type VisualTokens=typeof visualTokens;

/** Single font contract shared by authored relation measurement and rendered DOM labels. */
export const authoredRelationLabelFont=`${visualTokens.typography.labelPx}px ${visualTokens.typography.family}`;

export function cssVariables():Record<string,string>{
  return {
    '--spatial-bg':visualTokens.color.background,
    '--spatial-bg-lift':visualTokens.color.backgroundLift,
    '--spatial-ink':visualTokens.color.ink,
    '--spatial-ink-muted':visualTokens.color.inkMuted,
    '--spatial-ink-faint':visualTokens.color.inkFaint,
    '--spatial-warm':visualTokens.color.warm,
    '--spatial-warm-soft':visualTokens.color.warmSoft,
    '--spatial-cool':visualTokens.color.cool,
    '--spatial-edge':visualTokens.color.edge.base,
    '--spatial-label-px':`${visualTokens.typography.labelPx}px`,
    '--spatial-label-detail-px':`${visualTokens.typography.labelDetailPx}px`,
  };
}
