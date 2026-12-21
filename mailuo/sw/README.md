# 脉络编辑器源码

脉络软件及随附文档采用 [MITNC（MIT + No Claude）](../LICENSE) 自定义许可。Anthropic 员工和 Anthropic 旗下的 AI 模型不得使用本软件。第三方依赖和资料沿用各自许可，用户自己的项目内容不受此条款约束。

在此目录（`mailuo/sw`）使用 Node.js 22.12+ 和 npm。首次运行 `npm ci` 安装锁定依赖，再执行 `npm start` 构建并启动项目服务和编辑器。浏览器打开终端报告的地址，默认是 `http://127.0.0.1:5180/`。`npm run dev` 使用同一启动入口。重新构建当前源码并接续同一数据目录时，服务载入已有项目会话。

会话命令、MCP 配置和跨入口检查见 [CLI 与 MCP 接入](tools/project-client/README.md)。[项目文档入口](../README.md)列出当前架构、界面和验收材料。

## Windows 桌面候选版

[安装、构建和验收](../docs/客户端交付与验收.md)记录运行时来源、安装位置和复验命令。桌面版和命令行共用项目服务。

## V0.5 工程交接记录

以下内容记录早期实现与实验工具。启动本目录的源码使用上方的项目服务入口。

脉络是一套面向科技史研究、同时允许其他领域独立定义知识结构的多尺度关系网络编辑与探索系统。知识记录、关系角色、来源、显示视图和编辑版本分别存储；研究者可以通过自定义 Schema 与领域包扩展知识网络，不需要修改核心程序。

本次交付重点是能够脱离 React 独立验证的 TypeScript 内核、分片数据、数据维护工具、领域包交换及测试。React 工作空间已在 2026-11-18 的补充环境中完成依赖安装、类型检查、生产构建与浏览器冒烟/缩放细节实测；更早的“未构建、未做浏览器测试”说明已被本轮记录取代，完整结果见 `../TEST_REPORT.md`。同日完成的二维修复与三维渲染升级见 `ACCEPTANCE_STATUS_3D.md` 与 `../docs/3d/`：三维栈为 Three.js 0.187 + React Three Fiber 9 + postprocessing 6.39，主应用默认三维、可用 `?renderer=2d` 强制二维，另有 `/spatial.html` 独立验证切片与 `/spatial-bench.html` 压力基准。

## 目录

`packages/` 是与界面框架无关的核心；`apps/web-react/` 为正式 React 工作台源码；`apps/workbench/` 是旧的轻量调试界面，不作为正式前端验收对象；`domain-packs/history-of-science/` 是可维护的科技史领域包；`tests/` 包含内核、迁移、手势、布局、ZIP、数据校验和性能基准；`tools/` 提供旧数据迁移、分片追加与数据同步。

重点文档：

- `docs/V05_工程架构与实施记录.md`：架构约束、模块职责、投影与数据关系。
- `docs/V05_框架接入与交接操作.md`：独立环境启动、依赖配置、工作区文件交换。
- `docs/V05_验收矩阵与执行结果.md`：全部11项最终验收的完成边界。
- `docs/开题报告核心论述.md`：毕业选题的学术论述初稿。

## 离线检查

在工程根目录执行：

```bash
bash tests/run_offline_checks.sh
```

需要 Node.js 22+、全局 TypeScript 编译器和 Python 3。该脚本执行内核编译、全部内核与数据测试、分片审计、投影性能基准，并对 React 源码进行基础 TS/TSX 语法解析。语法解析脚本不安装 React 依赖，也不替代完整类型检查。

单独命令包括：

```bash
npm run test:core
npm run test:editor
npm run test:data
npm run test:performance
npm run audit:pack
```

`test:editor` 先编译内核，再运行 `tests/runtime` 中的全部 `*.test.mjs`；性能测试 `performance.test.mjs` 明确排除并通过 `test:performance` 单独运行。必需文件清单写在 `tools/test-editor.mjs`，缺失时不能静默通过。完整 `test:core`、依赖额外样本或环境的 CLI 专项和真实浏览器操作仍需分别运行。命令输出通过、失败、跳过和 TODO 数量：全部通过时退出码为 0，构建或测试失败为 1，有跳过或 TODO 时为 2，表示验收尚未完成。安装依赖后也可直接运行 `node tools/test-editor.mjs`。

其中的浏览器测试使用开发依赖 `playwright-core` 和本机 Microsoft Edge。若需复用另一个已安装的 Playwright 模块或指定 Edge，可分别设置 `MAILUO_PLAYWRIGHT_MODULE` 和 `MAILUO_EDGE`；模块或浏览器不可用时，相关测试会失败，需要配置环境后重跑。

## 正式 React 环境

依赖已安装并生成锁文件：从根目录执行 `npm ci`，再执行 `npm run build:core`、`npm run build:web` 和 `npm run dev`。2026-11-18 补充实测通过 React 类型检查、Vite 生产构建、系统 Edge 无头浏览器的冒烟回归与缩放细节断言；仍需完成真实触屏设备检查、相机动画打断专项、操作录屏与整体图谱性能确认后才能宣布 V0.5 最终通过。

## 数据与版本

首次交接使用的科技史数据保留了 V0.4 的67个对象、94条关系和7项来源。宏观与微观显示规则来自独立视图配置，未将可视坐标放进历史对象。运行时只接受现行 `mailuo-pack` 及 `mailuo-workspace` 协议，不保留旧格式的隐式兼容入口；`tests/fixtures/` 中的 V0.4 样本只用于显式迁移和回归测试。

本版本允许 JSONL 专题分片的增量维护与规范化工作区 ZIP 交换；ZIP 使用未压缩存储模式，并非通用任意压缩算法支持。新增历史主张应附带明确来源或维持待核验状态，程序不会把图谱上的连接自动升级为已经证实的历史因果关系。

### 工作区编辑命令目录

在 `sw` 构建核心包后运行以下命令。目录返回操作名和编辑输入的结构。字段、角色和对象引用仍须根据工作区实际校验。预览输出结构化差异，提交将完整结果写入一个新文件。

```sh
node tools/workspace-edit.mjs operations list --json
node tools/workspace-edit.mjs operations describe view.edit --json
node tools/workspace-edit.mjs preview --workspace BASE.json --operations EDITS.json
node tools/workspace-edit.mjs apply --workspace BASE.json --operations - --output NEW.json < EDITS.json
```

最后一行采用支持 `<` 的 Shell。PowerShell 可以使用 `Get-Content -Raw EDITS.json | node tools/workspace-edit.mjs apply --workspace BASE.json --operations - --output NEW.json`。工作区和编辑批次均可通过 UTF-8 标准输入提供，每次选择其中一项。

本地共享存储在新目录保留提交的版本。已有的工作区 JSON 可以作为初始输入。提交者使用 `store show` 返回的当前版号；另一进程先提交时，预览或提交将报告实际版号。使用同一预期版号、请求 ID 和操作重试，可以取回该请求已经提交的结果。

```sh
node tools/workspace-edit.mjs store init --store ./demo.store --workspace BASE.json
node tools/workspace-edit.mjs store show --store ./demo.store
node tools/workspace-edit.mjs store preview --store ./demo.store --expect-revision 0 --operations EDITS.json
node tools/workspace-edit.mjs store apply --store ./demo.store --expect-revision 0 --request-id review-1 --operations EDITS.json
```

共享目录使用支持同目录硬链接的本地文件系统，每次提交保存一个完整快照。请用工作区命令访问该目录。

编辑命令也接受 0.5.2 工作区：预览、写入及共享存储读取会校验工作区和交换资源，并保留原件快照、未知字段、来源版本与引文。编辑后的结果仍为 0.5.2；原件恢复使用交换工具的 `restore-original`。共享存储沿用既有 generation 版本和追加方式，校验来源快照已有的 SHA-256，存储外层没有新增内容摘要。

旧版编辑命令会拒绝对 0.5.2 工作区执行预览、应用和快照恢复。旧版 `store checkpoint` 会原样复制工作区并追加检查点，它不会识别或校验新版资源；操作新版共享目录时应使用新版命令。执行 `node tests/runtime/workspace-edit-v2.test.mjs` 可复核新版编辑与两份领域包；如需复现旧版命令的兼容边界，可设置 `MAILUO_PREV_EDIT` 指向旧版 `workspace-edit.mjs` 后运行同一测试。

可在本机测试浏览器与 CLI 编辑同一关系。先构建核心包，然后用环境变量 `MAILUO_SHARED_WORKSPACE` 指定上述共享目录的绝对路径。在浏览器应用目录 `apps/web-react` 使用 `vite --host 127.0.0.1` 或 `vite preview --host 127.0.0.1`，访问对应地址并加查询参数 `?shared-workspace=1`。此入口支持探索和修订现有关系。常规本地入口支持完整编辑表单。

关系保存时先读取共享工作区的已提交版本。界面显示共同基线、已提交值和当前草稿。作者确认后可同时保留各自编辑的字段，或在同一字段的冲突中选择其一。网络错误会保留当前草稿。用 `node tests/browser/shared-relation-edit.cjs` 可复现手写通信工作区、CLI 修改角色、浏览器保留说明及同字段冲突处理。

共享入口的「版本快照」可为当前版命名，并在恢复前查看将恢复哪些资源。恢复创建一个新版本，恢复前的版本仍可查。CLI 用 `store checkpoint`、`store preview-restore`、`store restore` 进行同样的操作，以 `store show` 查询当前版号及快照目录。
