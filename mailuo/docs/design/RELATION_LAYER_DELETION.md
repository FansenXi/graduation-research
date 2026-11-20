# 当前层关系删除

`relation.layer.delete` 指定视图、关系显示和预期关系修订。预览列出关系、参与对象、当前层所有指向该关系的显示与分支、直接引文、保留的来源，以及继续使用关系的其他位置或资源。

当其他视图或图层显示、研究语境、组织资源、历史版本或无法解释的资源仍引用关系或其直接引文时，操作移除当前视图当前层的关系显示及其显示样式，保留关系、引文、其他显示和来源。预览以 `remove-layer-displays` 和 `retainedBy` 说明保留原因。其他视图无法明确判断显示范围时，也按继续使用处理。后续修改保留的共享关系仍会作用于使用它的显示；需要只修改某一显示的参与者时，使用显式分离的关系改接操作。

没有其他使用时，操作同时删除关系和直接引文，预览以 `delete-relation` 标明。两个分支的对象、其他关系、来源及来源版本保留；已声明的 `source_ids` 来源数组也计入预览。与将移除的显示或分支有关的未知引用，以及将被移除的显示和样式中的未知数据会阻止提交。已声明文本及不同资源类别的同名身份按各自语义处理。

`previewRelationLayerDeletion(workspace, operation)` 不修改输入；`stageRelationLayerDeletion(workspace, preview)` 重新核对工作区和完整预览，并一次返回结果与可序列化历史。`undoRelationLayerDeletion` 和 `redoRelationLayerDeletion` 核对当前工作区并重演原操作。当前支持 V2 和 V3 工作区，待补全关系的标记随保留的关系不变；工作区格式没有新增字段。

CLI、store 和项目文件会输出 `relationDeletionPreviews`。提交时把预览 `previewSha256` 放入操作的 `expectedPreviewSha256`；摘要覆盖整个工作区及操作内容。提交返回历史，`relation.layer.restore` 可将关系、显示、样式和引文作为一次操作撤销或重做。store 对同一请求的幂等重试从既有代次核对并返回相同历史。此命令目前独占一次事务；画布选择、预览确认、统一历史和跨重新打开的历史保存仍需界面接线与人工验收。
