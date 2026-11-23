# 共享关系参与者改接独立验收报告

日期：2026-11-23。验收提交：`d0fe47893c1cb41dc66caf75bd8ee3da447d4880`。设计依据：`D:/Grad/mailuo/_work/RELATION_PARTICIPANTS_DESIGN_20261123.md`。独立 detached 工作树：`D:/Grad/mailuo/_work/qa-relation-participants-d0fe478`，工作目录 `mailuo/sw`。产品源码和已有测试未修改，`git status --short` 仅显示未跟踪的 `evidence/`。本会话权限为完整文件系统访问、无需审批；没有修改安全设置。使用指向 `D:/Grad/mailuo-bootstrap/mailuo/sw/node_modules` 的 junction，Vite 缓存放在本验收目录；本次启动的服务已停止。

## 结论

固定的共享关系参与者改接、选择、移除、并发保护以及第一批关系引用回归，在本次实际执行的路径中通过，未发现阻断缺陷。旧 `relation-reconnect.test.mjs` 完整运行仍为 **19/20**：旧项目直接编辑用例被迁移要求拒绝，未计作通过。开发报告称精确基线有相同失败，本次独立验收未复跑基线，不能据此独立确认归因。

浏览器操作由 Playwright 操作本机 Edge 的无头浏览器，所有缓存读取和控件点击均针对实际应用；这不是人工桌面逐步验收。打开项目使用浏览器文件输入回退，未验收系统原生文件选择器。本次结论限于下述场景和执行的测试，不代表完整编辑器、所有数据扩展或所有浏览器已验收。

## 本次独立执行

`independent-browser.cjs` 以候选提交的专项脚本为基础，在独立目录复制并增加取消后参与者草稿检查、选择和移除后的整个工作区精确比较、下载文件落盘哈希及预览截图；操作流程沿用专项，不是重新独立设计的浏览器脚本。它在隔离浏览器上下文中实际执行，最终 `independent-browser-rerun2/result.log` 退出 0：

1. 两层各有甲、乙、丙节点显示并具有不同坐标与关系样式；同一关系 R 被两层显示，另有关系 S、来源与有效引文。乙改丙后，两层各自接到本层丙，关系、显示、分支 ID 和局部样式不变，节点显示与坐标、S、来源、来源版本及引文不变。一次撤销恢复整个工作区，再一次重做恢复修改；下载后在新浏览器上下文导入并核对关系、视图、来源和引文，两层关系详情均可见丙。
2. 通信层缺少丙、人物层有两处丙显示。预览列出视图、图层、角色和原参与者；取消后表单中丙及文本草稿保留、整个工作区不变。重新预览并选择通信层暂不显示、人物层指定第二处后，整个工作区比较确认只发生预期的关系修订、草稿字段、对应分支与相应分支样式变化，节点显示不增不动；一次撤销恢复。见 `independent-impact-choices.png`。
3. 移除可选作者角色时，两层影响在确认前列出；确认后整个工作区比较验证只移除该角色、其分支及分支样式，关系修订增加一次，其余数据保持；一次撤销恢复。见 `independent-removal-preview.png`。
4. 选择预览时，另一标签页修改丙的记录；提交旧预览时显示工作区已变化，输入保留且另一标签页的工作区未被覆盖。见 `stale-preview.png`。

独立编写 `independent-kernel.mjs`，不使用上述专项的断言流程。其固定输入额外包含独立关系 S 的一个既有无效分支。直接 `relation.upsert` 在未修正 R 的显示分支时被拒绝且输入不变；规划的完整事务成功改接两层，S 和其既有无效分支保持不变，一次撤销和一次重做均与整个输入和输出快照一致。给被改接分支添加未知扩展时，规划明确报“未知扩展”且不修改输入。`independent-kernel-result.log` 退出 0；前后快照与哈希均保留。这检查了一个无关旧问题和一种未知扩展，不代表所有扩展组合均已覆盖。

浏览器脚本初次运行有两次验收脚本断言错误，原始日志、输入和截图保留：第一次整对象比较漏计关系 revision 增量；第二次把添加参与者下拉框的空值误当作丙草稿丢失，实际表单用参与者标签显示丙。修正期望为 revision 增量和“移除收件人「丙」”按钮后最终通过。`independent-browser-revision1.cjs` 保留第二次运行的断言；第一次错误输出在 `independent-browser/result.log`。

## 重跑候选已有专项

所有命令在独立工作树的 `mailuo/sw` 下执行；各命令原始输出和退出码分别在 `evidence/independent-participants/<脚本名>/`。

- `node tests/browser/relation-participants-v3.cjs`：退出 0，开发专项所有断言通过。其结果和上面增强脚本是同源流程，应避免重复计算为两套独立设计。
- `node tests/browser/relation-reference-v3.cjs`：退出 0；覆盖二维、三维画布引用和新建、候选取消、共享编辑、局部样式、历史、下载重开和陈旧选择；脚本检查“引用与版本证据”区域包含有效引文摘录“甲乙来信”。
- `node tests/browser/layer-content-history-v3.cjs`、`node tests/browser/node-delete-history-v3.cjs`、`node tests/browser/project-saved-recovery.cjs`：均退出 0。
- `node tests/runtime/relation-participant-edit.test.mjs`：4/4 通过，包括缺失多显示、未知扩展和既有无效分支等用例。
- `node tests/runtime/relation-reconnect.test.mjs`：19/20，1 失败。失败用例 `a project file can preview, save a copy, reopen and undo the same reconnection` 得到 `old project workspace must be copied to the current version with migrate-project before editing`，详见该测试的 `result.log`。其余 19 例成功，但整个专项没有通过。
- `node node_modules/typescript/bin/tsc -p tsconfig.build.json` 和 `node node_modules/typescript/bin/tsc --noEmit -p apps/web-react/tsconfig.json`：均退出 0，输出分别为 `build.log` 和 `web-typecheck.log`。

服务在 `apps/web-react` 下通过 `node ../../node_modules/vite/bin/vite.js --config ../../evidence/independent-participants/vite.qa.config.mts --host 127.0.0.1 --port 5192 --strictPort` 启动；浏览器环境变量为 `MAILUO_BASE_URL=http://127.0.0.1:5192/`、`MAILUO_PLAYWRIGHT_MODULE=C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core`，每个运行设置独立的 `MAILUO_BROWSER_EVIDENCE`。`run.py` 记录批量重跑的命令与环境。截图和日志保留在各运行目录中。

## 输入与输出

完整 SHA-256 清单见 `sha256.txt`。关键文件：

- 确定改接输入 `independent-browser-rerun2/input.mlproj`：`f2ba75526dfa96712de8bb06c8b921a1ab49d25e8a693c0bcb3597125a369735`。
- 缺失与多显示输入 `independent-browser-rerun2/ambiguous-input.mlproj`：`12aa9c6955a2e6c3934fbf1964df05e39adf903e39b9a99d5d13aaafe6c31bda`。
- 实际下载副本 `independent-browser-rerun2/downloaded.mlproj`：`8f3254a20bc9c9448aad1c5dee6f2433cc0450977925f1f0a39500ae604a33dd`。
- 独立命令层输入、输出 `independent-kernel/before.json`、`after.json`：分别为 `ec7b0bbedae46e7035ce07be76777cbb7f1409050e03537e20701b48909f6b02`、`01c34a1651ab1546eeab73fb9662a30f5173a34ea800ee24334d0942ad2b90ca`。
- 第一批引用专项输入 `relation-reference-v3/input.mlproj`：`b0f9420e96aaa05402bc23407ace54728a8cdb004e6dbbc93cebc2e8fe1fba72`。
