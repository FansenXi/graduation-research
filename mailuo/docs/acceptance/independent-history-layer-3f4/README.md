# 统一历史与按层删除关系内核预审

2026-11-20，独立 detached worktree 检查候选 `3f4ecbd6c96d99cfcebc46b4be576a6dd1ea469a`。本次使用合成数据，只构建内核并运行 Node 定向测试；被测源码未修改。已测范围内没有发现 P0/P1 阻断。该结论限于内核预审，不能代替主界面及持久化接线验收。

## 已检查行为

- 候选的 `history-relation-layer-deletion.test.mjs` 与 `history-async-capture.test.mjs` 共 6/6 通过：共享关系按层保留、独有关系与直接引文删除、阻断预览、V3 待补全关系的交错历史，以及异步准备和等待内存 store 原子提交时的请求篡改。
- 从 `relation-layer-delete.test.mjs` 按名称选取 10 项，10/10 通过：当前层显示删除、其他图层及资源保留、未知引用阻断、跨视图引用、不同资源的同名 ID、过期预览、V3 待补全关系和改接后的撤销。其他未选中的用例没有包含在此轮结果中。
- 独立夹具包含 `relation:letter` 在两层的显示、另一条 `relation:other`、两个来源、两条直接关系引文、无关记录引文和未知字段。6/6 通过：按完整工作区预期检查只删除 `display:letter:letters`，另一层显示、另一关系、来源和全部引文保留；较新且有效的关系与引文编辑使旧预览被拒；篡改异步预览候选或操作被拒；等待内存 store 原子提交期间，已准备的删除操作和候选变更不可修改；“改名 → 删除当前层关系显示 → 移动”及各自三次撤销、重做严格按顺序恢复。

独立夹具与预期写在 `tests/browser/independent-history-layer-3f4.mjs`，通过 `node --test` 运行；文件位于 QA 专用测试目录，未启动浏览器。预览摘要由被测接口提供以完成提交，正确的工作区预期则由输入夹具和明确操作构造。[运行输出](results.txt)列出每项结果。

## 尚待验收

实际 App 中的关系选择、逐条预览和确认、图层焦点、界面撤销以及操作过程中的真实用户反馈尚未检查。跨标签页 IndexedDB 事务、CLI 跨进程竞争及项目文件/附件的实际恢复不在本轮内存 store 和单进程验证范围内。未运行浏览器、全量门禁或用户保留的真实案例重建。

## 复现

在精确提交的独立 worktree 的 `mailuo/sw` 下：

```powershell
node node_modules/typescript/bin/tsc -p tsconfig.build.json
node --test --test-concurrency=1 tests/runtime/history-relation-layer-deletion.test.mjs tests/runtime/history-async-capture.test.mjs
node --test --test-concurrency=1 --test-name-pattern='deleting an unshared|all same-relation|other live resources|opaque references|invalid requests|cross-view link|source and relation|pending V3 relation|reconnect' tests/runtime/relation-layer-delete.test.mjs
```

再从独立 QA 工作树的 `mailuo/sw` 运行：

```powershell
$env:MAILUO_TARGET_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_history_3f4/mailuo/sw'
node --test --test-concurrency=1 tests/browser/independent-history-layer-3f4.mjs
```
