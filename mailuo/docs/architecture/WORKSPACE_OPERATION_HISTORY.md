# 工作区统一操作历史契约

状态：共享历史服务首版。关联 [#115](https://github.com/FansenXi/graduation-research/issues/115) 和 [PR #116](https://github.com/FansenXi/graduation-research/pull/116)。当前主界面尚未接入本契约。

服务复用当前工作区格式的版本化操作和保留引文的复制事务。真实旧项目先保留原件，经过显式、无损的副本迁移进入当前格式，再使用统一编辑管线；无法解释的扩展应在迁移时报告。共享分派器暂保留已有旧版入口及未知字段保护，不作为长期维护独立旧版编辑管线的产品承诺。

历史项保留完整前后工作区，复制项在恢复时重新核验原计划。会话缓存含 SHA-256 校验和、历史及请求回执，可用 `serializeWorkspaceSession` / `restoreWorkspaceSession` 在明确的新会话边界恢复；其大小随历史步数与工作区体积增长。该缓存不改写项目文件，也不替代项目容器的附件保存。

默认内存存储仅协调共享同一实例的调用方；实际多标签页和 CLI 进程尚需各自的持久存储适配及联合测试。浏览器适配须与现有 `workspaces` IndexedDB 事务及工作区缓存基线合并为同一个原子边界，不能先发布内存历史再另行保存缓存。当前 CLI 的业务命令分派已复用共享版本化服务，CLI 尚未接入统一历史。

界面应持有同一个服务实例和该实例产生的会话及预览对象，并对每次动作复用稳定请求 ID；预览对象只能由原服务实例提交。会话与预览及其嵌套数据均冻结；修改请求应重新预览，调用方使用提交后返回的新会话刷新界面。旧的图和视图两套历史没有可证明的交错顺序，接线从明确边界开始建立统一历史。

## 目标和边界

编辑器按作者实际提交操作的顺序提供一个撤销和重做入口。一项操作可以只改历史记录、只改某个图层的视图，也可以同时改变记录、多个图层及引文。用户无需判断内部模块。一次成功的拖动、表单提交、批量删除或复制分别构成一次历史操作；预览、选择、镜头移动、取消和失败不产生历史项。

历史记录描述工作区的编辑状态。项目文件的外部版本、缓存修订、画布选择和相机状态分别维护。提交编辑只更新工作区；显式保存才写项目文件。恢复历史不得丢失无关的对象、显示、来源、引文和未知资源，也不将选中状态或镜头写入持久知识数据。界面尽量保留焦点；如果撤销使选中对象不再存在，应安全清除失效选择并告知用户。

## 操作接口

以下类型描述 GUI、CLI 和自动化共同使用的边界；实际数据类型应复用现有工作区与命令注册表。内部身份由系统提供，界面显示用户可辨认的名称与作用范围。

```ts
type SessionRevision = number; // 同一工作区会话内单调递增
type HistoryAction =
  | {kind: 'edit'; operations: readonly unknown[]} // 由现有命令注册表解析和校验
  | {kind: 'copy-selection'; plan: unknown} // 复用并重新验证现有复制计划
  | {kind: 'undo'}
  | {kind: 'redo'};

interface WorkspaceSession {
  workspaceId: string;
  revision: SessionRevision;
  workspace: Readonly<Record<string, unknown>>;
  canUndo: boolean;
  canRedo: boolean;
  // 内部日志与重试凭据由实现管理，界面不直接改写。
}

interface HistoryRequest {
  workspaceId: string;
  expectedRevision: SessionRevision;
  requestId: string;
  action: HistoryAction;
}

interface PreparedHistoryAction {
  workspaceId: string;
  baseRevision: SessionRevision;
  requestId: string;
  action: HistoryAction;
  changes: readonly unknown[]; // 复用各命令的具体变更类型
  // 实现保留并校验不可变基线、候选与请求；调用方不自行拼装可提交结果。
}

interface HistoryCommitResult {
  session: WorkspaceSession; // 当前权威状态，不是旧请求当时的快照
  receipt: {requestId: string; committedRevision: number; replayed: boolean};
}

interface WorkspaceHistoryStore {
  read(workspaceId: string): Promise<{revision: number; serialized: string} | undefined>;
  create(workspaceId: string, serialized: string): Promise<void>; // 仅允许创建新会话
  compareAndSwap(input: {
    workspaceId: string; expectedRevision: number; expectedDigest: string;
    requestId: string; requestDigest: string; request: HistoryRequest; nextSerialized: string;
  }): Promise<
    | {status: 'committed' | 'replayed'; committedRevision: number; currentSerialized: string}
    | {status: 'stale' | 'request-conflict'; currentSerialized: string}
  >;
}

interface WorkspaceHistoryApi {
  startWorkspaceSession(workspaceId: string, workspace: unknown): Promise<WorkspaceSession>;
  loadWorkspaceSession(workspaceId: string): Promise<WorkspaceSession>;
  prepareHistoryAction(session: WorkspaceSession, request: HistoryRequest): Promise<PreparedHistoryAction>;
  commitHistoryAction(session: WorkspaceSession, prepared: PreparedHistoryAction): Promise<HistoryCommitResult>;
  serializeWorkspaceSession(session: WorkspaceSession): string;
  restoreWorkspaceSession(serialized: string): Promise<WorkspaceSession>;
}
createWorkspaceHistoryApi(store?: WorkspaceHistoryStore): WorkspaceHistoryApi;
createInMemoryWorkspaceHistoryStore(): WorkspaceHistoryStore;
digestHistoryRequest(request: unknown): Promise<string>;
inspectWorkspaceHistorySession(serialized: string): Promise<WorkspaceHistoryInspection>;
verifyWorkspaceHistoryTransition(currentSerialized: string, nextSerialized: string,
  request: HistoryRequest): Promise<{current: WorkspaceHistoryInspection; next: WorkspaceHistoryInspection}>;
```

预览不得改变工作区、历史栈、缓存或文件。提交重新验证工作区身份、修订及请求；会话变化时保留输入并要求重新预览。对相同请求 ID 和相同内容的重试返回首次提交的回执与当前权威会话，不重复执行；即使其后已有新编辑，也不能将旧快照重新发布。同 ID 换内容被拒绝。提交、撤销和重做各产生新的会话修订，不能用图记录自身的版本号代替该修订。

比较修订和基线摘要、发布新会话及保存请求回执必须由同一个权威存储事务完成。内存存储只覆盖同一共享实例；浏览器多标签页需要 IndexedDB 事务适配，CLI 需要使用或扩展现有文件 store 的原子发布机制。未完成对应适配与实际跨入口测试时，不把单次会话比较称为跨进程保护。宿主在异步准备结束、发布前也须核对当前会话身份。

`inspectWorkspaceHistorySession` 核验缓存校验和、历史链及各版本资源，返回只读工作区、修订、回执和精确序列化内容的 SHA-256 摘要。`verifyWorkspaceHistoryTransition` 还依据完整请求重算一次操作并比较整个后继，包括引用复制计划及回执。持久适配器应在事务外完成这些异步校验，再在事务内重读并比较基线摘要，连同工作区缓存一次发布；如果已有同请求回执，应先核对请求摘要并返回当前权威状态。校验和不代表写入权限，权限与原子性由宿主存储边界负责。

`digestHistoryRequest` 校验请求的身份、修订、动作和 JSON 值，并按历史回执相同的规范计算摘要；请求中的其他 JSON 字段也参与摘要。动作的业务可执行性仍由操作预览和后继验证检查。

当前检查器会重放所有历史项，发布时还会重算待提交操作；历史较长或工作区较大时可能产生明显开销，需要在真实规模下测量并优化。检查器不能替代对外部项目附件的校验。

历史项同时表示一个用户动作的全部持久效果。新编辑发生在撤销之后时，重做分支按通常编辑器规则失效；不能从另一内部历史栈补取一个更旧的动作。若所需基线缺失、预览过期或目标已被外部修改，应拒绝操作并提供可理解的原因，不猜测历史顺序。对旧工作区，保留原文件和缓存；无法确定旧的跨栈先后顺序时，从明确的会话边界建立新历史，不自动改写或倒排原有操作。

普通 `operations` 使用现有版本化命令分派；批量删除和保留引文的复制还使用各自的专门规划与提交契约。历史服务必须重新验证这些完整事务，并将各自涉及的记录、图层、来源和引文作为一次操作纳入同一顺序；未接入的事务要明确拒绝，不能只恢复其中一部分。复制计划中的自动生成身份应由已验证的原事务处理，不由历史层臆造历史关系。

本契约允许在本地编辑缓存维护历史。若需要将新历史格式写入 `.mlproj`，须先明确版本、迁移、旧客户端处理和可恢复性，再按既有授权与格式规则实施；不能把未写入项目文件的本地历史宣称为文件内版本。

## 独立验收预期

1. 同一对象分别显示在 A、B 两层，先修改共享名称，再拖动 A 的显示。一次撤销只恢复 A 的位置，名称与 B 显示保持；第二次撤销恢复名称；依序重做结果相同，来源和关系逐 ID 不变。
2. 交错执行图层排序、关系修改和同时新增记录及显示的复合操作；撤销与重做严格按提交顺序，复合操作一次恢复全部组成部分。切换当前层不会改变历史顺序。
3. 拖动中取消、预览冲突或事务失败后，内容及历史均不变。撤销后提交新操作则原重做分支不可用。
4. 同一修订上另一入口先提交后，旧预览不能覆盖新内容；同一请求的重试只生效一次，不同内容复用 ID 被拒绝。浏览器两标签页和 CLI 使用各自实际入口验证冲突。
5. 缓存恢复、项目另存及新进程打开分别核对工作区内容、来源、引文和未知资源。实际支持的跨重开历史另行验证；写回前检查磁盘版本，最终检查和写回间的系统限制须如实提示。
6. 二维、三维实际画布都能拖动、取消、撤销和重做。测试独立写明预期对象与坐标，不调用被测预览生成正确答案。真实触屏与系统文件选择器另列验证条件。

测试应先固定以上预期，再接入实现。已有模块测试只能证明各自栈的行为，不能代替跨栈顺序和真实用户操作的联合验收。
