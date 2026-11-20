# 项目文件主界面独立验收

2026-11-20，使用独立 detached worktree 检查 PR #121 的精确提交 `74008d13559cbdc52d4441cdd805085324447eec`，基线为 `327bc359eb3294c56d7089cc0a982848312fda37`。被测源码未修改；使用合成数据、隔离缓存和端口，Edge `157.0.4341.42`，Node `v24.22.3`。本候选存在导入后无法带走修改的 P1 阻断，暂不能通过整项验收。

## P1：导入后无法导出或创建项目副本

独立浏览器脚本通过界面依次导入四份不同的实际文件：0.5.1 JSON、0.5.1 ZIP、V2 JSON 和 V2 ZIP。四份均成功导入；分别把 `person:a` 改名并保存到本地缓存后，刷新仍可找回修改。“导出 ZIP”在编辑前、编辑后及刷新后均为禁用状态；使用“项目文件 → 创建项目副本 → 下载新项目副本”均显示“无法创建项目副本。请先确认工作区来源及版本”。普通用户无法通过这些界面操作带走修改，见 [#123](https://github.com/FansenXi/graduation-research/issues/123)。

`import-results.json`、四张 `*-blocked.png` 和 `*-before-cache.json` / `*-after-cache.json` 记录实际结果。四份输入的前后 SHA-256 均一致；按 ID 比较记录、关系、来源及两个视图，编辑只改变目标记录及其修订。V2 输入的完整原始工作区、引文、来源版本、未知字段和嵌入的原始材料在缓存中保持不变，但尚无法由界面导出。

当前修复目标是将实际存在的旧项目显式、无损地复制迁移到统一当前工作区及 `.mlproj`，保留原件、来源、附件、引文、未知字段和原包字节；无法安全解释的内容须明确阻止。这四条红灯记录的是本候选的实际用户阻断，不要求长期保留多套旧格式编辑或写回实现。

## 已测通过的切片

- 候选自带的 `project-file-main.cjs` 通过：创建和下载项目、打开时分离旧工作区及快照 slot、未应用表单草稿与页面离开提示、本地缓存文案、未验证快照项目刷新后只读、两标签编辑冲突、准备时并发写入、V3 项目被控件拒绝。脚本还检查 V3 当前工作区切到 V2 项目后，旧缓存中的版本、待补全关系标记、视图和未知根字段仍在；这些是脚本实际逐项核对的字段。[日志](main.log)及相关截图保存在本目录。
- 独立 `independent-project-roundtrip-74008d1.cjs` 使用带语境、引文、来源版本、原始材料、二进制附件、未知资源和清单扩展的 V2 `.mlproj`。在真实 App 修改 `person:a` 后，下载项目副本；刷新后重新选择原项目生成恢复副本。两份结果的完整工作区与手工构造预期逐字段一致，附件、未知资源、原始输入字节及除工作区尺寸和摘要外的清单均保持；旧缓存及其命名快照仍可找回。原项目文件 SHA-256 为 `7d9e183c3aa00bbed1d083776dd2c97135f17befab13f5f17e4a53afd572214b`，操作后不变。副本、恢复副本及 [结果](roundtrip-results.json)随报告保存。
- 同一独立脚本在三维打开含未验证命名快照的项目并刷新：记录、关系、画布建点、图层编辑及保存本地缓存按钮均禁用。实际点击画布并等待 1.8 秒后，本地缓存与打开后逐字段一致；对象详情没有编辑或删除入口。`independent-readonly-3d.png` 为实际截图。
- `project-file-controls.cjs` 和 `project-create-controls.cjs` 通过，覆盖文件输入回退、注入的真实 OPFS 句柄写回、外部修改冲突、保存前备份、失败后草稿恢复、新建副本及不透明资源恢复。这两项运行在控件测试页，结果不能代替 App 接线验收。
- 核心 TypeScript 构建通过；串行运行项目容器、会话、写回、V3 容器及 CLI 五个 Node 测试文件，共 6 项通过，见 [日志](runtime.log)。V3 容器和 CLI 的通过不改变当前 App 控件明确拒绝 V3 项目的结果。

首次导入复现脚本误将工作区图快照总修订预期为不变，实际一次记录修改使其加一。首次测试断言失败及截图保存在 `script-attempt1-assertion/`；修正预期后完成四种输入的检查。项目往返夹具最初包含不合法的显式空 `provenance` 数组，现有校验在浏览器启动前拒绝；移除该可选字段后使用有效夹具复跑，见 `fixture-preflight.log`。这两次均为测试材料问题。

系统原生文件选择器尚未操作；本次使用文件输入和注入的 OPFS 句柄。源文件最终检查与替换之间的跨程序竞态仍受系统能力限制，不能据此声称强原子写回。真实用户项目及冻结前保留的案例重建未在本次运行。

## 复现

准备精确提交的独立 worktree 和依赖后，从其 `mailuo/sw` 执行：

```powershell
node node_modules/typescript/bin/tsc -p tsconfig.build.json
$env:MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core'
$env:MAILUO_EDGE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
$env:MAILUO_PROJECT_MAIN_PORT='19886'
$env:MAILUO_PROJECT_MAIN_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-project-main-74008d1/reproduction'
node tests/browser/project-file-main.cjs
$env:MAILUO_PROJECT_UI_TEST_PORT='19889'
node tests/browser/project-file-controls.cjs
$env:MAILUO_PROJECT_CREATE_TEST_PORT='19890'
node tests/browser/project-create-controls.cjs
node --test --test-concurrency=1 tests/runtime/project-container.test.mjs tests/runtime/project-session.test.mjs tests/runtime/project-writeback.test.mjs tests/runtime/project-v3-completion.test.mjs tests/runtime/project-file-cli.test.mjs
```

另启动被测 worktree 的 Web 服务，例如在其 `mailuo/sw/apps/web-react` 下执行 `node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --port 19887 --strictPort`；随后在 QA 工作树的 `mailuo/sw` 执行：

```powershell
$env:MAILUO_TARGET_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_pr121_740/mailuo/sw'
$env:MAILUO_BASE_URL='http://127.0.0.1:19887/'
$env:MAILUO_BROWSER_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-project-main-74008d1/reproduction'
node tests/browser/independent-project-import-74008d1.cjs
node tests/browser/independent-project-roundtrip-74008d1.cjs
```

第一条独立脚本生成第二条所用的 V2 合成夹具；在本候选上它按四条阻断结果退出并返回非零状态。两条独立脚本及对应浏览器服务已在本次运行后停止。
