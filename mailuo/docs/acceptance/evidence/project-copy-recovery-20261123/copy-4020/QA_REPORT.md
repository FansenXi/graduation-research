# 项目修改副本独立验收

日期：2026-11-23。验收代码 `4020b4a79489813ecce7b110651a5528b3814154`，对照基线 `cdf130929ed3085b86ff3d1f2a6c50ec9dd725d5`。独立 detached 工作树：`D:/Grad/mailuo/_work/qa-project-copy-4020b4a`。产品代码和既有测试未修改；`mailuo/sw/node_modules` 是指向 `D:/Grad/mailuo-bootstrap/mailuo/sw/node_modules` 的 junction；验收脚本、输入、截图和日志均在本目录。

## 结论

打开项目后的改名、节点删除、完整副本、撤销重做、以打开时原件恢复、导入副本、来源缺失拒绝、双标签冲突与只读保护，在下述样本和界面流程中通过。代码和旧测试的审查未发现新增检查把所测错误来源授权为当前项目，或在所测冲突中覆盖另一标签的已提交工作。

**发现恢复可操作性问题：成功写回并连续保存后，刷新缓存时选择刚刚保存的项目文件，仍被提示摘要不匹配。** 当前界面恢复需要最初打开时的项目或其字节完全相同的备份。若用户没有该版本，便无法通过该入口导出缓存中的后续修改；缓存仍保留。本次实际以打开时原件成功恢复冲突草稿，未观察到草稿丢失。连续两次保存各自成功，第二次后“最近保留的备份”是第一次保存版本，并非最初版本。代码对照显示打开时摘要固定、恢复匹配该摘要的机制在基线也存在；没有运行基线的完整同场景，因此归类为本次发现的既有机制问题，不能声称由本提交引入。

## 独立样本和操作

`independent-copy.cjs` 基于项目已有两层结构重新构建样本，固定断言而非从被测导出结果生成预期：三个人物，两个图层各自独立的关系身份，另一条不关联被删除节点的关系，待删除节点直接引文，保留关系引文和来源，原始输入、二进制附件、未知可选资源以及额外描述字段。打开、改名、删除、下载均经真实主界面。

- **通过**：删除后副本只剩指定两个人物及保留关系，删除节点的直接引文消失，关系引文和来源保留；全部非工作区资源的描述、字节和摘要与原件一致；新浏览器上下文打开副本并确认改名、删除；原项目 SHA-256 不变。
- **通过**：撤销后副本恢复节点、两个独立关系和两条引文；重做、刷新后，同 ID 但附件不同的文件被摘要校验拒绝，随后以最初原文件恢复，删除状态与资源一致。截图：`independent-copy-reopened.png`、`independent-wrong-source.png`。
- **通过**：`independent-import-missing.cjs` 从主界面导入工作区，改名并下载导入项目，检查关系、图层、引文、来源和 `original/input` 字节。另在隔离浏览器中编辑后，只删除指定 IndexedDB 来源记录；前后完整 key 和对应值逐项比较，确认仅目标记录消失。下载被拒绝、当前修改仍可搜索、原件哈希不变。截图：`independent-missing-source.png`。
- **通过**：执行层专项 `project-edited-copy-v3.cjs` 在精确提交上另行运行，覆盖原始输入、两层独立关系、错误同 ID、撤销重做、刷新恢复、导入、跨标签旧副本拒绝、缺失来源；其日志及样本在 `execution-script-retry.log` 与 `execution-script/`。这是执行层脚本的结果，与上述独立样本分开记载。

输入 SHA-256：独立副本项目 `fc2bf8c86ccb104134027ab39a8062f6548bf8d56855f68d4f2e2d729365ab67`；生成它的原始输入 `9bcb032f98b8f3fcae422557152edec65452058c09ac80446190254446bca2aa`；同 ID 错误项目 `27b383540246ffc40500dac9a8ff53d9e69eaccb3a04f103efdd1252be8ce1af`；导入工作区输入 `ef992211c34e1aeea12fee48f8a0d45a9b798b8b2d80073a243d20420a5c6ade`。独立副本样本保存在 `independent-copy-original.mlproj`。

## 实际句柄保存与刷新

`independent-save.cjs` 用主界面编辑和保存，注入浏览器 Origin Private File System (OPFS) 文件句柄，并非系统原生文件选择器。原始项目 `independent-original.mlproj` SHA-256 `7c6879a473c8f19ee360707bce6f980b30ee95891a2732b5cec18662ad71193b`，原始输入 `8a8015a329f0c0382d8fe55f2eaf1e5698718f41c27afab7ffcb448540c45fc6`。

1. 打开，编辑名称并保存。检查 OPFS 文件中的工作区、所有非工作区描述和字节；下载最近备份与打开时原件逐字节一致。第一次保存 SHA-256 `b435e2d414e5ffe68828e3d7e8dc8785db3d5e7abbcdd37ac8ce9a59e5decebb`。
2. 再编辑并保存，同样检查内容和资源；最近备份与第一次保存逐字节一致。第二次保存 SHA-256 `3ea568df6b015afff534fe4375e0004f953ffabe715ae26400911624bb83b442`，样本保存在 `independent-saved-second.mlproj`。
3. 继续编辑草稿，模拟外部程序将 OPFS 文件改为第一次保存版本；保存提示源文件外部修改，外部版本不变，当前草稿可下载且内容正确。截图 `independent-conflict.png`。
4. 刷新后，以第二次成功保存的文件尝试恢复，界面拒绝并提示摘要不匹配；选最初打开时原件后成功下载包含冲突草稿的恢复副本，资源未变。截图 `independent-recovery-rejected.png`。这一结果不是原生文件选择器验收，也不证明所有外部写入竞争都可避免。

## 代码与旧测试复核

`project-file-adapter.ts:123` 在同一 IndexedDB 读事务中获取来源和缓存，检查项目 ID、原始摘要、只读标记、会话标记和会话正文。`project-file-adapter.ts:228` 恢复时检查完整原项目摘要、未核验资源、来源、基线和项目 ID；替换工作区通过项目容器实现。`ProjectFileControls.tsx:90,171` 与 `App.tsx:2342` 分别检查绑定、修订、表单草稿、来源和缓存，写前复核。物理文件保存仍有界面已说明的最终检查与替换间的竞争窗口，不能认为 IndexedDB 和外部文件写入构成跨介质原子事务。

`project-file-main.cjs:285-304` 新断言先在第一页提交并保存，再在旧第二页输入并提交；检查冲突提示、表单值，取消离开后再次检查表单，第三页检查第一页名称存在、第二页名称不存在。本次执行通过，证明该场景中两种内容同时保留；当前表单输入仍需用户复制保存，未验证关闭后可恢复该表单。关系样本的两层关系具有独立身份；用户也允许明确选择引用既有关系并同步关系内容，本验收不把所有关系必须独立作为产品规则。

恢复限制的代码依据：`project-file-adapter.ts:251-255` 绑定只读的打开时摘要，`:287` 保存未更新该来源记录；`:232` 恢复严格要求所选完整文件摘要等于打开时摘要。项目会话保存自身会更新源文件版本，但这不更新恢复来源记录。基线相同位置亦采用打开时摘要，未做基线动态复现。

## 回归结果

- **通过**：Web TypeScript `tsc --noEmit -p apps/web-react/tsconfig.json`，核心构建 `tsc -p tsconfig.build.json`。
- **通过**：`project-file-main.cjs`、`project-file-controls.cjs`、`project-create-controls.cjs`、`project-edited-copy-v3.cjs`、`project-readonly-guard-v3.cjs`、`project-history-reopen.cjs`、`node-delete-history-v3.cjs`。只读专项验证未核验快照原样下载、刷新后只读与缓存保护。对应日志和截图均在本目录。
- **通过**：`project-container.test.mjs`、`project-session.test.mjs`、`project-session-browser.test.mjs`、`project-writeback.test.mjs`、`project-writeback-browser.test.mjs`。其中浏览器保存测试使用 OPFS 和模拟句柄。
- **未验证**：系统原生文件选择器及真实系统文件权限/磁盘路径；所有可能的跨标签或物理文件竞态；主动引用既有关系并同步的 #134 功能；上游功能的完整集成。

## 环境、命令及首次失败

Windows，Node `v24.22.3`，Edge `157.0.4341.42`，Playwright Core `C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core`，本地 Vite `127.0.0.1:5187`。在 `mailuo/sw` 使用 `node node_modules/typescript/bin/tsc -p tsconfig.build.json` 构建，以 `node ../../evidence/independent-copy.cjs`、`node ../../evidence/independent-import-missing.cjs`、`node ../../evidence/independent-save.cjs` 执行独立流程。浏览器回归设置 `MAILUO_PLAYWRIGHT_MODULE` 为上述路径；使用外部服务的脚本设置 `MAILUO_BASE_URL=http://127.0.0.1:5187/` 后运行 `node tests/browser/<脚本名>`；各内核测试以 `node tests/runtime/<脚本名>` 执行。

首次 `npm` 命令因环境未提供 npm 失败，随后直接调用项目 TypeScript/Vite 的 Node 入口。三个最初浏览器回归和一项浏览器内核测试因未设置 Playwright 模块路径失败；首次只读、删除历史和历史恢复测试因默认 5173 未启动而失败；首次独立保存脚本因 Windows 绝对路径未转为 file URL 失败。原始日志保留，设置正确路径/端口、修正验收脚本后重试通过；这些环境和脚本设置错误不算产品失败。实际恢复拒绝在成功运行的 `independent-save-retry.log` 中明确标记 FAIL，未用重试掩盖。

验收专用 Vite 服务已停止；检查 5187、19796、19799 端口无监听。其他进程未操作。
