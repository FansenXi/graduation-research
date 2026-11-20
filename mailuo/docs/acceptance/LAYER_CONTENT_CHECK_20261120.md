# 两层内容显示检查

2026-11-20，在 `mailuo-v1-editing-design` 工作树的未提交工作状态下，以 `tests/fixtures/authored-view-two-layers.json` 为输入，使用本机 Edge、Playwright 和 Vite 检查。数据为专门的测试样例，不是历史案例。本次为开发过程检查，尚不是独立验收。

`node --test tests/runtime/authored-spatial.test.mjs`：10 项通过。新增检查分别隐藏“通信”和“人物”层，按显示 ID 检查每层两个节点及三条关系分支；再次显示后四个节点及六个分支恢复，输入数据不变。

运行 `tests/browser/authored-layer-canvas.cjs`：通过。三维画布分别显示两层的节点和关系；点击不同层的线可以核对关系显示、角色和来源。隐藏“通信”后，“人物”层的位置保持；重新显示“通信”后，节点和关系可再次选中并查看来源。导出检查核对了图层显隐、节点显示、关系和来源；刷新后隐藏状态保持。脚本另检查二维画布的线拾取。

[运行截图](evidence/layer-check-20261120/authored-layer-branch.png)显示两组内容和被选中关系的面板。图层边界在画面中仍不直观，节点和标签偏小；该测试不能证明用户从空项目创建、调整、保存并重新打开整个多层网络的流程已经可用。各图层目前在空间投影中深度均为 0，见 [#81](https://github.com/FansenXi/graduation-research/issues/81)。B10 仍待完整 GUI 流程验收。

随后补充执行 `tests/browser/layer-content-creation.cjs`：从空工作区以默认类型创建两个节点，通过画布连线，新建第二层，隐藏并重新显示原层；保存工作区后刷新，导出 ZIP 并导入另一个新工作区，再次导出并逐项比较节点、关系和图层显示，以上检查通过。[空项目运行截图](evidence/layer-check-20261120/blank-project-two-layers.png)。第二层在这个测试里为空；`.mlproj` 源文件安全写回及新进程恢复仍未实现，B10 仍需独立验收。

测试初版误把导入失败后的原工作区当作导入结果：浏览器临时下载文件没有 `.zip` 文件名，应用按 JSON 解析并提示失败。修正脚本后显式提供文件名，并断言导入前后工作区地址不同，再比较导出内容；以上通过结论来自修正后的复跑。

复现：启动本工作树的 Vite，设置 `MAILUO_BASE_URL` 和 `MAILUO_PLAYWRIGHT_MODULE`，然后执行上述两个脚本。截图为浏览器实际画面；未执行触屏测试。
