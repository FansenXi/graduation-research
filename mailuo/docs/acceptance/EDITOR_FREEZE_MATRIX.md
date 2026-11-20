# 编辑展示器冻结验收记录

冻结范围和编号以[功能需求与原型清单](../roadmap/EDITOR_FREEZE_REQUIREMENTS.md)和[UI 与交互验收规范](../design/EDITOR_FREEZE_INTERACTION.md)为准。下表记录当前候选变更的验证范围。

冻结前安排一次[独立导入与界面重建对照](EDITOR_FINAL_USABILITY.md)。版本齐备时，用同一份史料小样观察导入效果和图形编辑操作，并逐项对账导出。DSH 接续和本轮实际可执行的操作见[交接与操作清单](EDITOR_HANDOFF_20261120.md)。

| 需求与原型 | 当前界面入口与结果 | CLI 或文本入口 | 本阶段缺口 |
| --- | --- | --- | --- |
| F01 · P01 · UI-01 | 独立 Edge 验收通过。可从空白建网，保存重开，并在另一工作区继续编辑；仅类型和无视图包均可从同一入口打开。 | 通用 JSON 读入器支持纯类型和无 `views` 的工作区。临时布局留在运行态，无作者视图时导出 `views: []`。 | 完整文本目录、CLI 打开入口和工作区列表随 P02/P07 验收。 |
| F02 · P01/P02/P06 · UI-02/03 | 已验 Schema 导入、类型发布与显式字段迁移。浏览器与 CLI 的迁移结果一致，GUI 撤销重做可恢复。 | 共享命令接受现有三类 Schema 操作，预览列出类型和实际迁移的各条记录。 | GUI 中的迁移影响预览、类型停用、失败后修订及迁移后的跨资源检查。 |
| F03 · P02/P03/P05 · UI-04/07 | 多角色关系按名称点选或检索。版本化样本独立复验正文错位提示、旧版回看、候选选择和保存重开。 | V2 CLI 可登记来源正文、引文和重新确认定位。JSON、ZIP 及文本目录保留定位及历史。 | 重叠的不同关系与键盘候选。共享引文编辑及本地统一历史。 |
| F04 · P02/P04 · UI-05 | 图层可新建、改名、排序、显隐及删除并预览影响。节点位置可在二维或三维画布直接调整。 | ViewEditor 保存图层、顺序和位置设置，CLI 可移动及删除指定层。 | 通用层间导航映射及回归。 |
| F05 · P02/P04/P05 · UI-05/06 | 现有摆钟三维入口、跨骨架缩小和显式返回通过既有桌面回归。 | 既有语境资源保存导航锚点，视图资源可保存位置及设置。 | 通用层间映射配对、冲突预览和历史返回的相机状态验收。 |
| F06 · P03/P04/P05 · UI-05/06/08 | 既有研究语境支持编排及视角。细节层压低上层背景连线，选中关系两端提高对比度。 | 研究语境和视图可入 ZIP。 | 无导览的孤点、单线、分岔。搜索按筛选、图层和尺度解释不可见原因，临时定位前后核对视图及成员。 |
| F07 · P02/P06/P07 · UI-08 | 已验记录、关系参与者、来源、类型和迁移与 CLI 对账，以及作者视图的多次导出和恢复。 | `tools/workspace-edit.mjs` 对工作区 JSON 执行现有图和 Schema 操作，可只读预览或生成新文件。 | 完整命令目录、跨资源事务、文本目录往返、预期版本和批次幂等、快照和迁移；GUI 草稿与 CLI 并发的差异、保留和重新应用。 |
| F08 · P03/P08 · UI-04/09 | 生产二维与三维按名称点选共享关系的一次显示或分支。独立验收通过重叠分支的单线加粗、草稿、隐藏、撤销和重开。 | V2 GUI 与 CLI 命令逐值对账。按属性设置当前范围或清除继承，保留另一层、来源和引文历史。 | 网页创建线条规则和字段映射。重合线的独立视觉呈现、深度遮挡及目标硬件验收。 |
| F09 · P08 · UI-05/09 | Edge 二维、三维独立复验通过同名材料分级标签、规则、显示覆盖、位置边界和 ZIP 重开。选中操作面板显示完整的选中标签。 | V2 CLI 可按稳定显示标识检查生效规则、预览和修改，跨 JSON、ZIP 和文本目录保留字段和扩展。 | 真实操作者终验及目标设备。 |
| F10 · P04 · UI-02/05/08 | 独立三维验收通过在指定作者视图固定三点、导入第四点、保存回退、解除固定及布局撤销/重做。 | 网页复用 `ViewEditor` 和共享校验；CLI 可按视图 ID 设置或清除坐标，图与视图文件批次原子输出。 | 同一视图的多层显示身份与分层固定随 P04 验收。 |

## 格式与事务入口

- `mailuo-pack` 由 `packages/data-engine` 加载清单、索引和 JSONL 分片。`tools/pack_editor.py` 校验现有分片并支持增量写入部分对象。该工具目前无法执行所有 Web 编辑。
- `mailuo-workspace` 由 `packages/package-io` 导入完整 JSON 快照，Web 补做研究语境引用校验。`apps/web-react/src/workspace.ts` 将浏览器编辑会话单独写入 IndexedDB。
- `mailuo-archive` 由 `packages/package-io` 将工作区快照分拆成 ZIP 内的 JSON。`WorkspaceEditor` 会话和 `ViewEditor` 会话仍从浏览器缓存恢复，ZIP 往返只证明包内已有资源。

冻结前先验收 P01，确定空工作区和无预设视图的文本输入。P02 以同一份初始快照与可追踪的编辑输入证明 GUI 和 CLI 生成等价差异。P04 验证图层、映射和固定布局。P08 使用同一视图编辑契约验证样式继承、跨层及分支隔离、分级标签和三种入口往返。

## P02 已实测的编辑等价范围

在含诊断与本地快照的候选 `d68cedd` 上复跑以下三个浏览器与 CLI 对账。脚本从同一基线生成并比较导出资源，每项退出码为 0。其他入口的覆盖见后文对应切片。

| GUI 动作 | CLI 操作 | 验证差异 | 浏览器脚本 |
| --- | --- | --- | --- |
| 修订记录字段、关系角色及字段、已有来源 | `record.upsert`、`relation.upsert`、`source.upsert` | 类型、记录、关系、来源和作者视图逐项一致，区分空值、空列表和缺省 | [workspace-edit-parity.cjs](../../sw/tests/browser/workspace-edit-parity.cjs) |
| 迁移字段，撤销并重做，导入来源 | `schema.migrate`、`source.upsert` | 迁移改动两条记录，预览与提交一致；冲突批次保持原有来源 | [schema-commands-parity.cjs](../../sw/tests/browser/schema-commands-parity.cjs) |
| 对一份作者视图固定坐标、导入新节点、解除固定 | `view.edit`、`record.upsert` | 三个手工坐标保留，第四个自动布局；写入失败可重试，另一份视图保持原值 | [workspace-layout-parity.cjs](../../sw/tests/browser/workspace-layout-parity.cjs) |

CLI 命令和参数可用 `node tools/workspace-edit.mjs operations list --json --version 2` 和 `operations describe` 检查。逐个复核持久化界面动作后再汇总覆盖率，浏览器本地快照与本机共享目录的恢复分别记录。

## 当前画布证据

Windows Edge，1440 × 900。分别导入摆钟、阿基米德《抛物线求积》的独立工作区，从专题进入研究细节，在画布点选合同与论证关系。检查两端高亮、图层文字、可点来源、引文页段、选中前后相机目标一致，以及进入编辑表单仍选中同一关系 ID。回归执行 `tests/browser/readable-layers.cjs`、`tests/browser/basic-editor.cjs` 和 `tests/browser/g1.cjs`。其中触屏结果来自浏览器模拟输入。真实双指、首次使用者观察、关系列表的无障碍验收和性能报告仍待执行。

当前候选增加「查找可见关系」。用户可按关系名、参与者、图层和角色筛选，并用键盘直接打开某次显示或分支的资料。按 Esc 返回原列表条目。合成样本中同一对人物既通信又有制作委托，中心在二维和三维分别核对通信来源、制作合同、焦点恢复及未变的 ZIP 数据。运行 [relation-keyboard.cjs](../../sw/tests/browser/relation-keyboard.cjs)。屏幕阅读器的实机操作另行验收。

## 开发模式画布诊断

启动 Vite 开发服务后，从编辑器工具栏打开「诊断模式」，在原画布点选节点或关系线。面板随选中项显示实际专题、锚点、投影、图层及来源。填写问题类别与复现操作后可下载 JSON 和 PNG。GitHub 草稿包含当前视图、对象或关系标识、相机尺度以及可复现的步骤，截图和 JSON 可作为附件添加。三维 PNG 取自 WebGL 画布，页面叠加控件可通过浏览器截图另外记录。

[inspect-mode.cjs](../../sw/tests/browser/inspect-mode.cjs) 核对实际位置、视图、显示 ID、相机和来源，逐像素确认生成的 PNG 含场景，并核对打开 GitHub 草稿的参数。以 `MAILUO_PRODUCTION_URL` 指向生产预览时检查生产入口隐藏。[Inspect #9](https://github.com/FansenXi/graduation-research/issues/9)

## P01 空工作区验收

2026-11-19 在 Windows Edge 157.0.4341.42，1440 × 900，使用 SwiftShader 独立运行五项。阻断示例包请求后，默认空工作区保存重开仍无对象。从零创建自定义类型、两个记录和三角色关系，刷新后可编辑并导出、在另一标签页恢复。纯类型、无视图的孤点和多角色网络均可导入、选中、保存和重开，已有关系和作者数据可逐项对账。自动位置未写入 ZIP。

切换两个非空工作区时复验保留同一 WebGL 画布，并重设新数据的投影、观察位置和导航。独立复验退出码为 0，覆盖 ZIP 内容、清理旧选中状态及继续使用三维。首次默认打开空白；既有用户的本地默认工作区保留，历史样例通过显式包入口打开。记录见 [P01 #28](https://github.com/FansenXi/graduation-research/issues/28)。

从 `sw` 构建核心 TypeScript 后运行 [editor-p01.cjs](../../sw/tests/browser/editor-p01.cjs)。Vite 运行中可执行 `node tests/browser/editor-p01.cjs --base http://127.0.0.1:5173/ --swiftshader`。脚本生成固定输入、浏览器诊断、可读 ZIP 内容、截图和每项结果。硬件帧率及实际触屏另行取证。

## P02 图编辑首切片

Edge 浏览器与 Node CLI 从同一工作区 JSON 出发，修订一条记录、调整关系的参与者和来源编号、修订一份来源。逐项比较两端生成的 Schema、记录、关系、来源及作者视图。独立复验被编辑记录和关系自身的未改字段，文本、数字、布尔类型的 `null`、空字符串、空列表及缺省字段全部保留。主动在文本字段输入 `null` 时，两端均存为字符串。两端均拒绝同一角色重复记录或指向不存在来源的 `source-reference`。命令行预览与生成文件的差异相同，失败批次回退，输入及既有目标文件均保持原样。见 [P02 #29](https://github.com/FansenXi/graduation-research/issues/29)。

从 `sw` 编译核心包后运行以下命令。操作文件使用现有内核的图写入、类型发布和显式迁移操作，`apply` 在支持硬链接的目标文件系统中创建新文件。浏览器对照需要 Vite 和 Edge。

```sh
node tools/workspace-edit.mjs preview --workspace BASE.json --operations EDITS.json
node tools/workspace-edit.mjs apply --workspace BASE.json --operations EDITS.json --output NEW.json
node tests/runtime/workspace-edit.test.mjs
node tests/browser/workspace-edit-parity.cjs
```

当前证据涵盖图记录、来源、类型和迁移。后续小节另列视图与专题的共享编辑证据。带引用的删除、完整命令覆盖及同一持久存储上的并发仍待 P02 和 P06 验收。

## P02 类型发布与迁移

浏览器与 CLI 使用同一图事务发布记录类型及关系类型，核对同一基线的显式字段改名和带缺省值的新增字段。CLI 的迁移差异包含类型和全部受影响记录，执行后的实体、关系与作者视图逐项一致。独立复验还覆盖同批另一记录的修改、迁移后续操作失败与撤销重做。失败 CLI 未生成输出，输入哈希保持一致，GUI 保留原有图历史。

复跑 [schema-commands.test.mjs](../../sw/tests/runtime/schema-commands.test.mjs) 和 [schema-commands-parity.cjs](../../sw/tests/browser/schema-commands-parity.cjs)。追踪见 [#33](https://github.com/FansenXi/graduation-research/issues/33)。

## P02/P07 作者视图往返

以同一关系的横向和纵向视图复验。Edge 157 实际切换后复用同一 WebGL 画布，保留选中的共享记录。鼠标平移改变相机目标，搜索能回到当前视图中的记录位置。浏览器保存并刷新后恢复激活视图。ZIP 连续两次导入新工作区并再导出，两个作者视图的 ID、顺序、坐标、空值及共享关系逐项一致。重复视图 ID 或后续视图坐标无效时拒绝导入，保留原工作区。

从 `sw` 构建核心后执行 [workspace-view-roundtrip.cjs](../../sw/tests/browser/workspace-view-roundtrip.cjs)。证据见 [#32](https://github.com/FansenXi/graduation-research/issues/32)。激活视图是本地会话状态，ZIP 打开时使用包中第一份作者视图。焦点和相机的显式保存、完整文本目录往返另行验收。

## P02/F10 指定视图的坐标编辑

从同一个双视图样本出发，在三维画布固定三个记录的坐标后导入第四个记录。独立复验确认三个节点的位置未移动，第四个节点获得自动位置。另一视图的完整数据保持原值。解除固定后节点重新参与自动布局，布局撤销重做与 ZIP 独立恢复通过。注入一次 IndexedDB 写入失败，实际画布、旧坐标和持久数据均保留，输入可继续修订，刷新仍可读取旧布局。

网页执行的坐标操作与 CLI 的 `view.edit` 使用同一校验；命令通过 `viewId` 精确选择视图。CLI 视图操作可与图操作在同一文件批次提交，任何一组失败均不输出。复跑 [workspace-layout-parity.cjs](../../sw/tests/browser/workspace-layout-parity.cjs) 和 [workspace-view-commands.test.mjs](../../sw/tests/runtime/workspace-view-commands.test.mjs)。范围与独立证据见 [#37](https://github.com/FansenXi/graduation-research/issues/37)。同一视图中某个对象的多层显示仍需独立身份与固定值。
同样的固定操作也在真实摆钟专题中独立复验。固定惠更斯的坐标后，三维画布、刷新和 ZIP 独立重开均保留坐标。撤销后等待绘制更新，14 个细节对象均回到原自动位置，历史记录保持原值。[布局 PR #41](https://github.com/FansenXi/graduation-research/pull/41)。

## P04 通过节点显示进入另一层

从「编辑图层」的「层间对应」按名称选两层及各自的节点显示，保存后从画布中的该次显示进入目标。当前方向只有一个对应时，连续滚轮达到阈值也可进入或退出。多个对应时，读者可按目标名称选择。移动到另一显示后，回映采用当前显示所关联的上层目标。「返回上一步」恢复之前的相机和焦点。目标层原本隐藏时仅在会话内显露。删除有对应的图层需先确认影响，视图撤销恢复对应。

中心通过 Edge 二维和三维验证按钮与滚轮路径，核对 ZIP 中原始显隐、记录和关系。E 另用城市概览和街区细节样本通过按钮路径，验证同一对象只有匹配的那次显示参与导航，返回逐值恢复相机。CLI 使用现有 `view.edit` 和 `view.setting authoredDisplay` 保存同一配置，核心回归检查重复及失效绑定、同层配对失败、删除影响和归档重开。运行 [authored-layer-navigation.cjs](../../sw/tests/browser/authored-layer-navigation.cjs) 和 [authored-view-commands.test.mjs](../../sw/tests/runtime/authored-view-commands.test.mjs)。未选中时的默认目标、运动语言对照和真实触屏待取证。[P04 #69](https://github.com/FansenXi/graduation-research/issues/69)

E 发现「总体」取景能误触发换层。修复后，二维和三维「总体」均保持当前层。E 独立复验滚轮进入、在下层换焦点后缩回新区域、多候选留给用户选择，以及原始显隐和 ZIP 对账。[取景修复 #72](https://github.com/FansenXi/graduation-research/issues/72)

## P02 专题提交与命令目录

Edge 三维与 Node 从同一份摆钟工作区出发，以固定时间修改专题范围。CLI 从标准输入接收 `context.upsert`，两端活动专题和版本档案逐项一致。其他专题未额外归档。注入一次 IndexedDB 失败后，表单保留草稿，导出保持上次保存结果。重试、刷新和独立浏览器 ZIP 恢复后均得到预期版本。过期 CLI 版本被拒，未生成输出。

接口目录 `operations list --json` 和 `operations describe TYPE --json` 返回当前操作及输入属性。可独立使用工作区文件或操作文件对应的 UTF-8 标准输入，预览差异一致。两项同时读取标准输入会被拒绝。运行 [workspace-cli-discovery.test.mjs](../../sw/tests/runtime/workspace-cli-discovery.test.mjs)、[workspace-context-commands.test.mjs](../../sw/tests/runtime/workspace-context-commands.test.mjs) 和 [g1.cjs](../../sw/tests/browser/g1.cjs)。[专题 PR #48](https://github.com/FansenXi/graduation-research/pull/48) 与 [CLI PR #44](https://github.com/FansenXi/graduation-research/pull/44)。

## P06 图版本与撤销分支

独立运行 Node 恢复旧版会话。撤销和重做恢复对应快照，既有历史中的版号保留。新提交以当前快照、撤销栈、重做栈和历史记录中已用的最高版号为基准。一次事务先改记录，再引入悬空关系，验证失败后内容、历史和重做栈一致，下一次有效提交的版号也未被提前消耗。多次写入 JSON、重开、撤销并放弃重做分支后，新版号保持唯一。

从 `sw` 编译核心后执行 [strict_extended.test.mjs](../../sw/tests/runtime/strict_extended.test.mjs)。独立旧会话复验见 [#40](https://github.com/FansenXi/graduation-research/issues/40)。共享存储上的并发提交和草稿差异另行验收。

## P07 JSON、ZIP 与分片索引

独立 CLI 用例从两份作者视图及来源、专题历史版本出发，JSON 导出 ZIP 再打开，逐项一致。真实目录核对记录、关系和来源分别为 67、94、7 及 142、179、17。每个分片的行数和 SHA-256 通过，重新生成的索引映射逐项一致。副本的非索引文件字节保持原值。

独立验收先发现转换允许记录或关系中的类型引用指向不存在的对象或来源。修复后四种悬空引用全部拒绝，输入和目标均未改变。重复 ID、分片被篡改及目标已存在也均拒绝。真实目录含当前便携格式无法保存的资源，工具逐项报告缺口并停止转换。测试未使用允许丢弃的选项。

从 `sw` 构建核心后运行 [workspace-pack.test.mjs](../../sw/tests/runtime/workspace-pack.test.mjs)。版本化完整交换和 V0.4 迁移回归另行取证。[交换 PR #47](https://github.com/FansenXi/graduation-research/pull/47)。

## P07 V0.4 仓库存档迁移

独立复验输入样本及原文附件的 SHA-256 均为 `095c69515830e560c842e3d59e40f4077309bf03df47c7608f3b9d9cabba8f62`。逐条核对 67 个对象、94 条关系、7 项来源及 8 个分片。来源等级、关系状态、端点、旧字段值、索引和原文顺序映射通过。既有目录和指向原输入的输出均拒绝，原文件保持哈希。仓库存档样本的生产出处尚无独立证明；附件保存在迁移目录，随工作区格式交换的门禁仍待验。[迁移 PR #49](https://github.com/FansenXi/graduation-research/pull/49)。

## P06 本机共同工作区

E 构造通信关系，两份真实 Node CLI 进程争用同一预期版号，只有一份能够提交。混合失败批次不产生新版，成功后以相同请求重试仍返回最初的结果。对比同一关系的共同基线、提交值与草稿，角色及说明的不同修改可一起保留；对同一说明的相异修改要求明确选择。第一次独立复验发现一种未知选择会误解为采用提交值，修复后 E 核对五种无效值仍保留冲突。

从 `sw` 编译核心后执行 [workspace-store.test.mjs](../../sw/tests/runtime/workspace-store.test.mjs) 和 [relation-draft.test.mjs](../../sw/tests/runtime/relation-draft.test.mjs)。共同工作区使用独占发布的新目录，保存源包。[共享存储 PR #50](https://github.com/FansenXi/graduation-research/pull/50)。

Edge 三维独立复验中，研究者通过网页修订关系说明，CLI 同时修改参与者；重新应用后两处均保留。双方修改同一字段时分别呈现三份值。外部再次提交后，网页读取新版、清空此前选择并等待作者决定。阻断一次 POST 后，输入、选择和已保存版号保持原值。恢复网络后重新提交，刷新结果一致。独立 Edge 上下文中的常规 IndexedDB 工作区未被共享入口写入。两份初始输入哈希不变。

运行 [shared-relation-edit.cjs](../../sw/tests/browser/shared-relation-edit.cjs)。证据覆盖本机共享入口修订既有关系。创建、删除和未联网草稿恢复仍须覆盖完整编辑流程。[共享网页 PR #52](https://github.com/FansenXi/graduation-research/pull/52)。

命名快照独立复验同时覆盖 CLI 建立、Edge 读取并预览、CLI 在预览后提交以及 Edge 重新预览恢复。旧预览失败无新版本。恢复记录、关系、两份作者视图、语境和历史版本后，内容逐项与命名快照相同。E 另查重复名称失败、同请求重试返回原结果、网页新快照可由 CLI 查询，及恢复前提交、原输入的 SHA-256 保持原值。快照目前属于本机共享目录。跨格式导出完整编辑历史另行验收。[命名快照 PR #53](https://github.com/FansenXi/graduation-research/pull/53)。

## P06 浏览器本地快照

普通工作区的「版本快照」可按名称保存，通过记录、视图和编辑历史预览差异，恢复到独立的新工作区。结果在新标签页打开，原标签页保留未提交表单，菜单保留恢复前的快照。快照可从菜单导出和导入。一般工作区 ZIP 的入口负责打开当前内容和附件。

中心与 E 在实际 Edge 验证新建和取消、预览后继续提交导致旧预览失效、恢复到新的工作区，以及首页再次打开原件。对照恢复后的关系、来源、两份作者视图、来源正文和引文，核对原件保留后续编辑。恢复的记录编辑与视图编辑均可独立撤销和重做。E 用新的浏览器上下文导入快照 ZIP，再次恢复并对账。浏览器本地存储与原有 CLI 共同目录属于两个工作区入口。

运行 [local-checkpoint-menu.cjs](../../sw/tests/browser/local-checkpoint-menu.cjs) 和 [local-snapshots.cjs](../../sw/tests/browser/local-snapshots.cjs)。独立证据在工作区 `_work/integration/v1-local-checkpoints-independent/run-1795152588816/`。

独立验收发现恢复时自动跳转会丢弃原标签页未提交的记录草稿。调整为提供新标签页链接，并使预览不触发当前页的持久写入。E 对照原标签页草稿和新标签页快照，两者均可读取。另一个标签页保存后，旧预览会失效，重新预览不覆盖该标签已提交的编辑。复验见 `_work/integration/v1-local-checkpoints-independent/repair-1795152865888/`。

包含本地快照界面的候选通过 `node tests/browser/g1.cjs --desktop-only`，包括桌面 Edge 滚轮中断、模拟双指、摆钟共享对象、望远镜证据和第谷书目与跨层返回。完整命令中的 390 × 844 视口流程等待乌得勒支证据入口超时，需在移动端阶段复查。真实触屏仍无本轮验收证据。

## P04/P08 关系显示的投影身份

独立组合候选 `c3386c7` 复验两层显示、同层重复、同端点关系与一人多角色。重新排序后身份和位置保持稳定，筛选隐藏时保留覆盖目标，实际丢失的引用单独报告。修正三维关系中心点，使其按参与者计算质心。复验发现选中跨层节点时新显示 ID 的分支未高亮，改以端点实体身份识别后独立通过。现有概览和研究层的默认投影、拓扑、原 ID、对象姿态和连线状态逐项一致，真实领域包哈希保持原值。

复跑 [authored-display-projection.test.mjs](../../sw/tests/runtime/authored-display-projection.test.mjs) 和 [spatial.test.mjs](../../sw/tests/runtime/spatial.test.mjs)。作者图层保存、重叠边点选及样式覆盖的 GUI 和 CLI 门禁继续实施。[关系身份 #46](https://github.com/FansenXi/graduation-research/issues/46)。

## P05 引文的文本位置核对

用合成的旧版页和换序后的 OCR 文本核对原定位。旧版可查时保留原出处。新版本中原位变更、摘录在同页多次出现或两个副本使用同一版本 ID 却正文不同，都不会高亮错误目标。可返回同页文本候选，引用保持原版。缺少旧版本、页或正文分别报告。Unicode 使用码点计数，独立复验包含增补平面字符及 10,000 组候选搜索对照。运行 [citation-version.test.mjs](../../sw/tests/runtime/citation-version.test.mjs)。源码证据限于给定文本比较；版本存储、旧版材料和真实书目的逐字核对仍待验。[引文 PR #58](https://github.com/FansenXi/graduation-research/pull/58)。

## G1 第谷专题回归

E 在 Edge 二维与三维独立运行现有种子。由第谷精密观测进入仪器与观测、数据整理和星表组织，读取关联的参考书目及待核查说明。选择星表中的对数计算后，缩回实际到达对数骨架，显式返回回到第谷入口。前后 ZIP 的全部解码资源相同，领域包哈希保持原值。专题保持草稿且未写入历史主张。二维用例纳入 [g1.cjs](../../sw/tests/browser/g1.cjs)，三维证据另有截图及相机状态。[专题 PR #57](https://github.com/FansenXi/graduation-research/pull/57)。

## P05 搜索和临时定位

独立 Edge 用例从已平移的摆钟专题选中状态连续定位专题外的汉斯·利珀希和研究单元外的航海计时活动。真实二维画布绘出节点文字，三维投影的节点实际进入视口。退出后相机姿态、额外缩放、导航、选中、专题、视角、研究单元和可见投影恢复。临时定位前、中、后的 ZIP 资源和 IndexedDB 内容相同，写入计数保持原值。

复跑 [search-visibility.cjs](../../sw/tests/browser/search-visibility.cjs)。作者图层的原因解释和临时展示随 #46 单独复验。[搜索 PR #60](https://github.com/FansenXi/graduation-research/pull/60)。
