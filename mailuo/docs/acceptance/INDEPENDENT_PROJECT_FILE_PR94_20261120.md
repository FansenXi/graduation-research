# 项目文件与安全保存独立复验

记录日期：2026-11-20。复验 [PR #94](https://github.com/FansenXi/graduation-research/pull/94) 的精确 head `82b892a8a38cf9efebddf2ba671a544a517521d1`；复验结束时远端 head 仍为该提交。产品源码未修改。测试使用隔离 worktree、合成工作区、Node 24.22.3 和无头 Edge 157.0.4341.42；写入只针对本次新建的测试文件与浏览器源私有文件系统（OPFS）。

## 容器与快照边界

独立测试将 [V2 合成工作区](independent-project-file-pr94/82b892a-independent-v5/v2-original.json)显式导入 `.mlproj`，再使用 Python 标准库 `zipfile` 独立读取包内容和清单，核对每个资源的长度及 SHA-256。`workspace.json` 和 `original/input` 与输入字节完全相同；旧 V2 ZIP 解码器拒绝将 `.mlproj` 当作 V2 工作区包，项目解码器也拒绝将 V2 ZIP 当作 `.mlproj`。

另一个合成项目包含二进制附件、未知可选资源和此前从真实浏览器界面导出的命名快照。独立 ZIP 读取确认三个资源的原字节及未知元数据均保留；[清单与字节摘要](independent-project-file-pr94/82b892a-independent-v5/resource-zip-inventory.json)和[完整结果](independent-project-file-pr94/82b892a-independent-v5/independent-results.json)已保存。该用例的快照校验回调只接受先前已由浏览器校验的那份确切字节，不是通用无副作用快照验证器。

与 #87 的保护一致，直接把命名快照作为当前工作区导入项目被拒绝；含未验证快照资源的项目可读取和预览，并标注 `snapshots/browser.json` 未验证，但 CLI 的 apply 和 save 均拒绝，源文件摘要不变且未创建输出。[拒绝结果和前后摘要](independent-project-file-pr94/82b892a-independent-v5/snapshot-guard.json)。候选自带的浏览器测试另使用现有恢复器验证项目中的快照并检查篡改，但现有恢复器会写入 IndexedDB；正式接线仍需要无副作用的完整校验入口。

## 文件冲突、另存与失败恢复

| 操作 | 实际结果 |
| --- | --- |
| 外部变更后保存 | 已打开的真实 Node 文件被另一份合成项目改写后，保存返回 `ProjectSourceChangedError`；外部文件字节保持，草稿仍为 dirty，导出的草稿记录可恢复为 dirty 会话。[错误和摘要](independent-project-file-pr94/82b892a-independent-v5/source-conflict.json) |
| 另存到已有目标 | Node 目标返回 `EEXIST`；已有目标、源项目和待保存草稿均保持，草稿仍为 dirty。 |
| 另存到新目标 | 新文件成功创建并成为会话来源；源项目不变，二进制附件、未知资源及已知有效快照的字节保留，新会话状态为非 dirty。[结果](independent-project-file-pr94/82b892a-independent-v5/save-as.json) |
| 写流关闭前失败 | 通过包装真实 OPFS 写流，在写入后、关闭前注入异常；返回 `ProjectWriteError`、`not-committed` 和备份 ID，源文件与备份均为原件，草稿保持 dirty。 |
| 关闭成功但确认丢失 | 真实 OPFS 写流关闭后注入异常；返回 `unknown` 和备份 ID，原件备份、草稿保留且草稿仍为 dirty；检查源文件发现它已实际变为草稿。应由调用方提示检查源文件与备份。 |

浏览器的冲突、两种注入失败和草稿状态见[结构化记录](independent-project-file-pr94/82b892a-browser-independent-v3/browser-results.json)。这些是测试控制的失败，不是断电、网络文件系统或任意外部程序故障的证明。

## 浏览器下载与竞态

独立测试页在真实 Edge 中以点击触发下载，收到实际下载事件；Python `zipfile` 读取下载文件后确认其中是“未保存草稿”。对于已绑定源文件的会话，返回 `download-requested` / `unbound-download`，原来源未变、会话仍为 dirty；对于未绑定的新项目，下载后来源仍为 `unbound`、会话仍为 dirty。准备下载后草稿修订变化时，旧下载请求被拒绝。[下载结果和故障状态](independent-project-file-pr94/82b892a-browser-independent-v3/browser-results.json)、[测试页截图](independent-project-file-pr94/82b892a-browser-independent-v3/download-state.png)。测试页用于调用接口，不能当作产品 App 的保存提示或完整用户流程。

对真实 Node 文件目标进行一次受控竞态实验：在最终检查完成、实际 `rename` 前，通过测试包装器写入并读回另一份外部内容，然后让原有 `rename` 继续。外部内容已实际落盘，却被待保存草稿覆盖；返回能力为 `optimistic-check`、dirty 为 `false`，备份保存的是最初基线而非竞态中写入的外部版本。[三个文件的摘要与结果](independent-project-file-pr94/82b892a-controlled-race/race-result.json)。这验证了文档所述检查与替换之间的竞态；该适配器不能宣称提供原子条件替换。

## 复跑与边界

候选自带 6 项专项在本机全部退出 0：[容器](independent-project-file-pr94/82b892a/project-container.txt)、[CLI](independent-project-file-pr94/82b892a/project-file-cli.txt)、[会话](independent-project-file-pr94/82b892a/project-session.txt)、[真实文件写回](independent-project-file-pr94/82b892a/project-writeback.txt)、[浏览器草稿](independent-project-file-pr94/82b892a/project-session-browser.txt)、[浏览器写回和下载](independent-project-file-pr94/82b892a/project-writeback-browser.txt)。另外 `named-snapshot-cli.test.mjs` 和 `workspace-exchange-v2.test.mjs` 通过，内核构建及使用项目 `--strict` 配置的原生浏览器句柄类型检查通过。

初次独立 ZIP 读取时，测试脚本误将 Windows 下 Python 的中文标准输出按 UTF-8 解码，导致一项文本断言显示乱码；改用 ASCII 转义 JSON 后复跑通过，原始记录保留在 `82b892a-independent`，不是产品文件损坏。初次手工类型检查漏写项目的 `--strict` 得到 3 处类型错误；按项目的严格配置复查通过，不作为产品缺陷。

本候选尚未接入 App。用户磁盘上的系统文件选择器、完整关闭与恢复流程、断电和网络文件系统均未验证；浏览器备份依赖 IndexedDB 保留。图与旧工作区的后续版本分派、迁移及待补全关系还需与 #85 联合验证。

## 复现命令

以下在该候选的 `mailuo/sw` 构建；浏览器测试依赖本机 Edge 和 Playwright Core，使用独立端口与临时目录。所有输出目录应为新目录，避免覆盖证据。

```powershell
cd D:\Grad\mailuo-v1-g1-independent-qa\_qa_pr94\mailuo\sw
node node_modules/typescript/bin/tsc -p tsconfig.build.json
node node_modules/typescript/bin/tsc --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --lib ES2022,DOM --skipLibCheck tests/runtime/project-browser-types.ts
$env:TEMP='D:/Grad/mailuo-v1-g1-independent-qa/_tmp_pr94'
$env:TMP=$env:TEMP
$env:MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core'
$env:MAILUO_EDGE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
$env:MAILUO_PROJECT_TEST_PORT='19275'
$env:MAILUO_PROJECT_WRITE_TEST_PORT='19276'
foreach ($case in @('project-container','project-file-cli','project-session','project-writeback','project-session-browser','project-writeback-browser')) {
  node "tests/runtime/$case.test.mjs"
}
node tests/runtime/named-snapshot-cli.test.mjs
node tests/runtime/workspace-exchange-v2.test.mjs
```

从独立 QA 工作树 `mailuo/sw` 设置 `MAILUO_CANDIDATE_SW=D:/Grad/mailuo-v1-g1-independent-qa/_qa_pr94/mailuo/sw` 和新的 `MAILUO_QA_EVIDENCE`，分别运行：

```powershell
node tests/browser/independent-project-file-pr94.mjs
node tests/browser/independent-project-race-pr94.mjs
```

浏览器独立检查还需在候选 `sw/apps/web-react` 启动 `node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --port 19277 --strictPort`；在 QA 工作树设置 `MAILUO_BASE_URL=http://127.0.0.1:19277/`、Playwright、Edge 和新的证据目录后运行 `node tests/browser/independent-project-browser-pr94.cjs`。
