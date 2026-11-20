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

## 正式界面接线

- 正式关系面板尚未接入。本切片的 `CitationEvidence` 接收来源、来源版本和引文映射，以及显式确认回调；它不要求修改 `GraphSnapshot`。
- 正式界面执行引文操作前，需要用现有 `preserveWorkspaceEdits` 将当前图与视图改动合入 V2 原始工作区，再调用 `decodeWorkspaceV2`、`prepareCitationBatchV2` 和结果校验，最后保存更新后的 V2 原始工作区。不得把新增语义写回 V1。
- 引文资源事务目前使用工作区文件或共享存储的版本记录；它不加入既有 `WorkspaceEditor` 的撤销栈。接入正式界面时需明确引文撤销、恢复和并发提示。
- V2 解码器继续原样保留旧的未知资源。执行引文操作时，资源解析器检查所需的结构和引用；无法解释已有资源时报告具体位置并停止该事务，不修改原件。
