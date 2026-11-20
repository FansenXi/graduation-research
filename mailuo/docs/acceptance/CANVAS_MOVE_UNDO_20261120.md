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
