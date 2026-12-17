/** Public workflow names and the matching methods on the project authority. */
const plans = {
  copy: 'Copy',
  cut: 'Cut',
  deletion: 'Deletion',
  participants: 'Participants',
  'canvas-node': 'CanvasNode',
  'layer-action': 'LayerAction',
  'record-creation': 'RecordCreation',
  'relation-creation': 'RelationCreation',
  'position-offset': 'PositionOffset',
  'display-move': 'DisplayMove',
  'schema-migration': 'SchemaMigration',
  'instance-import': 'InstanceImport',
  'live-style': 'LiveStyle',
  context: 'Context',
  'field-intent': 'FieldIntent',
  'source-authoring': 'SourceAuthoring',
  'canvas-link': 'CanvasLink',
  'relation-reference': 'RelationReference',
  fusion: 'Fusion',
};

export const planKinds = Object.freeze(Object.keys(plans));
const receiptAliases = {copy:'copy-selection-intent',cut:'cut-paste-intent',participants:'relation-participants-intent','field-intent':'field-intent'};
export const plannedReceiptKinds = Object.freeze({
  ...Object.fromEntries(planKinds.map(kind=>[kind,receiptAliases[kind]??`${kind}-intent`])),
  canvas:'canvas-link-intent',
  'change-set':'change-set-intent',
});
export const projectPostOperations = Object.freeze({
  preview: 'preview',
  commit: 'commit',
  'mark-cut': 'markCut',
  'commit-layer-visibility': 'commitLayerVisibility',
  'preview-view-action': 'previewViewAction',
  'preview-initial-layer': 'previewInitialLayer',
  'schema-impact': 'schemaImpact',
  'relation-context':'relationContext',
  'preview-change-set':'previewChangeSet',
  'commit-change-set':'commitChangeSet',
  'relation-candidates': 'relationCandidates',
  ...Object.fromEntries(Object.entries(plans).flatMap(([kind, method]) => [
    ['preview-' + kind, 'preview' + method], ['commit-' + kind, 'commit' + method],
  ])),
});
