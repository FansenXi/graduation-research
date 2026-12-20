const identifier={type:'string',pattern:'\\S'};
const revision={type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER};
const version={...revision,minimum:1};
const fields={type:'object'};
const fieldDefinitions={
  type:'array',
  items:{type:'object',required:['id','dataType'],properties:{id:identifier,dataType:identifier}},
};
const recordType={
  type:'object',required:['id','version','fields'],
  properties:{id:identifier,version,fields:fieldDefinitions},
};
const roleDefinitions={
  type:'object',
  additionalProperties:{
    type:'object',required:['min'],
    properties:{min:revision,max:revision,allowedTypes:{type:'array',items:identifier},label:identifier},
  },
};
const relationType={
  type:'object',required:['id','version','roles'],
  properties:{id:identifier,version,roles:roleDefinitions,fields:fieldDefinitions},
};
const entityProperties={id:identifier,typeId:identifier,schemaVersion:version,fields};
const record={
  type:'object',required:['id','typeId','schemaVersion','fields'],
  properties:{...entityProperties,mailuoNote:{type:'string'}},
};
const relation={
  ...record,required:[...record.required,'roles'],
  properties:{
    ...entityProperties,
    roles:{type:'object',additionalProperties:{type:'array',items:identifier,uniqueItems:true}},
  },
};

function operation(type:string,description:string,required:string[],properties:Record<string,unknown>){
  return {
    type,description,
    input:{type:'object',required:['type',...required],properties:{type:{const:type},...properties},additionalProperties:false},
  };
}

export const graphCommandRegistry={
  'record.upsert':operation('record.upsert','Create or update a record.', ['value'],{value:record,expectedRevision:revision}),
  'record.delete':operation('record.delete','Delete a record when its live references have been removed.', ['id'],{id:identifier,expectedRevision:revision}),
  'relation.upsert':operation('relation.upsert','Create or update a relation and its role participants.', ['value'],{value:relation,expectedRevision:revision}),
  'relation.semantic.upsert':operation('relation.semantic.upsert','Add or update one semantic assertion on an existing direct relation without creating another edge.', ['relationId','value'],{
    relationId:identifier,value:{type:'object',required:['id','relationTypeId','schemaVersion','roles','fields'],additionalProperties:false,
      properties:{id:identifier,relationTypeId:identifier,schemaVersion:version,
        roles:{type:'object',additionalProperties:{type:'array',items:identifier,uniqueItems:true}},fields,
        sourceIds:{type:'array',items:identifier,uniqueItems:true}}},
    expectedRevision:revision,
  }),
  'relation.semantic.remove':operation('relation.semantic.remove','Remove one semantic assertion while retaining the shared relation identity and other assertions.', ['relationId','semanticId'],{
    relationId:identifier,semanticId:identifier,expectedRevision:revision,
  }),
  'relation.delete':operation('relation.delete','Delete a relation when its live references have been removed.', ['id'],{id:identifier,expectedRevision:revision}),
  'source.upsert':operation('source.upsert','Create or update a source.', ['value'],{
    value:{type:'object',required:['id'],properties:{id:identifier}},
  }),
  'schema.publish':operation('schema.publish','Publish a record type.', ['value'],{value:recordType}),
  'schema.relation.publish':operation('schema.relation.publish','Publish a relation type and its role constraints.', ['value'],{value:relationType}),
  'schema.migrate':operation('schema.migrate','Migrate matching records to a new version of a record type.', ['value'],{
    value:{
      type:'object',required:['next'],additionalProperties:false,
      properties:{
        next:recordType,
        rename:{type:'object',additionalProperties:identifier},
        drop:{type:'array',items:identifier},
        defaults:fields,
      },
    },
  }),
};

export const nodeDeletionCommand=operation('record.delete-linked',
  'Preview and delete a record together with its directly connected display branches and binary relations.',
  ['id'],{id:identifier,expectedRevision:revision});
export const recordFusionCommand=operation('record.fuse','Preview and fuse two records in one authored layer, preserving their relations and evidence.',
  ['viewId','displayIds','keepRecordId','keepDisplayId','positionFromDisplayId','styleFromDisplayId','fields','branchChoices'],{
    viewId:identifier,displayIds:{type:'array',minItems:2,maxItems:2,items:identifier,uniqueItems:true},keepRecordId:identifier,
    keepDisplayId:identifier,positionFromDisplayId:identifier,styleFromDisplayId:identifier,fields,
    fieldSourceRemovals:{type:'object',additionalProperties:{type:'array',items:identifier,uniqueItems:true}},
      targetTypeId:identifier,fieldMappings:{type:'array',items:{type:'object',required:['recordId','fieldId','targetFieldId'],additionalProperties:false,properties:{recordId:identifier,fieldId:identifier,targetFieldId:{anyOf:[identifier,{type:'null'}]}}}},
    branchChoices:{type:'array',items:{type:'object',required:['viewId','displayId','role','keepBranchId'],additionalProperties:false,
      properties:{viewId:identifier,displayId:identifier,role:identifier,nodeDisplayId:identifier,keepBranchId:identifier}}},
    contextTimestamp:{type:'string'},
    contextActivityChoices:{type:'array',items:{type:'object',required:['contextId','kind'],additionalProperties:false,properties:{contextId:identifier,kind:{enum:['record','activity']}}}},
    layoutChoices:{type:'array',items:{type:'object',required:['viewId','from'],additionalProperties:false,properties:{viewId:identifier,contextId:identifier,from:{enum:['keep','remove']}}}},
    expectedPreviewSha256:{type:'string',pattern:'^[0-9a-f]{64}$'},
  });
export const contextVersionRestoreCommand=operation('context.version.restore','Restore a context version with explicit, previewed fusion identity mappings.',
  ['contextId','version','timestamp'],{contextId:identifier,version,timestamp:{type:'string'},expectedPreviewSha256:{type:'string',pattern:'^[0-9a-f]{64}$'}});
export const schemaTypeRemovalCommand=operation('schema.type.remove',
  'Remove one unused record or relation type after checking all V3 workspace references.',
  ['target','id','expectedVersion'],{target:{enum:['record','relation']},id:identifier,expectedVersion:version,clearCanvasDefault:{type:'boolean'}});
export const recordSeparationCommand=operation('record.separation.set','Remember or restore similarity suggestions for an unordered pair of records.',
  ['recordIds','separate'],{recordIds:{type:'array',minItems:2,maxItems:2,items:identifier,uniqueItems:true},separate:{type:'boolean'}});
export const nodeDeletionBatchCommand=operation('record.delete-linked.batch',
  'Preview and atomically delete selected records and their directly connected display branches and binary relations.',
  ['items'],{items:{type:'array',minItems:1,items:{type:'object',required:['id'],additionalProperties:false,
    properties:{id:identifier,expectedRevision:revision}}}});
export const pendingRelationUpdateCommand=operation('relation.pending.update',
  'Edit fields or roles of an incomplete V3 relation; unspecified fields and roles are preserved.',
  ['id'],{id:identifier,expectedRevision:revision,fields,roles:{type:'object',additionalProperties:{type:'array',items:identifier,uniqueItems:true}}});
export const relationLayerDeletionCommand=operation('relation.layer.delete',
  'Preview and delete the selected relation in one view layer; retain shared relations and evidence.',
  ['viewId','displayId','expectedRelationRevision'],{viewId:identifier,displayId:identifier,expectedRelationRevision:revision,
    expectedPreviewSha256:{type:'string',pattern:'^[0-9a-f]{64}$'}});
export const relationDisplayRemoveCommand=operation('relation.display.remove',
  'Remove exactly one relation display and its local styles, retaining the relation and evidence.',
  ['viewId','displayId','expectedRelationRevision'],{viewId:identifier,displayId:identifier,expectedRelationRevision:revision,
    expectedPreviewSha256:{type:'string',pattern:'^[0-9a-f]{64}$'}});
export const relationDeleteWithDisplaysCommand=operation('relation.delete-with-displays',
  'Delete a relation, all its displays and direct citations after reviewing blockers.',
  ['id','expectedRelationRevision'],{id:identifier,expectedRelationRevision:revision,
    expectedPreviewSha256:{type:'string',pattern:'^[0-9a-f]{64}$'}});
export const relationLayerRestoreCommand=operation('relation.layer.restore',
  'Undo or redo a verified layer-scoped relation deletion.', ['direction','history'],{direction:{enum:['undo','redo']},history:{type:'object'}});
export const relationReconnectCommand=operation('relation.branch.reconnect',
  'Preview one relation branch; CLI/store commits require the workspace-and-operation preview SHA-256 and explicitly split shared relations.',
  ['viewId','displayId','branchId','targetNodeDisplayId','expectedRelationRevision'],{
    viewId:identifier,displayId:identifier,branchId:identifier,targetNodeDisplayId:identifier,expectedRelationRevision:revision,
    expectedPreviewSha256:{type:'string',pattern:'^[0-9a-f]{64}$'},
    split:{type:'object',required:['relationId','citationIds'],additionalProperties:false,properties:{relationId:identifier,
      citationIds:{type:'array',items:{type:'object',required:['oldId','newId'],additionalProperties:false,properties:{oldId:identifier,newId:identifier}}}}},
  });
export const relationReconnectRestoreCommand=operation('relation.branch.restore',
  'Undo or redo a verified relation reconnection using the returned transaction history.',
  ['direction','history'],{direction:{enum:['undo','redo']},history:{type:'object'}});

const semanticIds={type:'array',minItems:1,uniqueItems:true,items:identifier};
const viewOperationId={...identifier,not:{const:'__proto__'}};
export const viewCommandRegistry={
  'position.set':operation('position.set','Fix the position of a record in this view.', ['id','x','y'],{id:viewOperationId,x:{type:'number'},y:{type:'number'}}),
  'position.remove':operation('position.remove','Remove a fixed position from this view.', ['id'],{id:viewOperationId}),
  'node-display.add':operation('node-display.add','Place an existing record in an existing layer.', ['id','layerId','recordId'],{
    id:viewOperationId,layerId:identifier,recordId:identifier,
    position:{type:'object',required:['x','y'],additionalProperties:false,properties:{x:{type:'number'},y:{type:'number'}}},
  }),
  'relation-display.add':operation('relation-display.add','Display an existing relation inside one layer using roles bound to concrete node displays.', ['id','layerId','relationId','branches'],{
    id:viewOperationId,layerId:identifier,relationId:identifier,semanticIds,
    branches:{type:'array',minItems:1,items:{type:'object',required:['id','role','nodeDisplayId'],additionalProperties:false,
      properties:{id:identifier,role:identifier,nodeDisplayId:identifier}}},
  }),
  'relation-display.semantics.set':operation('relation-display.semantics.set','Pin one appearance to a set of assertion IDs or pass null to show all current and future assertions.', ['id','relationId','semanticIds'],{
    id:viewOperationId,relationId:identifier,semanticIds:{oneOf:[semanticIds,{type:'null'}]},
  }),
  'layer-transition.add':operation('layer-transition.add','Connect displays on two different layers as a navigation mapping. The displays may show different records; this does not create a historical relation.', ['id','upperNodeDisplayId','lowerNodeDisplayId'],{
    id:viewOperationId,upperNodeDisplayId:identifier,lowerNodeDisplayId:identifier,
  }),
  'node-displays.position':operation('node-displays.position','Fix or release positions of specific node displays in one layer.', ['layerId','items'],{
    layerId:identifier,items:{type:'array',minItems:1,items:{type:'object',required:['id','position'],additionalProperties:false,
      properties:{id:identifier,position:{oneOf:[{type:'null'},{type:'object',required:['x','y'],additionalProperties:false,properties:{x:{type:'number'},y:{type:'number'}}}]}}}},
  }),
  'node-display.move':operation('node-display.move','Move one authored node display to another layer while preserving its linked relations.', ['id','targetLayerId','x','y'],{
    id:identifier,targetLayerId:identifier,x:{type:'number'},y:{type:'number'},expectedEntityId:identifier,
    duplicate:{const:'keep-both'},removeTransitions:{type:'array',items:identifier,uniqueItems:true},
  }),
  'node-displays.move':operation('node-displays.move','Move selected node displays together against their final arrangement.', ['items'],{
    items:{type:'array',minItems:1,items:{type:'object',required:['type','id','targetLayerId','x','y'],additionalProperties:false,properties:{
      type:{const:'node-display.move'},id:identifier,targetLayerId:identifier,x:{type:'number'},y:{type:'number'},expectedEntityId:identifier,
      duplicate:{const:'keep-both'},removeTransitions:{type:'array',items:identifier,uniqueItems:true}}}},
  }),
  'layer.visibility.set':operation('layer.visibility.set','Show or hide an existing layer in this view.', ['id','visible'],{id:identifier,visible:{type:'boolean'}}),
  'layer.move':operation('layer.move','Move a layer to a zero-based position in this view.', ['id','index'],{id:identifier,index:revision}),
  'layer.depth.set':operation('layer.depth.set','Set a layer depth in world units in a validated V3 workspace.', ['id','depth'],{id:identifier,depth:{type:'number'}}),
  'layer.remove':operation('layer.remove','Remove a layer and its displays, including branches that reference its node displays. Shared records and relations remain.', ['id'],{id:identifier}),
  'view.setting':operation('view.setting','Set a property on the view.', ['key','value'],{
    key:{...identifier,not:{enum:['id','positions','__proto__']}},value:{},
  }),
};
export const viewCollectionCommands={
  'view.create':operation('view.create','Create an empty view with one editable layer.', ['viewId','label'],{viewId:identifier,label:identifier}),
  'view.copy':operation('view.copy','Duplicate the layout of a view while sharing its graph.', ['viewId','sourceViewId','label'],{viewId:identifier,sourceViewId:identifier,label:identifier}),
  'view.rename':operation('view.rename','Rename one view without changing its identity.', ['viewId','label'],{viewId:identifier,label:identifier}),
  'view.delete':operation('view.delete','Remove one view and its local displays while keeping all records and relations.', ['viewId'],{viewId:identifier}),
};
export const viewEditCommand=operation('view.edit','Apply an ordered list of edits to an existing view or the implicit default view.', ['viewId','operations'],{
  viewId:identifier,
  operations:{type:'array',minItems:1,items:{oneOf:Object.values(viewCommandRegistry).map(command=>command.input)}},
});

const styleKind={enum:['edge','node']};
const styleTarget={
  type:'object',required:['scope'],additionalProperties:false,
  properties:{
    scope:{enum:['view','layer','rule','display','branch','node-display']},
    layerId:identifier,ruleId:identifier,displayId:identifier,branchId:identifier,nodeDisplayId:identifier,
  },
};
export const viewStyleSetCommand=operation('view.style.set',
  'Override one authored style property on the view default, a layer default, an existing field/type rule, one relation display or one branch. The complete authoredStyles configuration is validated before it is written.', ['viewId','target','property','value'],{
    viewId:identifier,kind:styleKind,target:styleTarget,property:identifier,value:{},
  });
export const viewStyleClearCommand=operation('view.style.clear',
  'Clear one authored style property override so the next inheritance level applies.', ['viewId','target','property'],{
    viewId:identifier,kind:styleKind,target:styleTarget,property:identifier,
  });
const styleMatch={
  type:'object',properties:{layerId:identifier,typeId:identifier,
    field:{type:'object',required:['fieldId','equals'],properties:{fieldId:identifier,equals:{type:['string','number','boolean','null']}}}},
};
export const viewNodeRuleSetCommand=operation('view.style.rule.set',
  'Create or update a node style rule selector and priority without replacing its style overrides.', ['viewId','kind','ruleId','priority','match'],{
    viewId:identifier,kind:{const:'node'},ruleId:identifier,priority:{type:'integer'},match:styleMatch,
  });
export const viewNodeRuleRemoveCommand=operation('view.style.rule.remove',
  'Remove a node style rule, refusing to discard unknown extension data.', ['viewId','kind','ruleId'],{
    viewId:identifier,kind:{const:'node'},ruleId:identifier,
  });

const contextLists=['sections','memberships','claims','anchors','paths','views'];
export const contextUpsertCommand=operation(
  'context.upsert','Save a complete research context document. Expected version 0 requires that this context is absent.', ['document'],{
    document:{
      type:'object',required:['format','formatVersion','context',...contextLists],
      properties:{
        format:{const:'mailuo-research-context'},formatVersion:{const:'0.1'},
        context:{
          type:'object',required:['id','typeId','label','focusRecordIds','macroAnchorIds','status','author','version','createdAt','updatedAt'],
          properties:{
            id:identifier,typeId:identifier,label:identifier,author:identifier,
            version:{type:'number',minimum:1,maximum:Number.MAX_SAFE_INTEGER},
            focusRecordIds:{type:'array',items:identifier},macroAnchorIds:{type:'array',items:identifier},
            status:{enum:['draft','in_review','published']},createdAt:identifier,updatedAt:identifier,
          },
        },
        ...Object.fromEntries([...contextLists,'episodes'].map(name=>[name,{type:'array',items:{type:'object'}}])),
      },
    },
    expectedVersion:{type:'number',minimum:0,maximum:Number.MAX_SAFE_INTEGER},
  },
);

export function hasCommand<T extends object>(registry:T,type:unknown):type is keyof T{
  return typeof type==='string'&&Object.hasOwn(registry,type);
}

const topicBase={viewId:identifier,displayId:identifier};
const parentId={anyOf:[identifier,{type:'null'}]};
const topicCommand=operation('topic.edit','Edit the hierarchy of displays in one authored view.', ['viewId','displayId','action'],{
  ...topicBase,action:{enum:['child','sibling','parent','collapse']},name:identifier,recordId:identifier,nodeId:identifier,
  typeId:identifier,note:{type:'string'},parentId,collapsed:{type:'boolean'},
});
export const topicExtractCommand=operation('topic.extract','Create a topic and bind one or more exact source quotations in one transaction.',
  ['viewId','layerId','parentId','recordId','nodeId','typeId','name','quotes'],{
    viewId:identifier,layerId:identifier,parentId,recordId:identifier,nodeId:identifier,
    typeId:{type:'string',pattern:'^[a-zA-Z][\\w.:-]*$'},name:identifier,note:{type:'string'},
    quotes:{type:'array',minItems:1,items:{type:'object',required:['id','locator'],additionalProperties:false,properties:{
      id:identifier,locator:{type:'object',required:['sourceId','versionId','pageId','range','excerpt'],properties:{
        sourceId:identifier,versionId:identifier,pageId:identifier,excerpt:{type:'string',minLength:1},
        range:{type:'object',required:['start','end'],properties:{start:{type:'integer',minimum:0},end:{type:'integer',minimum:1}}},
      }},
    }}},
  });
export const topicCommands={
  'topic.outline':operation('topic.outline','Create a nested outline as new records and displays in one transaction.',
    ['viewId','parentId','typeId','layerId','items'],{viewId:identifier,parentId,typeId:{type:'string',pattern:'^[a-zA-Z][\\w.:-]*$'},layerId:identifier,
      items:{type:'array',minItems:1,items:{type:'object',required:['name','recordId','nodeId','depth'],additionalProperties:false,
        properties:{name:identifier,recordId:identifier,nodeId:identifier,depth:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER}}}}}),
  'topic.edit':{...topicCommand,input:{...topicCommand.input,oneOf:[
    operation('topic.edit','',['action','name','recordId','nodeId','typeId'],{...topicBase,action:{enum:['child','sibling']},
      name:identifier,recordId:identifier,nodeId:identifier,typeId:identifier,note:{type:'string'}}).input,
    operation('topic.edit','',['action','parentId'],{...topicBase,action:{const:'parent'},parentId}).input,
    operation('topic.edit','',['action','collapsed'],{...topicBase,action:{const:'collapse'},collapsed:{type:'boolean'}}).input,
  ]}},
  'branch.transfer':operation('branch.transfer','Paste a detached branch selection from another workspace.',
    ['data','seed','viewId'],{data:{type:'object'},seed:identifier,viewId:identifier,targetLayerId:identifier,parentId}),
  'branch.copy':operation('branch.copy','Copy selected displays as independent records or shared references, resolving partial relations.',
    ['viewId','displayIds','mode','seed','decisions'],{
      viewId:identifier,displayIds:{type:'array',minItems:1,uniqueItems:true,items:identifier},
      mode:{enum:['duplicate','reference']},seed:identifier,parentId,
      decisions:{type:'object',additionalProperties:{enum:['keep','skip']}},
    }),
};
