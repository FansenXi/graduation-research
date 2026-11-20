# 引文版本核对：V2 交接

本切片沿用引文核对内核，使用已批准的工作区 0.5.2、ZIP 2 和分片目录 0.6.0 保存来源版本及引文。来源版本的正文不可在原版本 ID 下改写；登记引文保持未确认，只有显式的 `citation.reverify` 才改变绑定并记录旧定位。旧版工作区命令拒绝这些新增操作，旧版会话和存储协议保持原样。

## 独立复验

从 `sw` 构建核心包，进入浏览器目录后启动 Vite：

```sh
node node_modules/typescript/bin/tsc -p tsconfig.build.json
cd apps/web-react
node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5191 --strictPort
```

打开 [引文核对示例](http://127.0.0.1:5191/citation-review.html)。该页面使用 [合成工作区样本](../../sw/apps/web-react/public/samples/citation-review-v2.json)，不包含真实史料。

1. 目标版本的段落顺序已变化；页面显示候选位置，目标正文不高亮。
2. 展开“查看旧版依据”，核对旧版正文与原定位。
3. 确认候选后，目标正文显示已确认位置；导出并重新导入工作区，旧定位和来源版本仍可回查。

核心与浏览器回归分别为 `node tests/runtime/citation-persistence-v2.test.mjs` 和 `node tests/browser/citation-review-v2.cjs`。浏览器测试可用 `MAILUO_BASE_URL`、`MAILUO_PLAYWRIGHT_MODULE` 和 `MAILUO_EDGE` 指定服务、Playwright 与浏览器。工作区命令目录使用 `node tools/workspace-edit.mjs operations list --json --version 2` 查看引文操作。

旧版正文不可得时保留原定位并显示无法核对；本切片要求旧版正文可查，且目标区间与摘录匹配后才能确认新绑定。旧定位本身失配时，用户仍可核对候选并显式修正；原定位保留在历史中。相同摘录有多处时，候选在用户选择前不高亮；确认后，绑定版本中的所选区间可高亮。偏移按 Unicode 码点计算，结束位置不含在区间内。

## 正式界面

在新格式工作区打开关系线，检查面板会显示「引用与版本」。读者可以按名称切换正文版本，查看旧版依据，对照上下文选择新位置。作者可以按名称选择来源、版本和页面，填写摘录后从原文匹配处登记引文。偏移量由系统计算。引文和页面的内部标识可以在技术信息中查阅。

「来源」目录可添加命名的正文版本和页面。再次添加版本时沿用上个版本的页面，修改后另存。新增页面的标识自动生成。旧工作区可通过「启用来源正文与引文核对」创建新格式副本。主页的「已保存的工作区」分别列出原工作区和新副本，按名称打开。支持来源版本的副本使用 0.5.2，导出为 ZIP 2。

每次保存先通过 `preserveWorkspaceEdits` 合并当前图和视图，再执行 `prepareCitationBatchV2`。通过校验后一次写入浏览器存储。无法解释的既有资源保留在原包并提示原因。普通图编辑的撤销会先检查引文和来源版本的引用，若将移除被引用对象，就保留该步之前的工作区。引文变更的旧定位可回查。共享工作区的引文编辑与本地统一撤销、恢复仍待验收。

正式浏览器回归使用 `node tests/browser/citation-main.cjs`。该用例经画布选中关系，验证段落换序、旧版查看、摘录登记、保存重载、交换包内容以及正文版本副本。使用合成文本，结论适用于核对和持久化行为。
