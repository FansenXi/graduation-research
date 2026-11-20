# 项目文件控件接线

`ProjectFileControls` 和 `BrowserProjectBinding` 是独立实现，尚未接入主界面。控件使用 #94 的 `mailuo-project` 1 / V2 工作区 codec，打开时选中清单中声明的默认视图；V3、ZIP 3 和待补全关系需要统一版本分派后再接入。

宿主传入当前 `workspace`、`workspaceRevision`、`activeProjectSessionId` 与 `onOpen`。每次会持久化的图或视图修改都必须让 `workspaceRevision` 单调递增且不复用旧值，包括原地修改编辑器对象的操作。`onOpen(workspace, details)` 须同步接纳传入的工作区对象，并保存 `details.sessionId` 作为当前项目会话标识；切换到其他工作区时清除该标识。选择文件和读取期间若工作区修订发生变化，控件会保留当前工作区并要求重新操作。`details.readOnly` 为 `true` 时，宿主必须禁用该工作区的编辑入口。这个状态目前用于含未验证命名快照的项目，作者仍可下载原项目字节。

`onDirtyChange(dirty)` 供宿主拦截自己的切换、返回和关闭操作。控件管理从自身「打开项目」入口发起的切换，并在有未保存修改时注册浏览器关闭提示；宿主自己的导航仍须处理该回调。下载项目副本只请求浏览器下载，不绑定源文件，也不清除未保存状态。

系统文件选择器可用时，控件使用其文件句柄；选择器不可用时使用文件输入并提供下载副本。当前测试将真实 OPFS 句柄注入选择器，验证控件和实际句柄写入；尚未操作系统原生选择器。浏览器写回使用 `optimistic-check`，界面说明最终检查后仍可能覆盖其他程序的修改，并提供不覆盖原文件的下载副本。保存前先把当前项目草稿保存在独立 IndexedDB，写回失败或冲突时保留草稿；可下载的原文件备份由 `browserProjectFileTarget` 创建。

草稿键为 `details.sessionId`，宿主可保存这一标识，在恢复入口使用 `openProjectDraftDatabase` 和 `loadProjectDraft`。本控件不自动发现或清理草稿，也不在每次编辑时自动持久化；只有显式保存前会持久化当前项目字节。保存的项目字节保留已有未知资源，不能单独恢复未写入项目的撤销/重做历史。若宿主另有会话自动保存，应继续保留并独立处理其恢复。

测试在 `sw` 下运行：先构建内核，再设置 `MAILUO_PLAYWRIGHT_MODULE` 并执行 `node tests/browser/project-file-controls.cjs`。测试实际点击控件，覆盖默认视图、文件输入回退、未保存确认与键盘取消、下载副本、未验证快照只读、V3 拒绝、OPFS 写回、外部修改冲突、备份下载、保存期间继续编辑及语境、引文、未知字段保留。测试页不代表主界面已完成接线或整条保存流程已验收。
