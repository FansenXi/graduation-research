# 关系引用独立验收报告

日期：2026-11-23。提交：`0ac2ec19767f50f5eb0907268f8c37a170660731`；隔离 detached 工作树：`D:/Grad/mailuo/_work/qa-relation-reference-0ac2ec1`。工作区 `mailuo/sw`，`node_modules` 为指向 `D:/Grad/mailuo-bootstrap/mailuo/sw/node_modules` 的 junction；未修改共享目标、产品源码或现有测试。测试采用本机 Edge、Playwright headless、实际应用主界面和隔离浏览器上下文。预期在运行前写入 `EXPECTED.md`；另行编写 `independent-form.cjs`、`independent-colors.cjs` 和样本生成器。

## 结论

本批指定的关系引用、新建、共享编辑、局部样式、历史与安全保护，在所测路径中未发现阻断产品使用的问题。现有专项样本的引文定位信息不完整，导致详情显示“无法读取当前工作区的引文资源”；此问题影响该专项对可读引文的覆盖。补充了带有效定位和摘录的固定样本，单独验证引用、共享编辑、保护、撤销重做、移除显示和项目副本重开，结果通过。该问题是测试样本覆盖缺口；不能把现有专项中的原始引文数组保持断言当作引文详情可读的证据。用户决定的跨层参与者改接仍未实现及验收，当前保护仅阻止破坏已有分支的编辑并保留草稿。

## 输入与哈希

SHA-256：

- 开发专项输入 `input.mlproj`：`42135bc7537ccc5195d69b3a54a86919022c5d9fa33e9a494d019aeea5181286`。
- 专项基础夹具 `tests/fixtures/authored-view-two-layers.json`：`ff03005f462cbdf46d6aaadc209aeb4b81bd8a84359a71aee6563396f44faf8b`；专项脚本 `relation-reference-v3.cjs`：`ae945673b4a061de3322492d804ee26d6cf357936aad4fbaa9f02cad44564c2e`。
- 独立有效引文输入 `valid-citation-input.mlproj`：`65a8d50653ab64a1cb255bd648648fbe461390a96e1271431c209ce721064705`；生成所用 `valid-citation-workspace.json`：`a2cac521e277869020ff93fa80e0998ac61c02c5db07a68fa18ea06912c5881d`。以专项输入解码出的隔离数据为基础，补齐引文半开区间 0–4 和摘录“甲乙来信”，然后生成项目副本；原输入保留。
- 有效引文流程实际下载 `valid-citation/independent-output.mlproj`：`41e04f57582cfd50fff829802f1dc0cedf5c00c32271f4629c6a05ffb1538b80`。两色流程下载 `independent-colored-output.mlproj`：`808405712a9d200be13ae0791fcce4f93b92c8665ceb4672195e8e8224b21c7a`。

## 主界面结果

- 固定样本的通信层已有带描述、角色、来源的关系，人物层最初仅有节点。三维画布实际点选两节点出现候选；选择引用后实体数不变、显示引用原关系 ID、发件人与收件人绑定目标层对应节点；再次连线选新建得到独立 ID；无匹配节点组合直接创建。二维画布亦实际点选并引用，检查 ID 和端点。`relation-reference-rerun.log`、`canvas-choice.png`、`2d-colored-line.png`。
- 表单列出两个不同候选及角色等信息；引用不覆盖已有字段，新建保留输入；目标层对象多显示时必须指定具体位置。表单 Esc 保留草稿；画布 Esc、取消、切换工具和层不提交；另页修改工作区后旧选择被拒绝并保留输入。见同一专项日志及 `stale-choice.png`。独立表单脚本另外验证原关系、来源、引文数组和节点位置不变；有效引文详情可见，见 `valid-citation/full-acceptance.log` 和截图。
- 从人物层编辑共享描述，在通信层关系详情见到修改和有效引文摘录；另建关系内容独立。两显示局部颜色按各层分别设为 `#d95015` 与 `#147acd`，二维实际画布像素分别为 `(217,80,21,255)` 和 `(20,122,205,255)`，缓存数据对应；全新浏览器上下文重开下载副本后关系、视图、颜色、来源和引文数据一致。见 `independent-colors-final.log`、`independent-red.png`、`independent-blue.png`。专项另验证内容和样式撤销/重做、位置不变。
- 移除人物层显示仅移除该显示及其局部样式，关系实体、通信层显示、来源及引文保留，撤销恢复；有效引文样本独立重复了移除和恢复。尝试移除仍由显示使用的参与者时被阻止，草稿及原关系保留；新增未显示参与者不自动增加其他分支。见专项及有效引文日志、`participant-protection.png`。
- 下载项目副本并在全新浏览器上下文重新打开；在有效引文样本中核对关系身份、字段、两层显示、节点位置、来源、引文和视图数据。文件由浏览器文件输入回退导入；并非系统原生文件选择器验收。项目恢复脚本的 OPFS 夹具也不代表原生文件选择器。

## 回归与命令

在 `mailuo/sw` 运行，Node 为 `C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe`，服务命令（在 `apps/web-react`）：`node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5187 --strictPort`。浏览器命令使用 `MAILUO_BASE_URL=http://127.0.0.1:5187/`，`MAILUO_PLAYWRIGHT_MODULE=C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core`。以下输出均保存在本目录。

- `node node_modules/typescript/bin/tsc -p tsconfig.build.json`、`node node_modules/typescript/bin/tsc --noEmit -p apps/web-react/tsconfig.json`：退出 0。
- `node tests/runtime/canvas-link.test.mjs`：3/3；`layer-authoring.test.mjs`：10/10；`authored-styles-commands.test.mjs`：6/6。候选没有单独的 `relation-reference.test.mjs`，该可选测试不存在，未算作通过。
- `node tests/browser/relation-reference-v3.cjs`：通过二维、三维及脚本内断言；先前因缺少 Playwright 模块路径的环境失败保留在 `relation-reference.log`，设置路径后通过。
- `node tests/browser/layer-content-history-v3.cjs`、`canvas-create-history-v3.cjs`、`project-edited-copy-v3.cjs`、`project-saved-recovery.cjs`：均退出 0。
- `node tests/browser/authored-edge-style-panel.cjs`：默认环境在末尾空控制台错误断言失败，记录为本机 Edge 对拦截的测试页面阻止 Vite 热更新 WebSocket；各前置断言已运行，后续断言未运行。保留原日志；使用本目录 `playwright-local.cjs` 仅为浏览器禁用本地网络检查后重跑，完整通过，日志 `authored-edge-style-panel-flags.log`。无热更新服务配置和 localhost 重跑仍有同样错误，保留日志。
- `node tests/browser/authored-style-app.cjs`：在旧导入流程等待“已导入 2 条对象记录”超时，未进入后续样式及旧版 ZIP 比较，不计通过。执行层已记录基线同处超时，本独立会话未复跑基线。
- 独立脚本：设置上述环境后 `node evidence/independent-qa/independent-colors.cjs`；有效引文流程另设 `QA_RUN_DIR` 指向 `evidence/independent-qa/valid-citation`、`QA_INPUT` 指向 `valid-citation-input.mlproj`、`QA_VALID_CITATION=1`，运行 `node evidence/independent-qa/independent-form.cjs`。早期独立脚本失败与修正均保留日志；第一次错误为未使用特殊渲染参数的起始页假设，后来一次错误为测试未在比较前记录已改图层可见性，另两次为测试未重新选择已保存关系及未确认放弃草稿；最终完整日志通过。

## 边界

本次是独立的浏览器主界面自动操作和数据核对，并非人工逐步桌面验收；二维验证了两层线条实际像素，三维验证点选、关系操作和保存数据。未覆盖系统原生文件选择器、全部浏览器、触屏、旧 V2 原样 ZIP 比较或尚未实现的跨层参与者改接。不存在的可选内核专项、旧版脚本失败和常规环境的 WebSocket 报错均不计通过。
