/** Public workflow names and the matching methods on the project authority. */
const plans = {
  copy: 'Copy',
  cut: 'Cut',
  deletion: 'Deletion',
  participants: 'Participants',
  'layer-creation': 'LayerCreation',
  'instance-import': 'InstanceImport',
  'live-style': 'LiveStyle',
  context: 'Context',
  'canvas-link': 'CanvasLink',
  'relation-reference': 'RelationReference',
  fusion: 'Fusion',
};

export const planKinds = Object.freeze(Object.keys(plans));
export const projectPostOperations = Object.freeze({
  preview: 'preview',
  commit: 'commit',
  'mark-cut': 'markCut',
  ...Object.fromEntries(Object.entries(plans).flatMap(([kind, method]) => [
    ['preview-' + kind, 'preview' + method], ['commit-' + kind, 'commit' + method],
  ])),
});
