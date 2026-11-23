已完成共享关系参与者改接，并提交至 `d0fe47893c1cb41dc66caf75bd8ee3da447d4880`。这是开发自测结果，仍需独立验收。

工作树为 `D:/Grad/mailuo/_work/editor-relation-reference-20261123`，起点核实为 `0ac2ec19767f50f5eb0907268f8c37a170660731`。当前会话具有完整文件系统和网络权限；会话未暴露可核实的模型名称与推理强度。

本次修改了 6 个授权文件：

- [App.tsx](D:/Grad/mailuo/_work/editor-relation-reference-20261123/mailuo/sw/apps/web-react/src/App.tsx)：接入影响预览、逐项选择、草稿保留和过期检查，通过统一历史提交。
- [relation-participant-edit.ts](D:/Grad/mailuo/_work/editor-relation-reference-20261123/mailuo/sw/packages/workspace-commands/src/relation-participant-edit.ts)：规划各视图分支改接及局部样式清理；无法安全处理未知扩展时拒绝修改。
- [index.ts](D:/Grad/mailuo/_work/editor-relation-reference-20261123/mailuo/sw/packages/workspace-commands/src/index.ts)：导出规划能力，并检查 V3 常规事务是否新引入失效分支。
- [relation-participants-v3.cjs](D:/Grad/mailuo/_work/editor-relation-reference-20261123/mailuo/sw/tests/browser/relation-participants-v3.cjs) 和 [relation-participant-edit.test.mjs](D:/Grad/mailuo/_work/editor-relation-reference-20261123/mailuo/sw/tests/runtime/relation-participant-edit.test.mjs)：新增浏览器和内核专项。
- [relation-reference-v3.cjs](D:/Grad/mailuo/_work/editor-relation-reference-20261123/mailuo/sw/tests/browser/relation-reference-v3.cjs)：调整参与者影响断言，补全引文定位及摘录，并验证界面可读取摘录。

确定且唯一的替换会保留关系、显示和分支 ID；缺失或多处显示时由作者选择目标或暂不显示。移除可选参与者需要确认，关系与受影响视图作为一次操作撤销和重做。

**基线红灯**在产品源码修改前复现：两层均已有替换节点显示，但界面提示“已有图层的关系显示仍使用该参与者”，保存未完成。固定样本 SHA-256 为：

- 确定改接：`f2ba75526dfa96712de8bb06c8b921a1ab49d25e8a693c0bcb3597125a369735`
- 缺失及多显示：`12aa9c6955a2e6c3934fbf1964df05e39adf903e39b9a99d5d13aaafe6c31bda`

[红灯日志](D:/Grad/mailuo/_work/editor-relation-reference-20261123/mailuo/sw/evidence/relation-participants-20261123/baseline-fixed/result.log)和[截图](D:/Grad/mailuo/_work/editor-relation-reference-20261123/mailuo/sw/evidence/relation-participants-20261123/baseline-fixed/baseline-or-failure.png)已保留。

验证在 `mailuo/sw` 下执行：

- `node tests/browser/relation-participants-v3.cjs`：通过两层改接、两层详情、一次撤销重做、项目副本重开、缺失及多显示选择、取消、可选角色移除和另页修改后的过期预览。
- `node tests/browser/relation-reference-v3.cjs`：通过修订后的引用专项及有效引文显示检查。
- `node tests/browser/layer-content-history-v3.cjs`、`node-delete-history-v3.cjs`、`project-saved-recovery.cjs`：均通过。
- `node tests/runtime/relation-participant-edit.test.mjs`：4/4 通过。关系删除、关系草稿、跨层候选和统一历史相关测试通过；旧分支改接测试的 19 个其他用例通过。
- `node node_modules/typescript/bin/tsc -p tsconfig.build.json` 和 `node node_modules/typescript/bin/tsc --noEmit -p apps/web-react/tsconfig.json`：均通过。提交前 `git diff --check` 及暂存区检查通过。

完整 `relation-reconnect.test.mjs` 为 **19/20**：旧项目文件用例要求直接编辑旧版本项目，当前 CLI 要求先迁移。我在本工作树证据目录中导出精确基线并复跑该用例，得到相同失败；该失败未计为通过。此前记录的 `authored-style-app.cjs` 旧导入前提失败也未计为通过，本轮未修改或重跑该脚本。

专项重试保留在[证据目录](D:/Grad/mailuo/_work/editor-relation-reference-20261123/mailuo/sw/evidence/relation-participants-20261123)：一次引用测试因断言查找了错误的界面区域而失败，改为在实际的“引用与版本证据”区域验证同一摘录后通过；一次新专项因在撤销前操作图层显隐而多产生历史步骤，调整操作顺序后通过。两次原日志和截图均保留。

提交钩子提示工作树没有 `tools/engineering_quality.py`，因此该工程检查未运行。提交后仅剩未跟踪的 `mailuo/sw/evidence/`；证据和基线复现副本均未提交，自行启动的服务已停止。