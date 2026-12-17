import {z} from 'zod/v4';

const identity = z.string().regex(/\S/);
const newId = z.string().regex(/^(?!__proto__$)[\s\S]*\S[\s\S]*$/);
const layerId = identity.describe('已有图层 ID，见 project_layer_targets 的 views[].layers[].id。');
const displayId = identity.describe('同一视图中的具体节点显示 ID，见 project_layer_targets 的 views[].nodeDisplays[].id，也可引用本批较早创建的显示。');
export const nodeAddition = z.strictObject({
    type: z.literal('node-display.add'),
    id: newId.describe('本次新建的节点显示 ID，由调用者给出，在此视图内的节点显示中唯一。'),
    layerId,
    recordId: identity.describe('已有共享对象的 ID，见 project_layer_targets 的 records[].id；可用 nodeDisplays[].recordId 核对已有显示的对象。'),
    position: z.strictObject({x:z.number(), y:z.number()}).optional().describe('可选固定位置，有限数字 x/y。省略则自动布局。'),
  });
export const relationAddition = z.strictObject({
    type: z.literal('relation-display.add'),
    id: newId.describe('本次新建的关系显示 ID，由调用者给出，在此视图内的关系显示中唯一。'),
    layerId,
    relationId: identity.describe('已有实体关系的 ID，见 project_layer_targets 的 relations[].id。'),
    branches: z.array(z.strictObject({
      id: identity.describe('关系分支 ID，由调用者给出，在这一处关系显示内唯一。'),
      role: identity.describe('对应实体关系 roles 对象的键。所选节点显示的 recordId 必须在这一角色的参与者列表中。'),
      nodeDisplayId: displayId,
    })).min(1).describe('要呈现的角色及端点。仅展示部分角色时只列对应的分支，实体关系的完整参与者保持原样。'),
  }).describe('层内历史关系显示：每个分支节点显示必须与 layerId 属于同一图层，参与者身份由实体关系角色决定。');

const assertion = {
  typeId:identity.describe('已有或本批已派生的关系类型 ID。'),
  roles:z.record(identity,z.array(identity)).describe('按类型的角色名指定参与记录 ID 列表。'),
  fields:z.record(identity,z.unknown()).describe('仅填写这项新判断自身的字段和来源。无字段时传空对象。'),
};
export const changeOperations = z.array(z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('relation-type.derive'),fromTypeId:identity,id:newId,label:identity})
    .describe('沿用已有类型的角色与字段定义，新增一个不同名称的类型。不会改写共享类型。'),
  z.strictObject({type:z.literal('semantic.reclassify'),relationId:identity,semanticId:identity,typeId:identity})
    .describe('按语义 ID 更改一项二元判断的类型。角色、字段定义必须兼容，原说明、来源和引用留在原处。'),
  z.strictObject({type:z.literal('semantic.add'),relationId:identity,semanticId:newId,...assertion})
    .describe('同一对端点已有关系时，为原关系添加一项独立语义。'),
  z.strictObject({type:z.literal('relation.create'),id:newId,...assertion})
    .describe('新建关系实体。二元关系按无序端点对唯一。创建后要在图上显示请另加 relation-display.add。'),
  z.strictObject({type:z.literal('record.note.set'),recordId:identity,note:z.string()})
    .describe('替换指定记录的完整笔记。所有引用这条记录的视图共享该笔记。'),
  nodeAddition.extend({viewId:identity}),
  relationAddition.extend({viewId:identity}),
])).min(1).describe('按顺序组合。类型先于使用，显示需指定视图及图层。所有操作通过同一次校验、提交和撤销。');
