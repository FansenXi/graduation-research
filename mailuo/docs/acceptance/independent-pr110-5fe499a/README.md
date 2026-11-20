# PR #110 V3 图层深度与统一复制独立复验

被测精确提交为 `5fe499a981d3969e4faceda12af4ef08ac211a86`。它相对 `9eece2546d31a902f911664b9a4413444e92769e` 只修改一个测试名称，产品源码无差异。独立 worktree 核心构建通过；串行运行四个定向运行时测试文件，24/24 通过。独立脚本最终运行 `run-2/results.json` 为 5/5。

| 检查 | 独立预期与实测 |
| --- | --- |
| 复制新层深度 | 原层深度为 0、-5.5，新层只给 ID、名称和显隐时，复制预览返回 `new-layer-depth-required` 并拒绝提交；深度值无效也拒绝。经正式规划器得到的新层深度为 -11，复制后的两个节点投影 Z 均为 -11；一次撤销、重做分别恢复前后完整工作区。 |
| 待补全关系导航 | 实际删除 `person:b` 得到缺 recipient 的关系。`node:a:letters` 上的 sender、author 经 `display:letter:letters` 唯一导航到 `node:c:people` 的 carrier，反向也指回前者。关系、来源和引文按同一 V3 工作区提供；未显式启用 V3 待补全能力时不放宽校验。 |
| 统一复制与证据 | 将上述两个具体显示分别复制到两个新层，深度为 -11、-16.5；复制的关系保留缺项标记、字段、角色和未知扩展，新引文指向新关系，原引文、来源、来源版本、其他显示及关系显示不变。一次撤销、重做恢复两侧完整工作区。 |
| 无效和旧版标记 | V3 待补全标记与实际角色不一致时不产生有效路径；旧 V2 中完整关系的同名未知字段保持原样，伪造的缺项标记不能在默认严格查询中放宽约束。调用方只能在图与 Schema 确属已校验 V3 时启用 `allowIncompleteRelations`。 |
| 多候选顺序 | 没有已记录顺序的两个目标返回待选择；测试显式提供有效顺序时按该顺序选择。实际显示创建顺序的采集、持久化和全部入口接线仍未实现，不从数组顺序推断。 |
| 旧读取器与降级 | #94 的旧 V2 读取器拒绝 V3 工作区及归档；带深度的 V3 拒绝降到 V2。早期内部 V3 构建 `90c2082` 可读同一数据，但将层深投影为 0、0；当前版本按 V3 能力投影为 0、-5.5。不能把该内部快照当成支持最终层深的读取器。 |

## 既有文件的只读迁移

两份既有 V2 `.mlproj` 和两份既有 V1 工作区文件由原位置只读，显式写入隔离目录的 V3 项目副本并重开。V2 项目迁移前后除格式版本外工作区相等；V1 工作区的记录、关系、来源和视图保留，项目中 `original/input` 与输入逐字节一致。旧 V2 项目读取器拒绝 V3 副本。每个原文件在迁移前后使用 SHA-256 核对：

| 既有文件 | 原件 SHA-256 |
| --- | --- |
| 研究笔记-甲.mlproj | `1227dab2db0bc9f1edfb12919b82b150a3068b20d5e7f31d09f9dc84672d709d` |
| 研究笔记-乙.mlproj | `becefab40d7c00e3ce1ca0e7ac495d3313b6cb5028cfc198ef97bfe9025e4e99` |
| clock-workspace.json | `3eed27b59b1d569de5acbe2dd7e3b0bd985011f2a1d1f5aae49fd54a3fe24d7f` |
| quadrature-workspace.json | `ab1b774dbfb4022285bb20ab95f93b673dcd862e3d6b2346dd2675a7b5977ee3` |

文件路径、条目数量、输出副本哈希和隔离副本目录见 `run-2/results.json`。用户案例内容及迁移副本未推送到验收分支；本操作不是冻结前保留的真实案例重建试验。

独立浏览器测试在版本化 hook 测试页中载入待补全关系，新增引文和新层；投影深度为 0、-5.5、-11。IndexedDB 刷新重开后的完整工作区与保存前相等，导出的命名快照保留待补全关系、来源和三条引文。数据见 `browser/observed.json`。该测试页只输出 DOM 属性，`browser/versioned-hook.png` 因此是空白页；它并非主界面截图，结果以数据对账为据。

主界面尚未接入版本化投影、深度新层规划和统一复制；不能据此声明 App 交互已通过。创建顺序 UI 和真实系统文件选择器也未覆盖。完整门禁由集成侧另行安排。

## 复现

在上述候选以及 `82b892a`、`90c2082` 旧读取器的独立工作树编译核心，然后从 QA 工作树 `mailuo/sw` 运行：

```powershell
$env:MAILUO_PRODUCT_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_pr110_5fe/mailuo/sw'
$env:MAILUO_OLD_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_pr94/mailuo/sw'
$env:MAILUO_OLD_V3_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_pr102_90c/mailuo/sw'
$env:MAILUO_PRIVATE_OUTPUT='D:/Grad/mailuo-v1-g1-independent-qa/_tmp_pr110_qa'
$env:MAILUO_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-pr110-5fe499a/reproduction'
node tests/browser/independent-pr110-depth-copy.cjs
```

定向运行时检查在候选 `mailuo/sw` 下执行：

```powershell
node --test --test-concurrency=1 tests/runtime/authored-pending-navigation.test.mjs tests/runtime/copy-versioned-workspace.test.mjs tests/runtime/authored-v3-layer-depth.test.mjs tests/runtime/authored-layer-navigation.test.mjs
```

浏览器版本化 hook 检查先在候选 `apps/web-react` 启动 Vite 端口 19286，再从 QA 工作树 `mailuo/sw` 运行：

```powershell
$env:MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core'
$env:MAILUO_EDGE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
$env:MAILUO_PRODUCT_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_pr110_5fe/mailuo/sw'
$env:MAILUO_BASE_URL='http://127.0.0.1:19286/'
$env:MAILUO_PENDING_FIXTURE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-pr110-5fe499a/run-2/pending-before.json'
$env:MAILUO_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-pr110-5fe499a/browser-reproduction'
node tests/browser/independent-pr110-versioned-hook.cjs
```
