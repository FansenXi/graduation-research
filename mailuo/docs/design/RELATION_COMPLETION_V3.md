# 多角色关系的待补全状态

本分支提出工作区 `0.5.3` 和现有归档族的版本 3，供 #85 和项目文件、跨层导航共同评审；版本号和字段在集成前需要统一。旧工作区和归档仍由原版本读取器处理，旧读取器会拒绝新版本。

删除多角色关系的一名参与者时，只移除该对象及其直接参与项和显示分支。关系、其余参与者、来源、引文和扩展内容继续保留。若必需角色不足，关系上保存：

```json
{
  "mailuoRelationCompletion": {
    "format": "mailuo-relation-completion",
    "version": 1,
    "status": "incomplete",
    "missing": [{ "role": "recipient", "minimum": 1, "actual": 0 }]
  }
}
```

校验器根据关系类型重新计算各角色的缺额，仅接受一致的标记；未知角色、悬空参与者、其他无效字段仍会使校验失败。对目标对象的引文、强引用或未知扩展引用尚无安全处理方式时，删除预览会阻止提交。二元关系的直接关联仍按既有删除规则处理。

`migrateWorkspaceV2ToV3` 验证并复制 V2，保留原对象和附件；旧数据占用了标记字段或含浏览器命名快照时拒绝迁移。`migrateWorkspaceV3ToV2` 要求所有关系已补全，且保留原输入。CLI `workspace-pack.mjs convert --version 3` 只向新路径写入。若其他工作同时为 0.5.3 增加有语义的新字段，必须同时补充降级检查，避免旧读取器忽略这些语义。

`previewNodeDeletionV3` / `stageNodeDeletionV3` 提供同一事务的预览和提交；`relation.pending.update` 局部更新字段和角色，未列出的字段与角色保留，补齐所有必需角色后清除标记。结果携带可序列化的事务前后快照，可交由统一历史管理者撤销、重做。工作区 JSON 和归档只保存当前状态，重新打开后要恢复撤销能力，项目会话必须另行持久化并校验历史；当前分支不声称浏览器或 `.mlproj` 已接线。

`decodeWorkspaceVersioned` 和 `decodePackArchiveVersioned` 提供显式分派。项目容器应验证完整资源字节、调用相应分派器，并保留原始项目文件；仅替换会话的 validator 不足以消除项目 codec 中的 V2 硬编码。页面需要把缺失角色和修复操作接入可见交互，且为补入的参与者安排显示；这些工作需在集成后另行验收。
