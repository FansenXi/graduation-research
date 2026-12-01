import {
  applyAuthoredNodeRuleEdit,
  applyAuthoredStyleEdit,
  inspectAuthoredDisplay,
  inspectAuthoredStyles,
} from '../../view-engine/src/index.js';
import type { AuthoredLabelStage, DomainSchema, GraphSnapshot, ViewDefinition } from '../../core-model/src/index.js';
import type {
  ViewNodeRuleRemoveOperation,
  ViewNodeRuleSetOperation,
  ViewStyleClearOperation,
  ViewStyleSetOperation,
} from './index.js';
import { sameValue } from './value-equality.js';
import { inheritedNodeProperty, nodeOverride } from '../../presentation-engine/src/node-style-inheritance.js';

/** A concrete style operation captured when the author accepts the input. */
export type LiveStyleOperation =
  | ViewStyleSetOperation
  | ViewStyleClearOperation
  | ViewNodeRuleSetOperation
  | ViewNodeRuleRemoveOperation;
export type LiveStyleAnchor =
  | { kind: 'node'; nodeDisplayId: string }
  | { kind: 'edge'; displayId: string; branchId?: string };
export function liveStyleKey(operation: LiveStyleOperation): string {
  return JSON.stringify(
    operation.type === 'view.style.rule.set' || operation.type === 'view.style.rule.remove'
      ? [operation.viewId, 'node', 'rule', operation.ruleId]
      : [operation.viewId, operation.kind ?? 'edge', operation.target, operation.property],
  );
}
export function applyLiveStyle(view: ViewDefinition, operation: LiveStyleOperation): ViewDefinition {
  if (view.id !== operation.viewId) throw Error('样式所在视图已变化，请保留输入。');
  if (operation.type === 'view.style.rule.set' || operation.type === 'view.style.rule.remove')
    return {
      ...view,
      authoredStyles: applyAuthoredNodeRuleEdit(
        view,
        operation.type === 'view.style.rule.set'
          ? { action: 'set', ruleId: operation.ruleId, priority: operation.priority, match: operation.match }
          : { action: 'remove', ruleId: operation.ruleId },
      ),
    };
  return {
    ...view,
    authoredStyles: applyAuthoredStyleEdit(view, {
      kind: operation.kind,
      target: operation.target,
      property: operation.property,
      ...(operation.type === 'view.style.clear' ? { clear: true } : { value: operation.value }),
    }),
  };
}
export function desiredLiveStyle(baseline: unknown, operation: LiveStyleOperation): unknown {
  const base = object(baseline);
  if (!base) throw Error('样式输入基线无法核对。');
  if (operation.type === 'view.style.rule.remove') return { identity: base.identity, present: false };
  if (operation.type === 'view.style.rule.set')
    return {
      identity: base.identity,
      present: true,
      value: { priority: operation.priority, match: structuredClone(operation.match) },
    };
  return operation.type === 'view.style.clear'
    ? { identity: base.identity, present: false }
    : { identity: base.identity, present: true, value: structuredClone(operation.value) };
}
type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectValue) : undefined;
const items = (value: unknown): ObjectValue[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const v = object(item);
        return v ? [v] : [];
      })
    : [];
const find = (value: unknown, key: string, id: unknown) => items(value).find((item) => item[key] === id);

function mergeLabelValue(base: unknown, desired: unknown, current: unknown): unknown {
  if (sameValue(base, desired)) return structuredClone(current);
  if (sameValue(base, current) || sameValue(desired, current)) return structuredClone(desired);
  if (Array.isArray(base) && Array.isArray(desired) && Array.isArray(current)) {
    const keys = (values: unknown[]) =>
      values.every((item) => typeof object(item)?.fieldId === 'string')
        ? values.map((item) => object(item)!.fieldId as string)
        : undefined;
    const a = keys(base),
      b = keys(desired),
      c = keys(current);
    if (a && b && c && new Set(a).size === a.length && new Set(b).size === b.length && new Set(c).size === c.length) {
      const maps = [base, desired, current].map(
        (values, index) => new Map([a, b, c][index]!.map((id, at) => [id, values[at]])),
      );
      const values = new Map<string, unknown>();
      for (const id of new Set([...a, ...b, ...c])) {
        const value = mergeLabelValue(maps[0]!.get(id), maps[1]!.get(id), maps[2]!.get(id));
        if (value !== undefined) values.set(id, value);
      }
      const original = a.filter((id) => values.has(id)),
        originalIds = new Set(original),
        left = b.filter((id) => originalIds.has(id)),
        right = c.filter((id) => originalIds.has(id));
      const leftChanged = !sameValue(original, left),
        rightChanged = !sameValue(original, right);
      if (leftChanged && rightChanged && !sameValue(left, right))
        throw Error('标签字段顺序存在冲突，请保留输入并检查。');
      const edges = new Map([...values.keys()].map((id) => [id, new Set<string>()]));
      for (const [sequence, ignoreUnchanged] of [
        [b, !leftChanged && rightChanged],
        [c, !rightChanged && leftChanged],
      ] as const) {
        const ids = sequence.filter((id) => values.has(id));
        for (let i = 1; i < ids.length; i++) {
          const previous = ids[i - 1]!,
            next = ids[i]!;
          if (!(ignoreUnchanged && originalIds.has(previous) && originalIds.has(next)))
            edges.get(previous)!.add(next);
        }
      }
      const result: unknown[] = [];
      while (edges.size) {
        const ready = [...edges.keys()].filter((id) => ![...edges.values()].some((next) => next.has(id)));
        if (ready.length !== 1) throw Error('标签字段顺序存在冲突，请保留输入并检查。');
        const id = ready[0]!;
        result.push(values.get(id));
        edges.delete(id);
      }
      return result;
    }
  }
  const a = object(base),
    b = object(desired),
    c = object(current);
  if (a && b && c) {
    const result: ObjectValue = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(c)])) {
      const value = mergeLabelValue(
        Object.hasOwn(a, key) ? a[key] : undefined,
        Object.hasOwn(b, key) ? b[key] : undefined,
        Object.hasOwn(c, key) ? c[key] : undefined,
      );
      if (value !== undefined)
        Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true });
    }
    return result;
  }
  throw Error('样式目标已被修改，请保留输入并检查冲突。');
}

/** Rebase one structured label input without replacing independent label fields. */
export function mergeLiveStyle(
  operation: LiveStyleOperation,
  before: unknown,
  actual: unknown,
  effectiveBefore?: unknown,
): LiveStyleOperation {
  const a = object(before),
    b = object(actual);
  if (!a || !b || !sameValue(a.identity, b.identity)) throw Error('样式目标已被修改，请保留输入并检查冲突。');
  if (sameValue(before, actual) || sameValue(actual, desiredLiveStyle(before, operation))) return operation;
  if (
    operation.type === 'view.style.set' &&
    operation.kind === 'node' &&
    operation.property.startsWith('labels.') &&
    (a.present === true || effectiveBefore !== undefined)
  ) {
    const current = object(b.present === true ? b.value : b.inherited),
      base = object(effectiveBefore ?? a.value),
      desired = object(operation.value);
    if (!base || !current || !desired) throw Error('样式目标已被修改，请保留输入并检查冲突。');
    const normalized = (value: ObjectValue) => ({
      ...value,
      fields: value.fields ?? [],
      separator: value.separator ?? ' · ',
    });
    const old = normalized(base),
      next = normalized(desired),
      now = normalized(current),
      merged = object(mergeLabelValue(old, next, now));
    if (!merged) throw Error('样式目标无法核对，请保留输入。');
    if (!Object.hasOwn(current, 'separator') && sameValue(old.separator, next.separator)) delete merged.separator;
    return { ...operation, value: merged };
  }
  throw Error('样式目标已被修改，请保留输入并检查冲突。');
}

/**
 * Capture only the selected property and identities on which it depends.  A
 * missing local property differs from a local value equal to the inherited one.
 * The operation itself is subsequently validated by the normal view planner.
 */
export function inspectLiveStyle(
  raw: Readonly<ObjectValue>,
  operation: LiveStyleOperation,
  anchor?: LiveStyleAnchor,
): unknown {
  const view = find(raw.views, 'id', operation.viewId) as unknown as ViewDefinition | undefined;
  if (!view) throw Error('样式所在视图已不存在，请保留输入。');
  const styles = inspectAuthoredStyles(view),
    display = inspectAuthoredDisplay(view);
  if (styles.status === 'occupied' || display.status === 'occupied')
    throw Error('样式或显示被未知扩展占用，请保留输入。');
  const authored = display.status === 'authored' ? display.config : undefined;
  const section = styles.status === 'authored' ? object(styles.config[operation.kind ?? 'edge']) : undefined;
  const schema = object(raw.schema),
    anchorIdentity = (() => {
      if (!anchor) return undefined;
      if (anchor.kind === 'node') {
        const node = authored?.nodeDisplays.find((item) => item.id === anchor.nodeDisplayId),
          record = node && find(raw.records, 'id', node.entityId);
        if (!node || !record) throw Error('原节点显示或对象已不存在，请保留输入。');
        const type = find(schema?.recordTypes, 'id', record.typeId);
        if (schema && !type) throw Error('原节点类型已不存在，请保留输入。');
        const fields =
          operation.type === 'view.style.set' && operation.kind === 'node' && operation.property.startsWith('labels.')
            ? items(object(operation.value)?.fields).map((item) => item.fieldId)
            : [];
        const definitions = fields.map((id) => {
          const field = find(type?.fields, 'id', id);
          if (!field) return { id, missing: true };
          const copy = structuredClone(field);
          delete copy.label;
          delete copy.presentation;
          return copy;
        });
        return {
          kind: 'node',
          nodeDisplayId: node.id,
          recordId: node.entityId,
          layerId: node.layerId,
          typeId: record.typeId,
          definitions,
        };
      }
      const line = authored?.relationDisplays.find((item) => item.id === anchor.displayId),
        relation = line && find(raw.relations, 'id', line.relationId),
        branch = anchor.branchId && line?.branches.find((item) => item.id === anchor.branchId);
      if (!line || !relation || (anchor.branchId && !branch)) throw Error('原关系显示或分支已不存在，请保留输入。');
      const type = find(schema?.relationTypes, 'id', relation.typeId);
      if (schema && !type) throw Error('原关系类型已不存在，请保留输入。');
      const roles = object(type?.roles),
        roleDefinitions =
          roles &&
          Object.fromEntries(
            Object.entries(roles).map(([key, value]) => {
              const definition = structuredClone(object(value) ?? {});
              delete definition.label;
              return [key, definition];
            }),
          );
      const fieldId =
        operation.type === 'view.style.set' && operation.property === 'widthPx'
          ? object(operation.value)?.fieldId
          : undefined;
      const field = fieldId === undefined ? undefined : find(type?.fields, 'id', fieldId),
        definition = field && structuredClone(field);
      if (definition) {
        delete definition.label;
        delete definition.presentation;
      }
      return {
        kind: 'edge',
        displayId: line.id,
        relationId: line.relationId,
        layerId: line.layerId,
        branchId: anchor.branchId ?? null,
        branch: branch ?? null,
        typeId: relation.typeId,
        roles: relation.roles,
        roleDefinitions: roleDefinitions ?? null,
        ...(fieldId === undefined ? {} : { field: definition ?? { id: fieldId, missing: true } }),
      };
    })();
  if (operation.type === 'view.style.rule.set' || operation.type === 'view.style.rule.remove') {
    const rule = find(section?.rules, 'id', operation.ruleId);
    const match = operation.type === 'view.style.rule.set' ? operation.match : object(rule?.match),
      typeId = match?.typeId,
      fieldId = object(match?.field)?.fieldId;
    const type = typeId === undefined ? undefined : find(schema?.recordTypes, 'id', typeId),
      field = fieldId === undefined ? undefined : find(type?.fields, 'id', fieldId),
      definition = field && structuredClone(field);
    if (definition) {
      delete definition.label;
      delete definition.presentation;
    }
    return {
      identity: {
        viewId: operation.viewId,
        kind: 'node',
        ruleId: operation.ruleId,
        ...(anchorIdentity ? { anchor: anchorIdentity } : {}),
        ...(typeId === undefined ? {} : { typeExists: !!type }),
        ...(fieldId === undefined ? {} : { field: definition ?? { id: fieldId, missing: true } }),
      },
      present: !!rule,
      ...(rule
        ? {
            value:
              operation.type === 'view.style.rule.remove'
                ? structuredClone(rule)
                : { priority: rule.priority, match: structuredClone(rule.match) },
          }
        : {}),
    };
  }
  const target = operation.target,
    kind = operation.kind ?? 'edge';
  let container: ObjectValue | undefined,
    identity: unknown = { scope: target.scope };
  if (target.scope === 'view') container = object(section?.defaults);
  else if (target.scope === 'layer') {
    const layer = authored?.layers.find((item) => item.id === target.layerId);
    if (!layer) throw Error('样式图层已不存在，请保留输入。');
    identity = { scope: target.scope, layerId: layer.id };
    container = object(find(section?.layers, 'layerId', target.layerId)?.style);
  } else if (target.scope === 'rule') {
    const rule = find(section?.rules, 'id', target.ruleId);
    if (!rule) throw Error('样式规则已不存在，请保留输入。');
    identity = { scope: target.scope, ruleId: rule.id, priority: rule.priority, match: structuredClone(rule.match) };
    container = object(rule.style);
  } else if (target.scope === 'node-display') {
    const node = authored?.nodeDisplays.find((item) => item.id === target.nodeDisplayId),
      record = node && find(raw.records, 'id', node.entityId);
    if (!node || !record) throw Error('节点显示或对象已不存在，请保留输入。');
    identity = {
      scope: target.scope,
      nodeDisplayId: node.id,
      recordId: node.entityId,
      layerId: node.layerId,
      typeId: record.typeId,
    };
    container = object(find(section?.displays, 'nodeDisplayId', node.id)?.style);
  } else {
    const relationDisplay = authored?.relationDisplays.find((item) => item.id === target.displayId),
      relation = relationDisplay && find(raw.relations, 'id', relationDisplay.relationId);
    if (!relationDisplay || !relation) throw Error('关系显示或关系已不存在，请保留输入。');
    const branch =
      target.scope === 'branch' ? relationDisplay.branches.find((item) => item.id === target.branchId) : undefined;
    if (target.scope === 'branch' && !branch) throw Error('关系分支已不存在，请保留输入。');
    identity = {
      scope: target.scope,
      displayId: relationDisplay.id,
      layerId: relationDisplay.layerId,
      relationId: relationDisplay.relationId,
      typeId: relation.typeId,
      roles: structuredClone(relation.roles),
      ...(branch ? { branch: structuredClone(branch) } : {}),
    };
    const entry = find(section?.displays, 'displayId', relationDisplay.id);
    container = object(
      target.scope === 'branch' ? find(entry?.branches, 'branchId', target.branchId)?.style : entry?.style,
    );
  }
  const parts = operation.property.split('.');
  let holder = container;
  for (const part of parts.slice(0, -1)) holder = object(holder?.[part]);
  const key = parts.at(-1)!,
    present = !!holder && Object.hasOwn(holder, key);
  let inherited: unknown;
  if (
    !present &&
    operation.type === 'view.style.set' &&
    kind === 'node' &&
    operation.property.startsWith('labels.') &&
    anchor?.kind === 'node'
  ) {
    const graph = {
      records: new Map(items(raw.records).map((record) => [record.id, record])),
      relations: new Map(items(raw.relations).map((relation) => [relation.id, relation])),
      sources: new Map(),
      revision: 0,
    } as unknown as GraphSnapshot;
    const property = operation.property as `labels.${AuthoredLabelStage}`;
    const lower = inheritedNodeProperty(
      view,
      graph,
      raw.schema as unknown as DomainSchema,
      anchor.nodeDisplayId,
      target,
      property,
    );
    if (!lower) throw Error('继承的节点样式无法核对，请保留输入。');
    const source = lower?.label?.sourceStage,
      lookup = source ? (`labels.${source}` as const) : property;
    inherited = structuredClone(nodeOverride(lower?.style ?? {}, lookup) ?? { fields: [] });
  }
  return {
    identity: {
      ...(identity as ObjectValue),
      viewId: operation.viewId,
      kind,
      ...(anchorIdentity ? { anchor: anchorIdentity } : {}),
    },
    present,
    ...(present ? { value: structuredClone(holder![key]) } : {}),
    ...(inherited === undefined ? {} : { inherited }),
  };
}

export interface LiveStyleIntent {
  operation: LiveStyleOperation;
  anchor: LiveStyleAnchor;
  before: unknown;
  effectiveBefore?: unknown;
}

/** Reconcile the author's property with authoritative data. The caller publishes
 * the returned operations together with its revision and history checks. */
export function planLiveStyle(
  workspace: Readonly<ObjectValue>,
  intent: LiveStyleIntent,
): {
  operations: LiveStyleOperation[];
  unchanged: boolean;
} {
  const { operation, anchor, before, effectiveBefore } = intent;
  if (
    !['view.style.set', 'view.style.clear', 'view.style.rule.set', 'view.style.rule.remove'].includes(operation.type)
  )
    throw Error('不支持的样式操作。');
  if ((operation.kind ?? 'edge') !== anchor.kind) throw Error('样式作用范围与选中显示不符。');
  if ('target' in operation) {
    const target = operation.target;
    if (target.scope === 'node-display' && (anchor.kind !== 'node' || target.nodeDisplayId !== anchor.nodeDisplayId))
      throw Error('节点样式目标与选中显示不符。');
    if ((target.scope === 'display' || target.scope === 'branch') &&
        (anchor.kind !== 'edge' || target.displayId !== anchor.displayId ||
         (target.scope === 'branch' && target.branchId !== anchor.branchId)))
      throw Error('连线样式目标与选中显示不符。');
  }
  const actual = inspectLiveStyle(workspace, operation, anchor);
  const merged = mergeLiveStyle(operation, before, actual, effectiveBefore);
  const unchanged = sameValue(actual, desiredLiveStyle(actual, merged));
  return { operations: unchanged ? [] : [merged], unchanged };
}
