# 已保存版本恢复：独立验收报告

日期：2026-11-23。验收提交 `32a30dbf7d7aef96dda9d5f3d21f0f17f600a96f`；独立 detached 工作树 `D:/Grad/mailuo/_work/qa-saved-recovery-32a30db`。设计依据：来源工作树未跟踪文件 `mailuo/docs/design/PROJECT_SAVED_RECOVERY_20261123.md`。产品源码和现有测试没有修改；验收脚本、日志、截图和样本均在本工作树 `evidence/`。没有推送或合并。

## 结论

**所测恢复场景通过，未发现阻断问题。** 连续保存后，从 A、B、C 均能导出包含后续编辑 D 的恢复副本；下载项目和导入项目生成的已登记版本也能恢复。错误同 ID 文件、损坏的记录和缺失来源受到拒绝；所测只读、外部冲突和写入结果未知场景保持原有保护，已准备记录没有被显示成保存成功。

本次主要通过真实应用界面和独立浏览器上下文执行。保存使用浏览器 OPFS 句柄和测试注入的选择器；文件输入使用 Playwright 文件选择模拟。**这不是系统原生文件选择器或真实磁盘权限的验收**。未覆盖所有跨标签、外部文件并发和存储故障组合。

## 独立主界面：两次保存、冲突及恢复

`independent-save.cjs` 基于已有两层工作区夹具，额外加入二进制附件和未知 `vendor-data`，固定检查节点名称、全部关系、来源、非工作区资源描述及字节。流程经应用主界面：

1. 将 A 写入隔离浏览器 OPFS、打开、编辑为 B 并保存；最近备份逐字节等于 A。再次编辑为 C 并保存；最近备份逐字节等于 B。
2. 再编辑为 D，模拟外部程序将 OPFS 内容替换为 B。保存显示“源文件已被其他程序修改”，OPFS 仍为 B，当前草稿可下载。
3. 刷新后依次选择 C、A、B，每次下载的恢复副本均为 D，关系、来源、附件和未知资源保持；OPFS 仍为 B。原始 A 文件哈希不变，测试所选 B、C 使用内存字节，不向它们写入。

输入和输出 SHA-256：

| 文件 | SHA-256 |
|---|---|
| A | `d1f5ddf1d5b78173fd60e01eae2c4bf7d2d3ed42ee0776fc5847ee015a91e387` |
| B | `b8f0f8c1c56cf3db431d106d909a0f6833e3e53f3a47f5e601b690f2a6036dc3` |
| C | `a58c1faecc4be82115f314ac50c101e91e304a96956e085f9dee7166918288ac` |
| 用 A、B、C 恢复的 D，三份相同 | `52cfa5c83cba7ddcbefa0bd2c7a76722147c2beac7615a46677117bff6d709ba` |

日志 `independent-save.log`，原件 `independent-original.mlproj`，C `independent-saved-second.mlproj`，三份输出 `recovered-A.mlproj`、`recovered-B.mlproj`、`recovered-C.mlproj`，冲突截图 `independent-conflict.png`。此独立流程在恢复前还执行了外部冲突；下述候选专项另行验证直接在 C 保存后继续编辑并刷新。

## 候选专项与补充测试

执行提交内 `project-saved-recovery.cjs`（结果 `candidate.log`、样本和截图 `candidate/`）：

- **连续保存**：OPFS A→B→C→D 后刷新，以 C、A、B 依次恢复，检查节点、关系、来源、附件及未知资源，C、B、A 和 OPFS 当前 C 保持。最近备份按次分别等于 A 和 B。
- **普通文件打开及下载**：通过文件输入打开 A，下载编辑版本 B，再编辑并刷新；选择 B 恢复，输出含后续编辑且保留资源。附件不同但项目 ID 相同的未登记文件被摘要校验拒绝，未下载，工作区缓存和输入未改变。
- **导入**：导入 JSON，下载项目 B，再编辑；仅删除隔离浏览器中对应 `project-import-bytes:v1:` 记录，刷新后选择 B 恢复，编辑、关系、来源与 `original/input` 等资源保持；原始 JSON 和 B 不变。
- **损坏输出记录**：将隔离上下文的指定已准备摘要记录替换为损坏数据后，恢复该版本被拒绝且工作区缓存不变；损坏相同记录也会阻止再次下载或写回，文件和缓存保留。
- **v1 来源**：开始只有 v1 来源、没有输出记录时用 A 恢复成功；首次准备恢复副本新增一个输出记录，原来源记录保持。`legacy-followup.cjs` 基于该专项增加下一步：重选这份首次输出再次恢复成功，其 SHA-256 `a66670d1f90c70e2005755ff88f84a51a30d0ce3cd15bc0398929cc76889ebdf`，日志 `legacy-followup.log`。

候选专项样本 `candidate/saved-source-qplh1n/` 的 SHA-256：A `d846a94f2f71c5ff16181042ae5705cea716023b64c63791d11c5e756064fbae`；保存 B `16485721170b748541479f8604289b0f8abecc262d9830ffbc723cefff193887`；保存 C `dcbc360bd81ee5f88e99f6c8094972fe814265c62cee71c0342319085403be3b`；同 ID 错误文件 `171f4b262dd663ee6e000b3b75c87cbfbf27e1a4b6f6297dd3ca8371a7b42ef1`；普通下载 B `eb3260cde0f4b14923962390a4ee839fe3fdbe53ceeb8541f038621c8381e1c7`；导入 JSON `b324026f5532456d76892417a412b34b254041a156fd9685df2415dc765098e2`；导入生成 B `0f3020500654cf61c09e49c4dee8a67d6467c8a43328ae9021845c6608bbdf79`。专项检查了恢复输出的内容与资源，但没有保存这几份恢复输出字节，故此处不虚列其哈希。

独立的 `independent-import-missing.cjs` 另用先前独立样本执行导入和来源缺失检查：仅删除指定来源索引前后比较所有 IndexedDB 键和值，其余条目不变；下载被拒，修改仍可搜索且原件不变。日志 `independent-import-missing.log`；原项目从 `D:/Grad/mailuo/_work/qa-project-copy-4020b4a/evidence/independent-copy-original.mlproj` 只读取得。

## 写入失败、只读与代码复核

`unknown-outcome-controls.cjs` 是现有控件回归的隔离副本，增加了对已准备记录和状态的断言：测试句柄实际关闭写入后抛出错误，文件含本次编辑，准确提示“保存结果尚不确定”，仍显示未保存修改，并可取得保存前备份。对应输出摘要 `6c2bb53026e9d68ebfbd7ef14a5e5a6064eca4ca96a73fc681f49e161d5a5bbb` 已有准备记录，但界面没有“已保存项目”状态；日志 `unknown-outcome-retry.log`。这模拟确认结果丢失，不代表所有系统写入故障。

只读专项验证未核验命名快照时禁止编辑、原样下载、刷新后仍只读；移除来源索引后保持只读，缓存和输入未改变。控件和独立主界面均验证外部冲突不会覆盖已修改的句柄文件，草稿保留。

代码复核：`project-file-adapter.ts` 的输出登记验证容器和摘要，并在同一 IndexedDB 事务检查缓存、来源、可写标记与现有记录；恢复按原始摘要或同来源的输出摘要认证，再用选择文件的资源和当前工作区生成副本。`ProjectFileControls.tsx` 在写入/下载前登记，复核会话和修订，保存结果仍根据实际写入异常分支反馈。索引事务与外部文件操作不是跨介质原子操作，测试不覆盖所有竞争时序。

## 回归、环境与命令

Windows，Node `v24.22.3`，Edge `157.0.4341.42`，Playwright Core `C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core`。独立工作树的 `mailuo/sw/node_modules` 是指向 `D:/Grad/mailuo-bootstrap/mailuo/sw/node_modules` 的 junction，目标未删除或覆盖。Web 类型检查和核心构建均退出 0：

```powershell
node node_modules/typescript/bin/tsc -p tsconfig.build.json
node node_modules/typescript/bin/tsc --noEmit -p apps/web-react/tsconfig.json
# 从 apps/web-react 启动，结束后已停止
node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5196 --strictPort
```

在 `mailuo/sw` 设置 `MAILUO_BASE_URL=http://127.0.0.1:5196/`、`MAILUO_PLAYWRIGHT_MODULE` 为上述路径，分别执行 `node ../../evidence/independent-save.cjs` 和 `node tests/browser/project-saved-recovery.cjs`；候选专项设置 `MAILUO_BROWSER_EVIDENCE` 指向 `evidence/candidate/`。补充脚本从工作树根执行 `node evidence/independent-import-missing.cjs`、`node evidence/legacy-followup.cjs`，以及设置 `MAILUO_PROJECT_UI_TEST_PORT=19806` 后的 `node evidence/unknown-outcome-controls.cjs`。脚本启动独立 Edge 上下文；本次测试服务结束时已停止。

以下浏览器回归均退出 0：`project-edited-copy-v3.cjs`、`project-file-main.cjs`、`project-file-controls.cjs`、`project-create-controls.cjs`、`project-readonly-guard-v3.cjs`、`project-history-reopen.cjs`。以下运行时回归均退出 0：`project-container.test.mjs`、`project-session.test.mjs`、`project-session-browser.test.mjs`、`project-writeback.test.mjs`、`project-writeback-browser.test.mjs`。逐项日志和状态清单位于 `evidence/`。

环境记录：创建独立脚本时首次尝试 `python`，环境中命令不存在，随后使用 Node 编写脚本；未执行该次测试。`unknown-outcome-controls.cjs` 首次从 evidence 运行时相对导入路径错误，`unknown-outcome.log` 保留该错误；修正隔离脚本路径后重试通过。两者均为验收脚本/环境错误，不计为产品失败。
