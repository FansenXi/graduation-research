import type {
  AuthoredLabelStage,
  AuthoredNodeStyle,
  DomainSchema,
  ViewDefinition,
} from '../../core-model/src/index.js';
import {
  inspectAuthoredStyles,
  type AuthoredDisplayGraph,
  type AuthoredStyleEditTarget,
} from '../../view-engine/src/index.js';
import { prepareAuthoredStyles, type NodeStyleProperty, type NodeStyleResolution } from './authored-styles.js';

export function nodeOverride(style: AuthoredNodeStyle, property: NodeStyleProperty): unknown {
  return property.startsWith('labels.')
    ? style.labels?.[property.slice(7) as AuthoredLabelStage]
    : style[property as 'shape' | 'fill' | 'stroke'];
}
function lowerView(
  view: ViewDefinition,
  target: AuthoredStyleEditTarget,
  property: NodeStyleProperty,
): ViewDefinition {
  const copy = structuredClone(view),
    inspection = inspectAuthoredStyles(copy);
  if (inspection.status !== 'authored') return copy;
  const config = inspection.config,
    node = config.node;
  const drop = (style: AuthoredNodeStyle | undefined) => {
    if (!style) return;
    if (property.startsWith('labels.')) {
      if (style.labels) delete style.labels[property.slice(7) as AuthoredLabelStage];
    } else delete style[property as 'shape' | 'fill' | 'stroke'];
  };
  const scope = target.scope;
  if (scope === 'view') drop(node?.defaults);
  if (scope === 'view' || scope === 'layer')
    for (const layer of node?.layers ?? [])
      if (scope === 'view' || layer.layerId === target.layerId) drop(layer.style);
  if (scope === 'view' || scope === 'layer' || scope === 'rule') {
    const ordered = (node?.rules ?? [])
      .map((rule, index) => ({ rule, index }))
      .sort((a, b) => a.rule.priority - b.rule.priority || a.index - b.index);
    const index = scope === 'rule' ? ordered.findIndex((item) => item.rule.id === target.ruleId) : -1;
    for (let i = 0; i < ordered.length; i++) if (scope !== 'rule' || i >= index) drop(ordered[i]!.rule.style);
  }
  if (scope === 'view' || scope === 'layer' || scope === 'rule' || scope === 'node-display')
    for (const item of node?.displays ?? [])
      if (scope !== 'node-display' || item.nodeDisplayId === target.nodeDisplayId) drop(item.style);
  copy.authoredStyles = config;
  return copy;
}

export function inheritedNodeProperty(
  view: ViewDefinition,
  graph: AuthoredDisplayGraph,
  schema: DomainSchema,
  nodeDisplayId: string,
  target: AuthoredStyleEditTarget,
  property: NodeStyleProperty,
): Extract<NodeStyleResolution, { status: 'resolved' }> | undefined {
  const inspection = inspectAuthoredStyles(view);
  const preparedView =
    inspection.status === 'absent'
      ? { ...view, authoredStyles: { format: 'mailuo-authored-styles' as const, version: 1 as const } }
      : view;
  const lower = prepareAuthoredStyles(lowerView(preparedView, target, property), graph, { schema });
  const stage = property.startsWith('labels.') ? (property.slice(7) as AuthoredLabelStage) : 'overview';
  const result = lower.status === 'ready' ? lower.resolveNode({ nodeDisplayId, stage }) : undefined;
  return result?.status === 'resolved' ? result : undefined;
}
