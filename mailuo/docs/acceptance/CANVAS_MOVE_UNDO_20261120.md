# 画布拖动与撤销检查

2026-11-20，候选提交 `ea39ad2614885450a9afdeba1b64ab38b04a85f7`，Windows Edge 无头浏览器，1440×900，分别运行二维与三维。关联 [#115](https://github.com/FansenXi/graduation-research/issues/115)。

测试导入两层样例，同一对象在通信层和人物层各有一次显示。启用移动工具，拖动通信层的显示，导出 ZIP 并逐项检查：被拖动显示的位置已改变，另一次显示、全部关系、来源与其他视图保持不变，拖动时相机目标未发生平移。再次拖动时按 Esc，导出的视图与第一次拖动后保持一致。

二维与三维均在下一项断言失败：顶部“撤销”按钮在拖动后处于禁用状态，因此尚未测到一次撤销、重做和重开。初步定位为拖动写入视图历史，而顶部按钮只读取图数据历史。交错修改图和视图时的撤销顺序还需单独验证。

实际截图：[二维](evidence/canvas-move-undo-ea39ad2/move-undo-2d.png) · [三维](evidence/canvas-move-undo-ea39ad2/move-undo-3d.png)。测试不会修改样例文件，浏览器工作区与导出文件均为临时数据。

复现时启动本工作树的 Web 开发服务，设置 `MAILUO_BASE_URL` 指向该服务；安装 Playwright 与 Edge 后执行：

```powershell
$env:MAILUO_RENDERER='2d'
node tests/browser/canvas-move-tool.cjs
$env:MAILUO_RENDERER='3d'
node tests/browser/canvas-move-tool.cjs
```

本机使用 `MAILUO_PLAYWRIGHT_MODULE` 指向本地 Playwright 安装。两次均得到 `AssertionError: the main undo action must target the latest node drag`，实际值为 `false`、预期值为 `true`。测试先于修复提交；它目前是预期失败的验收用例。

## 交错编辑与撤销顺序

二维浏览器先将共享对象“甲”改名为“甲修订”，再单击通信层中的具体显示、启用移动工具并拖动。点击顶部撤销后，导出的对象名称实际变回“甲”，显示坐标仍为 `(88.94736842105263, 67.36842105263158)`；正确结果应保留“甲修订”并将显示坐标恢复为 `(10, 20)`。这说明现有入口确实撤销了较早的记录修改，未撤销最近的拖动。

`node tests/browser/canvas-undo-order.cjs` 固定该场景和独立预期，目前在对象名称断言处失败；关系、来源及另一显示的后续断言尚未执行。该测试先单击具体显示，以绕过下述已登记问题。

统一操作历史的类型契约和五组内核测试先行写在 `packages/workspace-commands/src/history-contract.ts` 与 `tests/runtime/unified-workspace-history.test.mjs`。2026-11-20 核心 TypeScript 构建通过，运行 `node --test tests/runtime/unified-workspace-history.test.mjs` 得到 0 通过、5 失败：历史服务工厂尚不存在。这是接口尚未实现的红灯，不代表已验证任何历史行为。[测试输出](evidence/unified-history-red.txt) · [操作历史契约](../architecture/WORKSPACE_OPERATION_HISTORY.md)。

独立审查后，测试改为根据原始夹具与明确操作构造完整预期，补充晚重试、两个客户端竞争及待补全关系删除和引文复制的顺序。新版运行结果为 2 通过、7 失败：两项通过只确认普通命令、删除及复制夹具可由已有命令执行；其余因历史服务尚不存在失败，未证明历史行为通过。[新版红灯](evidence/unified-history-red-v3.txt)。

随后补充图层排序、关系修改和复合创建交错操作；复制计划及基线篡改；同一请求并发重试和同 ID 不同内容竞争。结果为 2 项夹具前置通过、10 项因历史服务或内存 store 尚不存在而失败。[最新红灯](evidence/unified-history-red-v4.txt)。这些测试目前仍不覆盖实际 IndexedDB/CLI 跨进程竞争，也不证明 `.mlproj` 附件或项目文件中的历史跨进程恢复。

## 搜索选中后直接拖动

二维浏览器通过搜索选中同一对象并修改名称后，直接拖动画布上可见的显示，界面提示“部分选中节点当前不可见”，操作未提交。[实际截图](evidence/canvas-move-undo-ea39ad2/search-edit-drag-2d.png) · [#117](https://github.com/FansenXi/graduation-research/issues/117)。重新单击画布中的具体显示后可以完成拖动。`node tests/browser/canvas-search-move.cjs` 固定直接拖动的预期，当前在等待移动完成时失败；暂列 P2，待主线阻断问题解决后处理。
