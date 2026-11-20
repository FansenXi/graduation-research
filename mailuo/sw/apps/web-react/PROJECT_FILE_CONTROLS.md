# 项目文件控件接线

`ProjectFileControls` 和 `BrowserProjectBinding` 是独立实现，尚未接入主界面。控件使用 #94 的 `mailuo-project` 1 / V2 工作区 codec，打开时选中清单中声明的默认视图；V3、ZIP 3 和待补全关系需要统一版本分派后再接入。

宿主传入当前 `workspace`、`workspaceRevision`、`workspaceCacheKey`、`activeProjectSessionId`、`onPrepareOpen` 与 `onOpen`。`workspaceCacheKey` 必须是当前工作区实际使用的缓存 key。每次会持久化的图或视图修改都必须让 `workspaceRevision` 单调递增且不复用旧值，包括原地修改编辑器对象的操作。

选择项目后，控件生成独立的 `workspace:<UUID>` key，并在切换前等待 `onPrepareOpen(preparation)`。宿主可将这一回调直接接到 `prepareProjectOpenCache(preparation)`：它先将当前工作区保存到其原 key，再在一个 IndexedDB 事务中以 `add` 创建新 key 的项目工作区、显示元数据和原包摘要；key 已存在或写入失败时不覆盖已有数据。准备完成后，控件重新核对工作区修订、会话和缓存 key。若准备失败或期间发生编辑，控件保留当前工作区；已成功创建但未接纳的独立缓存可能留在列表中，不自动删除。

`onOpen(workspace, details)` 须同步接纳传入的工作区对象，并把 `details.sessionId` 和 `details.workspaceCacheKey` 一起设为当前会话与缓存位置；切换到其他工作区时清除会话标识。宿主必须让后续每个 `saveLocal` 和相关操作都明确使用当前缓存 key。`workspace.ts` 的默认 `localWorkspaceKey` 在模块加载时固定，运行中更改 URL 或仅调用 `setWs` 不会改变它。版本快照创建、列表、预览、导入、导出和恢复也须将同一 key 作为 slot 传入；当前 `LocalCheckpointMenu` 接线需要宿主相应扩展。`details.readOnly` 为 `true` 时，宿主必须禁用该工作区的编辑入口。这个状态目前用于含未验证命名快照的项目，作者仍可下载原项目字节。

`onDirtyChange(dirty)` 供宿主拦截自己的切换、返回和关闭操作。控件管理从自身「打开项目」入口发起的切换，并在有未保存修改时注册浏览器关闭提示；宿主自己的导航仍须处理该回调。下载项目副本只请求浏览器下载，不绑定源文件，也不清除未保存状态。

## 新建工作区的项目副本

当工作区没有当前项目会话时，宿主还须按实际来源传入 `workspaceOrigin`，让控件判断是否有完整资料：

- `new-v2`：宿主确认这是在 V2 环境中新建的工作区，全部当前材料都已保存在该工作区中，从未从现有项目容器或缺少原件的文件导入。没有 `exchangeState` 才能使用此路径。
- `standalone-v2`：宿主确认它来自独立 V2 工作区文件，而不是项目容器，且完整的 `exchange.origin` 或 `exchange.directory` 已随工作区保留。适配器校验 V2 工作区、来源内容和缓存基线，保留未知字段与原始材料。
- `project-v2-recovery`：宿主从本地缓存恢复了一个原来属于 `.mlproj` 的 V2 工作区；还必须传入下述 `recoverySourceSha256`，并让用户重新选择打开时的原项目文件或原文件备份。

来源未知时不传 `workspaceOrigin`；控件拒绝生成项目副本，并保留未保存状态。宿主需要把新建工作区的来源和版本声明与缓存关联持久化，刷新后才能继续使用 `new-v2`；若声明缺失或损坏，应保留已恢复的工作区并按来源未知处理。`new-v2` 与 `standalone-v2` 由宿主根据真实来源判断，不能根据当前对象是否含 `exchangeState` 或 `exchange.origin` 推断：项目容器的附件和未知资源不会进入工作区对象。

`prepareProjectOpenCache` 将 `details.originalSha256` 与新工作区缓存一同写入；`loadProjectRecoverySource(key)` 按同一 key 读取并核对工作区 ID。刷新后清除 `activeProjectSessionId`，恢复工作区及其摘要，传入 `workspaceOrigin="project-v2-recovery"` 和 `recoverySourceSha256`。控件会对用户重选的完整项目计算摘要，并校验项目工作区、工作区 ID 和从原项目重新解析得到的缓存基线；任一项不匹配时拒绝导出。校验通过后，适配器把当前工作区修改应用到原项目，保留容器内附件、未知资源及其描述，再请求下载副本。选中的文件不会因此成为当前工作区的可写源。

摘要指向**打开时的完整项目字节**，不会在写回后自动变成新文件的摘要。如果写回覆盖了原项目，刷新恢复时需要选择打开时的备份；否则恢复会拒绝。摘要或原字节缺失时，宿主应保留本地工作区，提示用户寻找原项目或备份。当前控件不自动把完整项目资源写入持久缓存，也不提供自动发现备份的入口；`saveLocal` 只保存工作区会话，不能单独恢复容器资源。宿主应继续保存工作区草稿，并把其来源摘要与正确的缓存槽关联，不能以 `sessionId` 代替摘要。

无会话工作区始终报告未保存，并注册关闭提示。生成副本只读取捕获的独立工作区快照，不写入或覆盖工作区缓存；下载请求完成后仍保持未绑定、未保存。生成过程中工作区修订变化会中止下载，用户的当前修改仍在页面上。生成的新项目保留工作区 ID 和当前视图，项目副本不包含编辑器撤销、重做历史。

非界面调用可使用 `createProjectFromWorkspace(snapshot, {name, origin})` 和 `recoverProjectCopy(snapshot, originalBytes, expectedSha256)`。前者接受 `new-v2` 或 `standalone-v2`，后者返回项目名称和未绑定的 `ProjectSession`；两者均可配合 `prepareBrowserProjectDownload` 与 `downloadPreparedProjectCopy` 请求下载。`captureProjectWorkspace(workspace)` 创建传入的独立快照。调用方同样需要在异步准备结束后检查工作区修订。

这些入口只支持 V2。它们明确拒绝 V3 工作区和带 `mailuoRelationCompletion` 字段的关系，不进行降级；等 #102 的版本分派与项目容器接线完成后，再支持 V3。含未验证命名快照的原项目不能通过恢复入口写出修改。

系统文件选择器可用时，控件使用其文件句柄；选择器不可用时使用文件输入并提供下载副本。当前测试将真实 OPFS 句柄注入选择器，验证控件和实际句柄写入；尚未操作系统原生选择器。浏览器写回使用 `optimistic-check`，界面说明最终检查后仍可能覆盖其他程序的修改，并提供不覆盖原文件的下载副本。保存前先把当前项目草稿保存在独立 IndexedDB，写回失败或冲突时保留草稿；可下载的原文件备份由 `browserProjectFileTarget` 创建。

草稿键为 `details.sessionId`，宿主可保存这一标识，在恢复入口使用 `openProjectDraftDatabase` 和 `loadProjectDraft`。本控件不自动发现或清理草稿，也不在每次编辑时自动持久化；只有显式保存前会持久化当前项目字节。保存的项目字节保留已有未知资源，不能单独恢复未写入项目的撤销/重做历史。若宿主另有会话自动保存，应继续保留并独立处理其恢复。

测试在 `sw` 下运行：先构建内核，再设置 `MAILUO_PLAYWRIGHT_MODULE` 并执行 `node tests/browser/project-file-controls.cjs`。测试实际点击控件，覆盖默认视图、文件输入回退、未保存确认与键盘取消、下载副本、未验证快照只读、V3 拒绝、OPFS 写回、外部修改冲突、备份下载、保存期间继续编辑及语境、引文、未知字段保留。测试页不代表主界面已完成接线或整条保存流程已验收。

`node tests/browser/project-create-controls.cjs` 使用真实浏览器下载并重新打开新建副本，逐项检查节点、关系、图层、来源、扩展与原始二进制；它还检查下载前后本地缓存不变、V3 和未知来源拒绝、准备期间编辑、项目打开准备失败和并发编辑、新缓存 key 冲突、修改后刷新及重选原项目的恢复。恢复测试逐字节比较附件、未知资源和原始输入，并检查摘要、原工作区与缓存基线不匹配时拒绝。测试使用文件输入模拟用户重选，尚未测试系统原生选择器。
