# 专题服务规划

`planContextIntent(workspace, intent, options?)` 读取服务当前的 0.5.3 工作区并返回领域操作，不发布修改。服务在同一会话中绑定客户端、修订和计划身份，确认时仍通过统一历史重新校验并原子提交；项目变化后须重新规划。

- `{kind:'save', proposed}`：`proposed` 为完整专题文档数组。沿用 `prepareContextCommit` 核对引用和版本，只允许一次新增或修改一个专题；返回 `changed` 和 `operations`，无变化时操作为空。连续焦点输入要先由统一历史确认该客户端仍拥有活动焦点与栈顶，再由服务将该焦点起始工作区作为 `options.focusWorkspace`；这使同一焦点始终相对原专题版本生成操作。此参数不能来自客户端，焦点失效时应重新建立基线。
- `{kind:'restore', contextId, version, timestamp}`：返回 `canCommit`、`blockers`、`mappingGroups`、`previewSha256` 和 `operations`；可提交时操作已带恢复预览摘要，客户端无需取得候选工作区。
- `{kind:'pin', pin:{viewId, contextId, recordId, axis, rawX, rawY, focusInitial}}`：从当前专题成员、关系和视图重新规划固定位置；ELK 布局复用同一实现。返回 `operations` 及 `before`。服务可保存 `before` 并在 `options.pinBaseline` 中传入，以检查该轴身份及原值；本客户端成功提交后，服务须从已确认的权威结果重新获取该轴基线，不能继续使用提交前的旧值。服务不可把客户端提供的值当成可信基线；焦点所有者和历史栈顶仍由统一历史检查。`before` 不必作为公开预览返回。

规划时不会修改输入。客户端只提供可序列化意图，服务须保证预览和确认的修订及意图一致，并在每次实际执行时使用相应的服务快照。该模块不处理网络、输入队列、请求回执或草稿恢复。
