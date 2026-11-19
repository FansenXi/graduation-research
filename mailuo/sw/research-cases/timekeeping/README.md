# 钟表史

主线是摆钟制造、作坊与航海测量。独立样本使用已有摆钟专题和公共宏观骨架。在 `sw` 执行 `node research-cases/timekeeping/build-timekeeping-workspace.mjs clock-workspace.json`，然后用主应用的「导入」打开生成的文件。另开浏览器工作区分别验证制造、作坊合同、航海回映。

复跑浏览器路径时，将 `MAILUO_TIMEKEEPING_WORKSPACE` 指向生成的 JSON，将 `MAILUO_BASE_URL` 指向已启动的应用，再运行 `node tests/browser/timekeeping-project.cjs`。需本机 Edge 和可解析的 `playwright-core`。用 `MAILUO_BROWSER_EVIDENCE` 保存画面。

## 惠更斯摆钟海试试读

这组文件试验如何从一篇科技史论文组织可追踪的知识。样例覆盖 Alcmaer 号返航日志、惠更斯的 1688 年报告和 Schliesser 与 Smith 的后世重建。数据契约由同目录的 `research-case.schema.json` 定义。

## 运行

在 `sw` 目录执行以下命令。使用 Node.js 22 或以上版本。

```powershell
node tools/research-case.mjs
node tools/research-case.mjs --json
node tests/runtime/research-case.test.mjs
```

第一条输出可读研究路径和比较表。第二条输出带稳定 ID 的阅读投影。工具也接受案例 JSON 路径和公共骨架 JSONL 目录作为两个位置参数，默认使用本案例和 `history-seed/data/records`。

## 字段与研究操作

| 研究操作 | 字段和约束 |
| --- | --- |
| 提出要解释的问题 | `questions` 保存问题陈述和可选的公共骨架入口。入口记录解释为什么可以由该区域进入专题。 |
| 查看材料如何产生与流转 | `activities` 保存动作类型、时间、参与角色、输入、方法、产出和缺失材料。历史活动和后世研究分别标记。结果不可得的材料单独登记。 |
| 识别同一对象 | `objects` 保存稳定标识和类别。可选 `recordId` 用于指向同一对象的现有记录。不同活动通过同一标识复用日志。 |
| 检查说法和依据 | `claims` 保存提出者、所涉活动、主张、条件和审核状态。`evidence` 保存出处和定位，并标记记载、支持、反证或限度。 |
| 对照两种基准 | `comparison` 引用参与比较的活动、方法、输入基准及证据。程序用西向经度角分计算各方案相对基准的有向偏差。 |
| 安排阅读先后 | `readingOrder` 记录编辑顺序。活动间的材料流转根据产出与输入的共同 ID 生成。 |

宏观视图可由 `questions[].anchor` 进入问题，研究过程视图按问题筛选 `steps` 并显示 `transfers`。活动详情按参与、输入、使用方法和产出呈现对象，沿主张打开证据。某份材料在不同视角中沿用同一对象 ID。该投影允许按活动、人物、材料或主张组织阅读。

## 本次验证

- 返航钟表日志与航海人员的船位日志各有独立 ID。记录活动产生两份日志，惠更斯计算和论文作者比较共同引用它们。
- 早期秒摆测量标为结果不可得。牛顿方案参加后世比较，惠更斯的报告计算使用仅按地球自转修正的方法。
- 论文表 4 和表 5 的八个终点经度偏差均能复算。现代基准由表 5 的差值反算，输入采用论文的整角分数据。本试验的数值计算限于终点偏差。
- 引用悬空、同一活动把缺失材料列为产出、主张和活动归属冲突，以及骨架入口缺失均会报错。

这是独立试验契约。对象类别和数值比较目前按本案例所需定义，制造、合同和其他类型的比较仍需要实际材料检验。运行时产物可作为后续适配 Research Context 和 GraphProjection 的输入。

[惠更斯 1688 年报告，《惠更斯全集》第 IX 卷第 2519 号](https://www.dbnl.org/tekst/huyg003oeuv09_01/huyg003oeuv09_01_0142.php) · [Schliesser 与 Smith 的论文，图 2–5、表 4–5](https://www.dbnl.org/tekst/_zev001199601_01/_zev001199601_01_0019.php)
