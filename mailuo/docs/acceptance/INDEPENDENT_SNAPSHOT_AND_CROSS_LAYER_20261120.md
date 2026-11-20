# 命名快照与跨层候选独立复验

记录日期：2026-11-20。本轮使用隔离工作树、合成数据和本机 Edge；下面的通过仅对应列出的检查。

## 命名快照 CLI 保护：PR #87

独立工作树检出的精确提交为 `5dd16ba8f7da1d1e85732066a26377c260acc258`，与复验时 PR #87 的 head 一致。Node 24.22.3、Edge 157.0.4341.42，服务端口 `127.0.0.1:19271`。运行前构建 TypeScript 内核。

分别创建无原件和含合成原件的 V2 工作区，使用两个新浏览器上下文，通过界面导入工作区、将甲改为“甲 · 独立核验”、保存命名快照并从菜单导出 ZIP。脚本从该 ZIP 提取原样 `workspace.json` 供 CLI 使用；它们是实际界面导出的快照，不是手工拼出的快照标记。浏览器能够导入原始快照；修改正文而不更新摘要后，界面拒绝导入。[快照菜单](independent-snapshot-pr87/5dd16ba/plain-snapshot-menu.png)、[篡改拒绝](independent-snapshot-pr87/5dd16ba/plain-checksum-rejected.png)。

两份快照的所测结果一致：

- CLI 的普通预览和无变化预览可用；有变化和无变化的 apply 均拒绝，JSON、ZIP、目录转换及新建 store 均拒绝，且不产生目标输出。
- 既有 store 可读取、可预览；apply 和创建检查点均拒绝，不创建下一代。
- 两种旧 store 边界均可只读预览但拒绝恢复写入：当前代是命名快照、目标代普通工作区；当前代普通、目标代是命名快照。两种情况下原有两代字节保持，不创建第三代。
- 原件提取与输入哈希核对通过：有原件时提取原始合成字节，无原件时提取输入 JSON 原样字节；输入 JSON 和 ZIP 均未改变。

[完整结果与摘要](independent-snapshot-pr87/5dd16ba/results.json)、[无原件快照](independent-snapshot-pr87/5dd16ba/plain-browser.json)、[有原件快照](independent-snapshot-pr87/5dd16ba/origin-browser.json)。JSON 输入的 SHA-256 分别为 `0fb987d855a055204783dfde7ae7e16c6a2169df41f1cb70fd2170140db050b1` 和 `3b22cfae9aec9596f38bff238438e88d1a9c7afba103eae399ed47826146cfa2`。

本轮没有独立复跑普通 V2 包、未知扩展、目录索引重建或浏览器恢复到新工作区；这些不能由以上结果推断。此前 `553baf3` 的记录保留用于追溯，不代替本次新 head 结果；其首轮因验收脚本没有解析 CLI 的多行 JSON 而中断，属于测试脚本错误。

## 跨层候选和会话深度：PR #88

PR 远端 head 为 `465f031a56819601a7f9a1d7a011dec67085056e`；独立工作树使用本地提交 `3857246ca3d72f6d525f1ca23dfbe1c5dafb5e69`。两者的完整 Git 树均为 `c7bea85c2cc16a890cb3e24327816f3060437922`，父提交均为 `b0035fdcc3a31ce63bb8020aa7e005c8bb33c718`，因此所测文件内容一致。核对依据分别为 GitHub Git commit API 的 `tree.sha` 和本地 `git rev-parse '3857246^{tree}'`。此检查直接调用构建后的接口，不是浏览器界面验收。

使用[编辑器专项合成样本](independent-editor-g1-evidence/b0035fd-v2/fixture.json)，明确将 `node:b:letters` 设为手稿层显示，并独立列出预期：

- **通过：** 从 `node:a:letters` 查到两条关系各自的 `node:b:letters`，发件人、收件人、作者及分支 ID 与样本一致；从乙反查能回到甲。乙的人物层另一次显示和甲未绑定的另一次显示不继承这些分支。版本化引文检查保留其引用与定位结果；查询没有自动创建导航映射或修改视图、关系和证据。
- **通过：** 会话隐藏目标层时仍返回候选并标记目标不可见；调整层顺序和节点坐标不改变候选身份。单值 `source_id` 指向缺失来源时，该关系返回 `relation-invalid` 原因。
- **通过：** 显式传入通信层深度 `3`、人物层 `-7`、手稿层 `-11` 后，节点和关系汇点分别使用各自层深度，关系分支连接预期的汇点与手稿层乙；未指定时层深为 `0`，未知图层深度被拒绝。
- **失败：** `relation:review.fields.source_ids` 包含 `source:review` 和 `source:archive`。删除图中的 `source:archive` 后，查询仍返回该关系候选且 `issues` 为空，未提示来源数组中的失效引用。该关系另有引文 `citation:review`，其定位核验为 `verified` 只说明该引文的定位与其自身来源正文匹配，不能说明缺失的 `source:archive` 有效。[实际返回](independent-pr88/3857246-tree-c7bea85/missing-array-source-result.json)、[完整结果](independent-pr88/3857246-tree-c7bea85/results.json)。

本候选尚未接入界面导航或持久化层深；不能将接口结果当作真实画布的跨层导航、图层焦点或保存重开验收。缺失来源数组的诊断问题已交由开发者修复，PR 暂不合入。

### 新 head 复验

PR #88 更新后的远端精确 head 为 `36351bba0559905e01c4a5c6268e7a51cab0b070`，GitHub 返回的完整树为 `33c9616ddae6b6b0693efa61651da6596ac7b8a6`。独立隔离工作树检出的本地提交 `514c572b55b02036f7c461ec5d638ce468d8a3a2` 具有同一个完整 Git 树；本次执行的是该树的构建结果。此前 `465f031` 的失败记录仍保留，不能用旧 head 的结论代替本次复验。

构建内核后，7 项独立契约检查全部通过：[结果](independent-pr88/36351bb-tree-33c9616/results.json)。

- 上述 `source:archive` 缺失时，相关 `relation:review` 不再生成候选，诊断指出 `source_ids` 和缺失的来源身份。[实际返回](independent-pr88/36351bb-tree-33c9616/missing-array-source-result.json)。空字符串、空值、数字条目及来源对象身份不匹配也分别产生诊断。
- 普通 `tags` 数组包含不存在的 `source:not-a-reference` 时，两条关系候选仍正常返回，标签保持原值。该对照表明普通数组不会因内容形似来源 ID 而被当作来源引用。
- 双向候选保持显示、参与者、角色和分支 ID；同一对象其他显示不继承关系。引文定位、隐藏状态、单值缺失来源诊断、显式层深和关系分支端点均符合所列预期；查询没有修改输入，也没有自动建立导航对应。

调用方仍须保证 graph、schema、完整引文索引和来源版本来自同一一致修订；本接口没有共同修订信息，无法自行证明这些输入同源或索引完整。此复验只覆盖接口，界面导航、持久化层深与真实项目仍待验。

## 复现入口

脚本位于 `sw/tests/browser/independent-snapshot-pr87.cjs` 和 `sw/tests/browser/independent-cross-layer-pr88.mjs`。将 `MAILUO_CANDIDATE_SW` 指向各候选的隔离 `sw` 目录，先运行其中的 `node node_modules/typescript/bin/tsc -p tsconfig.build.json`。快照脚本还需要在候选 `apps/web-react` 启动独立端口 Vite，设置 `MAILUO_BASE_URL`、`MAILUO_PLAYWRIGHT_MODULE`、`MAILUO_EDGE` 和一个全新的 `MAILUO_BROWSER_EVIDENCE` 目录；跨层脚本只需要候选目录和新的证据目录。两者从独立 QA 工作树的 `sw` 运行。脚本以 `wx` 防止覆盖已生成的快照证据。
