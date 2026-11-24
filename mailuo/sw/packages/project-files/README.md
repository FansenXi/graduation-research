# 项目文件、会话与草稿

`createEmptyProject(name)` 创建独立项目 ID 和零节点、零关系、零视图的 V3 工作区。`decodeProject(bytes)` 校验 `mailuo-project` 1 清单、资源路径、大小、SHA-256，并按工作区版本分派 V2 或 V3 的 `workspace.json` 校验；`previewProject(bytes)` 返回清单并标明资源摘要尚未完整校验。`encodeProject(document)` 保留清单中的未知可选字段、资源描述及已登记资源字节。`replaceProjectWorkspace(document, bytes)` 只替换当前工作区及其外层资源摘要。`convertWorkspaceToProject(bytes, {name, sourceName})` 是保留原始工作区版本的底层转换接口。`convertWorkspaceToCurrentProject` 将受支持的 V1/V2 工作区显式迁移到 V3，并将整个原始输入保存在 `original/input`；`migrateProjectToCurrent` 将旧项目复制迁移到 V3，同时保留项目 ID、既有资源和完整原项目。调用方须写入新位置。目录、V0.4 和不受支持的 ZIP 子集会报错，不能自动转换；旧版本读取器会拒绝 V3 工作区。

项目 ZIP 当前只接受不压缩的 UTF-8 路径，支持二进制条目。普通项目读写不设置固定的条目数量或包体预算；经典 ZIP 的 16 位条目数量及 32 位目录大小、偏移和条目大小仍是格式边界，当前不支持 ZIP64。实际可处理的大小还取决于运行环境的可用内存和存储。归档解码调用方可显式指定资源预算。重名及跨平台路径碰撞、未登记条目、未知必需能力、未知必需资源、损坏摘要、重叠条目及不支持版本均会拒绝。具有未验证命名快照资源的项目可读取和原样备份，但不能作为可写项目编码；调用方须提供 `verifySnapshot(bytes, descriptor)` 并完整校验恢复会话，不得更改快照字节或重新计算其内部摘要。现有浏览器 `importLocalSnapshot` 校验成功后会写入 IndexedDB，产品需要提供无副作用的校验入口；本测试只在隔离浏览器配置中使用导入验证。`validateProjectForWrite(bytes, options)` 可作为保存前的项目校验器。现有 V2 解码器本身不会验证命名快照会话。

`openProjectSession(bytes, {validate, source})` 建立独立缓存；`read()` 返回字节副本、缓存修订、未保存状态和打开时的源文件摘要。调用方完成编辑并生成完整项目后，以 `setDraft(bytes, expectedRevision)` 更新缓存。校验失败或修订过期时保留草稿；`discard(expectedRevision)` 恢复本次基线。`checkSource()` 比较当前文件与基线 SHA-256，文件已消失时返回 `changed` 且 `actual` 为 `null`。新项目与恢复的草稿处于未保存状态。

`save()` 支持两种明确区分的目标能力：`replaceIfUnchanged` 必须在底层原子比较和替换，结果为 `atomic-conditional`；`replaceWithChecks` 在备份、暂存、提交前反复核对源摘要，结果为 `optimistic-check`。后者最终核对到替换之间仍有外部程序修改的竞态，不能描述为原子比较替换。`saveAs(target)` 要求 `createNew(bytes)` 在目标已存在时失败。写入期间发生的新编辑继续保留为未保存状态；冲突和失败不丢弃会话草稿。`ProjectSourceChangedError` 提供期望与实际摘要，若已产生备份则附带备份标识；`ProjectWriteError` 提供备份标识和提交结果 `not-committed` 或 `unknown`，后者需要检查源文件及备份。

`tools/project-file-io.mjs` 的 `projectFileTarget(path)` 为 Node 提供真实文件读写。普通保存先在同目录写入并校验临时文件，以独占新文件保存原字节并再次校验，然后再次检查源文件摘要、替换目标并核对结果。返回值含 `optimistic-check` 和原件备份路径。若替换或之后的核对失败，错误指明已保留的备份。另存通过同目录临时文件和独占链接发布新文件。当前测试覆盖进程中断，不构成突然断电或网络文件系统的持久性保证。

`browserProjectFileTarget(handle, backupDb)` 使用文件句柄创建可写流，在打开流前将原件写入独立 IndexedDB 备份库，并在写入、关闭前复查源文件。失败时尝试中止流；`readProjectBackup` 可按返回的备份 ID 恢复原件。该适配器返回 `optimistic-check`；浏览器文件 API 无法保证按基线摘要条件替换，也不能保证阻止其他程序在最后核对后修改。备份能否长期保留取决于浏览器存储策略，调用方可用 `readProjectBackup` 导出原件副本。

浏览器句柄不能证明目标是独占新建，因此不以它实现 `ProjectSession.saveAs`。调用 `prepareBrowserProjectDownload(session, filename)` 校验并准备当前草稿，再在用户操作中调用 `downloadPreparedProjectCopy(session, prepared)` 请求下载；结果是 `download-requested` / `unbound-download`，不代表浏览器已实际写出，也不会绑定新路径、清除未保存状态或修改源文件。草稿在准备后变化时须重新准备。若后续需要把副本作为源文件，作者可以选择并打开下载文件。测试使用 Edge 的源私有文件系统句柄和真实浏览器下载事件，不代表系统文件选择器、其他浏览器或用户外部程序的全部行为。

`openProjectDraftDatabase()` 使用独立 IndexedDB 数据库。`saveProjectDraft(db, slot, session, expectedCacheRevision)` 在一个事务中核对缓存修订并写入草稿，首次使用 `null`；返回缓存修订与草稿修订，供界面判断是否还需保存后续编辑。`loadProjectDraft(db, slot, {validate, source})` 校验草稿、基线摘要与格式后恢复，结果保持未保存。调用方分配独立 `slot`，决定何时写入缓存和提示恢复，并在恢复时重新提供文件句柄；模块不自动保存，也不清除草稿或备份。草稿只保存调用方提供的字节，撤销历史必须由调用方显式编码。

CLI 使用 `node tools/project-file.mjs --help` 查看创建、显式导入、旧项目复制迁移、读取、预览、另存、按源 SHA-256 保存和提取原件命令。创建与导入默认产生 V3；旧项目可读取和预览，编辑前须用 `migrate-project` 创建新副本。预览返回 `sourceSha256` 和删除影响；普通保存要求传入该值，并返回能力级别与备份路径。带未验证快照的项目可以检查和预览，但不能写出。V3 当前状态随项目保存，撤销历史仍须由调用方显式编码。

构建后运行 `project-container.test.mjs`、`project-file-cli.test.mjs`、`project-session.test.mjs`、`project-writeback.test.mjs`，并设置 `MAILUO_PLAYWRIGHT_MODULE` 运行 `project-session-browser.test.mjs` 和 `project-writeback-browser.test.mjs`。这些测试使用隔离合成数据，覆盖原件、未知扩展、真实格式命名快照、冲突、进程中断和重开。系统文件选择器与完整图形编辑流程仍需验收。
