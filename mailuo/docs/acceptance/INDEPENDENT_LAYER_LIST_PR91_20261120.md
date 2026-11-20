# 图层列表组件独立复验

记录日期：2026-11-20。测试 [PR #91](https://github.com/FansenXi/graduation-research/pull/91) 的精确 head `8b9167fd54b7d71fac9b757f3fe6a5dd14f90cbf`。在独立 detached worktree 运行其组件测试页面，Vite 使用 `127.0.0.1:19273`；浏览器为无头 Edge 157.0.4341.42，视口 1280×800。脚本通过组件测试页面提供的受控父组件改变输入，并使用鼠标和键盘操作实际渲染的按钮，逐条读取父组件收到的事件。所有测试数据为合成数据。

| 检查 | 结果 |
| --- | --- |
| 书签和键盘 | 初始一层时列表收起；Tab 可聚焦书签，Enter 可展开和收起，收起后焦点仍在书签。[收起截图](independent-pr91/8b9167f/one-layer-collapsed.png) |
| 自动展开一次 | 从一层变为两层时自动展开；手动收起后，再从一层变为三层，列表保持收起。[展开截图](independent-pr91/8b9167f/auto-expanded.png) |
| 选择与显隐 | Enter 选中隐藏的 `internal:layer:c` 后，该层仍为隐藏状态；Space 显示、鼠标再次隐藏均只发送该层的显隐回调，当前层仍为 `internal:layer:c`。[选中且隐藏截图](independent-pr91/8b9167f/selection-and-visibility.png) |
| 同名和排序 | 两个“人物”按当前顺序显示“同名第 1 个”“同名第 2 个”。键盘选中 `internal:layer:b` 并上移，父组件收到 `{id: internal:layer:b, index: 0}`，调整后顺序为 b、a、c，选中层保持 b；首层上移和末层下移禁用。可见文字、按钮无障碍名称和标题均未出现内部 ID。[排序截图](independent-pr91/8b9167f/after-reorder.png) |
| 编辑回调 | 单击第二个同名项的编辑按钮向父组件发送 c 的编辑回调；双击第一个同名项发送一次 b 的选择和一次 b 的编辑回调。此项只检查回调，未打开实际图层编辑器。 |
| 受控输入 | 在不更新属性的父组件场景下，选择、隐藏和排序操作均发送预期回调；组件仍显示原选中层、原显隐和原顺序。 |

上述检查通过，浏览器未报告页面异常。[逐阶段输入与回调](independent-pr91/8b9167f/results.json)。组件尚未接入 App；图层切换后的相机焦点、实际编辑、保存重开、不同视图之间的组件状态，以及整个 B02/B10 的用户流程仍须集成后验收。

复现：在该提交的 `mailuo/sw` 启动 `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 19273 --strictPort`。在 QA 工作树 `mailuo/sw` 设置 `MAILUO_PLAYWRIGHT_MODULE`、`MAILUO_EDGE`、`MAILUO_BASE_URL=http://127.0.0.1:19273/` 和新的 `MAILUO_BROWSER_EVIDENCE` 目录，再运行 `node tests/browser/independent-layer-list-pr91.cjs`。
