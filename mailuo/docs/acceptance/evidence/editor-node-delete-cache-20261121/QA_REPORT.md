# 独立验收：节点删除与项目缓存恢复

## 结论

目标提交的指定节点删除、两层多角色关系、缓存重开、过期预览和只读保护场景通过本次独立验收。没有发现新的阻断缺陷。已有 #132（打开项目并编辑后下载副本被拒绝）不在本次测试中修复，不能据此宣称完整项目文件闭环通过。

验收对象为 `d5ff68fc6a109e68a45532c3f4b3bec5b63a44e5`，对照 `adf7d2998c51ea817d56a934b250f4f87b5f0777`。源码和现有测试未修改；独立 detached 工作树为 `D:/Grad/mailuo/_work/qa-delete-cache-d5ff68f`。测试脚本、输入和截图均位于本 evidence 目录。`mailuo/sw/node_modules` 是指向 `D:/Grad/mailuo-bootstrap/mailuo/sw/node_modules` 的 junction；未修改链接目标。

环境：Windows，Node.js 24.22.3，Edge 157.0.4341.42，playwright-core 1.65.1，Vite 7.3.8，headless Edge，1440×900，`http://127.0.0.1:5189/`。三维画布使用软件渲染。文件选择通过 Playwright 的浏览器文件选择接口完成，并非系统原生选择器验收。浏览器上下文均为测试隔离上下文。

## 独立构造的界面操作

以下脚本使用真实界面点击、输入、上传和下载；`__spatialDebug.diagnose()` 只用来读取画布节点位置以便鼠标点击，工作区缓存读取用于核对结果；仅只读场景按设计删除隔离上下文中的来源索引作为前置条件。

1. **通过：普通建网与删除。** `node evidence/independent-ordinary.cjs`，从主页新建，画布创建宋、周、秦，连线宋—周、宋—秦，登记来源。预览显示一条二元关系、一个相关节点和图层；取消前后工作区及历史完全一致。确认删除周后，宋、秦、宋—秦、来源和其他显示原样保留；一次撤销恢复完整原始正文，一次重做重现删除结果，第二标签页重开后的正文与重做结果一致。证据：`independent-ordinary.cjs`、`independent-ordinary.log`、`ordinary-independent-preview.png`、`ordinary-independent-after.png`、`ordinary-independent-reopen.png`。
2. **通过：两层多角色及直接证据。** `node evidence/independent-multirole.cjs`，基于仓库两层样例构造输入：甲占发件人和作者，乙为必需的收件人；两层显示分支；含关系引文、指向乙的直接引文和甲的可选字段「联系对象」。预览列出保留并更新关系、收件人、保留甲、待补全、两个图层、来源、直接引文的第 26 页及字段名称，未在默认显示中暴露样例内部 ID。取消前后正文及历史一致。确认后，保留甲的两个角色及两层对应分支、关系内容、来源和关系引文；移除乙、乙的分支、直接引文和字段引用，关系标记收件人缺失。一次撤销后正文与导入后的完整正文逐项相等；第二标签页重开后正文与可写项目标记相同，并能继续编辑。证据：`independent-multirole.cjs`、`independent-multirole.log`、`independent-preview.png`、`independent-after.png`、`independent-reopen.png`。
3. **通过：过期预览。** 同一独立多角色项目，第一页预览删除乙，第二页将甲改名，第一页确认后显示工作区变化或重新预览提示；缓存中甲的新名称、乙、关系及第二页提交的整个正文和历史均保持。第二页刷新后仍可继续修改乙。证据：`independent-stale.png` 和上述脚本。
4. **通过：只读原样下载与缺失来源保护。** `node evidence/independent-readonly.cjs` 使用开发侧专项生成的带未核验命名快照的临时 `.mlproj` 副本，通过真实页面打开。编辑入口禁用，下载副本与输入逐字节相等；刷新后只读标记为真。只移除隔离 IndexedDB 中该项目来源索引并核对其他条目不变，刷新后仍只读，鼠标尝试点击禁用的记录按钮未改变任何缓存。证据：`independent-readonly.cjs`、`independent-readonly.log`、`readonly-independent-open.png`、`readonly-independent-missing.png`。

独立输入在运行前后计算 SHA-256：`qa-independent-input.json` 为 `668b1865dc64173d98b7cc119775a31b363e2b26dd8286400f371031c3e0a8f0`；`qa-independent-readonly.mlproj` 为 `abec43a3f3477d5be9cfa4c4d3c55f58bdce7d99deb362c4d0a469c30b64b170`。只读项目由开发侧专项从样例和真实命名快照编码生成；独立脚本使用其单独副本。两层 JSON 的输入源也保留在 evidence 中。

## 现有测试与构建

- **通过：** `node node_modules/typescript/bin/tsc -p tsconfig.build.json`、`node node_modules/typescript/bin/tsc --noEmit -p apps/web-react/tsconfig.json`、`node node_modules/vite/bin/vite.js build apps/web-react`。生产构建成功，Vite 提示部分包超过 500 kB。
- **通过：** `node tests/runtime/<name>.test.mjs`，依次为 `node-delete-linked`（17 项）、`node-delete-direct-evidence`（12 项）、`node-delete-completion-v3`（14 项）、`unified-workspace-history`（12 项）、`unified-history-hardening`（4 项），合计 59 项通过。
- **通过：** `node tests/browser/project-history-reopen.cjs`：导入、改名、重开、继续编辑及原输入字节；其输入 SHA-256 为 `b324026f5532456d76892417a412b34b254041a156fd9685df2415dc765098e2`。证据：`developer-reopen.log` 和 `developer-reopen/`。
- **通过：** `node tests/browser/project-readonly-guard-v3.cjs`：只读下载、刷新、缺失来源索引及缓存未变化。证据：`developer-readonly.log` 和 `developer-readonly/`。
- **通过：** `node tests/browser/local-snapshots.cjs`、`node tests/browser/workspace-history-cache.cjs`。前者包含异常会话和不支持字段的拒绝断言；后者包含缓存原子发布、跨标签冲突、重开及只读保护。证据：`developer-snapshots.log`、`developer-history-cache.log`。
- **通过（重试）：** `node tests/browser/node-delete-history-v3.cjs` 的完整普通删除、项目副本重开、多角色、缓存重开及跨标签过期预览均运行到 PASS。第一次运行在创建第二条连线时等待状态超时，截图显示第一条关系已建立、连线工具仍在选择起点；重试完整通过。此项记录为浏览器脚本间歇性失败，现有证据不足以归因产品缺陷。证据：`developer-delete.log`、`developer-delete/failure.png`、`developer-delete-retry.log`、`developer-delete-retry/`。

浏览器脚本通过环境变量 `MAILUO_BASE_URL=http://127.0.0.1:5189/` 和 `MAILUO_PLAYWRIGHT_MODULE=C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core` 指向隔离服务器和 Playwright；截图由 `MAILUO_BROWSER_EVIDENCE` 指定。服务器从本工作树的 `mailuo/sw/apps/web-react` 执行 `node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5189 --strictPort`。

## 代码及测试断言审查

- 删除前通过 V3 预览生成影响，检查当前工作区引用、缓存键、修订号和物化正文；确认时再次核对后进入统一历史。跨标签写入由历史存储在同一 IndexedDB 事务中同时比较旧工作区和历史并发布，陈旧修订返回冲突；独立双标签测试验证了用户可见结果。
- 缓存恢复只从会话校验输入剥离两个已知外壳标记，完整原缓存作为 baseline 返回；初始化及历史写入仍检查原始项目标记。未识别正文仍交给无损校验，现有异常会话测试实际运行通过；只读及丢失来源路径另由界面测试验证。
- 本提交的浏览器测试有固定角色、引用、层和标记断言，也比较完整重开正文和历史；它通过应用自身的物化函数读取缓存，单靠这一比较可能遗漏同时被读取与写入逻辑掩盖的问题。本次补充了界面文字、固定身份/角色断言、只读 IndexedDB 全条目比较和输入文件哈希。普通首次脚本失败应按上述记录保留，不把单次重试当作无波动证据。

## 本次范围之外

未验收系统原生文件选择器、完整项目文件编辑后下载闭环（已有 #132）、批量删除、关系单独删除、项目迁移或完整编辑器门禁；未运行其他工作树中的测试或改动其他工作树。
