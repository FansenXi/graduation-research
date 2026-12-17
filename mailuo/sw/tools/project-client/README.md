# CLI 与 MCP 接入

从 `mailuo/sw` 目录使用 Node.js 22.12+ 和 npm。首次检出运行 `npm ci`。运行 `npm start` 将编译内核和前端，再启动本机项目服务。服务在标准输出报告浏览器地址，默认是 `http://127.0.0.1:5180/`。下次使用同一数据目录启动，可从首页接续项目会话和编辑历史。

服务默认在当前用户的 `~/.mailuo/projects` 保存工作会话和本机客户端凭据。自定义存储位置时，将 `MAILUO_SERVICE_ROOT` 设为独立的本机用户目录。可通过 `MAILUO_SERVICE_PORT` 指定端口，通过 `MAILUO_SERVICE_TOKEN` 提供自管的访问令牌。CLI、MCP 和服务使用相同的目录，或使用相同的显式令牌。客户端连接自定义地址时设置 `MAILUO_SERVICE_URL`。

## CLI

下例使用 PowerShell，并设置 UTF-8 以正确读取中文项目。先在界面建立或打开一个项目，在另一个终端列出会话，按名称选取其 `sessionId`，再连接并读取。每次连接得到独立的 `clientId`。

```powershell
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
node tools/project-client/cli.mjs list
$session = Read-Host '项目会话 ID'
$connected = @{sessionId=$session} | ConvertTo-Json | node tools/project-client/cli.mjs connect --input - | ConvertFrom-Json
$client = @{sessionId=$session; clientId=$connected.clientId}
$client | ConvertTo-Json | node tools/project-client/cli.mjs snapshot --input -
```

`node tools/project-client/cli.mjs --help` 列出命令。`COMMAND --help` 输出该命令的输入结构。命令接受 UTF-8 JSON 文件（`--input request.json`）或标准输入（`--input -`）。例如，对原项目文件执行 `open --file research.mlproj` 会创建新会话；`connect` 加入已打开的会话。保存时将 `sessionId`、`clientId` 和 `expectedRevision` 传给 `export --input export.json --output research-copy.mlproj`。输出文件必须是新路径。

`preview` 和 `commit` 接受相同的普通编辑请求，包括目标修订、唯一请求 ID 和操作数组。一次提交对应一次事务。`undo` 和 `redo` 也需要预期修订与请求 ID。传输中断后，使用**相同的请求 ID、修订及操作内容**重试，可由服务核对已发布的结果。命令会将服务错误写入标准错误并返回非零退出码。

需要处理复制、粘贴、删除、融合等操作时，使用 `plan` 请求预览，再以同一客户端、请求 ID、修订和服务给出的 `previewId` 调用 `confirm`。确认复制时传原 `parameters.request`；其他计划的 `parameters.intent` 取自服务返回的预览。用户决定、目标或项目修订改变后重新预览。剪切之前用 `mark_cut` 绑定选中的具体显示。

例如，给书页案例中的“满德商行”改名，先用 `snapshot` 查到该记录的 ID 和项目修订。调用 `plan` 时选 `kind: "field-intent"`，在 `parameters.intent` 中传以下字段，另按上述约定提供会话、客户端、预期修订和请求 ID。

```json
{
  "groupId": "给满德商行改名-1",
  "edits": [
    {"kind": "record", "id": "<快照中的记录 ID>", "field": "name", "op": "set", "value": "满德商行（修订）"}
  ]
}
```

一次独立编辑使用一个新的 `groupId`。核对预览后再确认。服务读取记录、校验字段并提交，下一次 `snapshot` 就能看到新名称。MCP 的 `project_plan` 和 `project_confirm` 接受同样的输入。

## MCP

MCP 服务器通过标准输入输出与宿主通信，通过本机 HTTP 访问已经启动的项目服务。将下列片段加入宿主配置，并将 `args` 替换为实际绝对路径。使用自定义数据目录或端口时，在宿主的 `env` 中传入前述配置。

```json
{
  "mcpServers": {
    "mailuo": {
      "command": "node",
      "args": ["/absolute/path/to/mailuo/sw/tools/project-client/mcp.mjs"]
    }
  }
}
```

客户端从 `project_list` 和 `project_connect` 开始，所得会话可与界面同时使用。MCP 工具与 CLI 使用同一套命令输入。文件工具 `project_open` 接受 Base64 编码的项目字节，`project_export` 返回当前修订的项目字节，文件选择与写入由调用方控制。

## 关系改稿与组合提交

同一批修改可以调整原判断的分类、写入新判断、补充图中显示和修改笔记。Agent 可使用[改稿 Skill](../../../skills/mailuo-revise/SKILL.md)判断语境。应用界面在「语义关系」中打开一条二元关系后，可在「编辑语义」中勾选「更改类型」。只有单一关系字段的连线直接显示「更改类型」。手动保存一次类型变更会把新类型和当前语义一起记入历史。

### 读取与修订

1. 用 `project_layer_targets` 查记录、视图、图层和具体显示。用 `project_relation_context` 传连接和 `relationId` 或 `recordId`。结果包括当前修订、各项语义、参与者与笔记、类型、各图显示、可定位的来源、引文和其他已知引用。引用路径是指向当前工作区的 JSON Pointer。需要核对正文时再读 `project_snapshot`。
2. 用 `project_change_preview` 传连接、`expectedRevision`、新 `requestId` 与 `operations`。结果中的 `changes` 来自实际事务。每项给出 `kind`、`id`、`before` 和 `after`。新增实体的旧值为 `null`。视图项只返回变动的节点和关系显示。显示所引用的关系类别发生变化时，显示本身的 ID 和分支可以完全不变，影响范围以查询到的全部显示为准。
3. 用 `project_change_commit` 只传原 `sessionId`、`clientId`、`expectedRevision`、`requestId` 和返回的 `previewId`。服务端保留该客户端最新的成功预览。确认时核对预览、原修订和工作区摘要。过期、重启丢失未提交预览或变更方案时重新读取并预览。已经提交过的请求可用原确认参数重试，核对回执中的提交修订与当前修订。
4. 在项目服务中，整批对应一条撤销历史。用 `project_snapshot` 检查提交后的内容，按需要导出。重开导出文件建立新会话。需要原撤销记录时接续原会话。

### 操作清单

| 操作 | 输入 | 约束 |
| --- | --- | --- |
| `relation-type.derive` | `fromTypeId, id, label` | 创建新类型，复用原角色、字段和扩展定义。名称与 ID 不可占用已有类型 |
| `semantic.reclassify` | `relationId, semanticId, typeId` | 仅改变指定二元语义的类型。除类型 ID、版本、名称外，两份定义必须相同。原关系、语义、角色、字段和独立来源留在原处 |
| `semantic.add` | `relationId, semanticId, typeId, roles, fields` | 同一对端点添加一项独立语义，使用新语义 ID |
| `relation.create` | `id, typeId, roles, fields` | 按类型指定每个角色的参与者数组。无序二元端点对唯一，允许按类型创建多方关系 |
| `node-display.add` | `viewId, id, layerId, recordId` 和可选的 `position` | 在已有图层增加具体节点显示 |
| `relation-display.add` | `viewId, id, layerId, relationId, branches` | 分支指定 `id, role, nodeDisplayId`，引用同层显示。跨层导航独立维护 |
| `record.note.set` | `recordId, note` | 替换整篇笔记。记录在所有视图中共享 |

同一项语义和同一篇笔记在批内各写一次。依赖的类型或关系应先创建。服务先通过已有图事务校验关系，再按最终图同步语义显示，最后按各图内的原顺序增加显示。组合操作不接受整个视图替换、隐式移动、删除或直接写底层实体。删除、参与者重连和结构迁移继续使用各自的规划流程。已有通用 `project_preview` 与 `project_commit` 保持原协议。要求绑定预览结果时使用上述组合接口。

下面是一段 `operations`。它保留原通信判断的出处，用自己的语义 ID 将其归入「旧说」，同时对同一对参与者增加一条方向相反的回函。替换为实际项目中的 ID、字段和角色。新增判断的字段需由作者独立提供。

```json
[
  {"type":"relation-type.derive","fromTypeId":"letter","id":"letter-old","label":"旧说"},
  {"type":"semantic.reclassify","relationId":"r1","semanticId":"legacy-relation:r1","typeId":"letter-old"},
  {"type":"semantic.add","relationId":"r1","semanticId":"reply-1","typeId":"letter","roles":{"sender":["b"],"recipient":["a"]},"fields":{}}
]
```

`node tools/project-client/cli.mjs change_preview --help` 可查看完整 JSON Schema。跨客户端、冲突、撤销和导出示例见[真实 MCP 集成测试](../../tests/runtime/change-set-mcp.test.mjs)。

## 图层显示的增量编辑

MCP 客户端通过 `tools/list` 发现 `project_layer_targets` 和 `project_layer_edit`。工具清单提供字段类型和操作数组示例。CLI 对应命令为 `layer_targets` 和 `layer_edit`，可执行 `node tools/project-client/cli.mjs layer_edit --help` 查看结构和示例。

先读取 `layer_targets`。用返回的 `revision` 作为预期修订，从 `views` 找视图和图层，用 `records[].id` 找共享对象，用 `views[].nodeDisplays` 的 `recordId` 和 `layerId` 找具体显示。对象名称按首个视图的呈现设置解析，也可传 `viewId` 采用另一视图的设置。关系的 `name` 是界面使用的别名或关系类型名称。关系自身的名称字段与之不同时，可用 `storedName` 进一步识别。

- `node-display.add` 将已有对象放到已有图层。调用者给出新的显示 ID。同批后续操作可直接引用这个 ID。
- `relation-display.add` 为已有实体关系添加显示。每条分支使用 `relations[].roles` 中的键作为 `role`，并用 `nodeDisplayId` 选定该角色参与对象的具体显示。需要只显示部分角色时，列出所需分支即可，实体关系的参与者保持原样。
- `layer-transition.add` 连接同一对象在不同图层中的两处具体显示。`upperNodeDisplayId` 是向下导航的起点，`lowerNodeDisplayId` 是目标。

下例接着使用前文的 `$client`，会话应打开仓库中的“牛顿时代的科学协作_沿着材料读”案例副本。它在概览和《原理》图层各放一处书信显示，在概览层用两条分支显示已有通信，并建立从概览到详情的对应。用于其他项目时，从查询结果替换旧对象、视图、图层、关系及端点 ID。MCP 的 `project_layer_edit` 可直接使用 `$edit` 序列化后的 JSON 作为参数。

```powershell
$targetsJson = $client | ConvertTo-Json | node tools/project-client/cli.mjs layer_targets --input -
if ($LASTEXITCODE -ne 0) { throw '无法读取图层身份' }
$targets = $targetsJson | ConvertFrom-Json -ErrorAction Stop
$suffix = [guid]::NewGuid().ToString('N')
$overview = "display:letter-overview:$suffix"
$detail = "display:letter-detail:$suffix"
$edit = @{
  sessionId = $client.sessionId
  clientId = $client.clientId
  viewId = 'view:network'
  expectedRevision = $targets.revision
  requestId = [guid]::NewGuid().ToString()
  mode = 'preview'
  operations = @(
    @{type='node-display.add'; id=$overview; layerId='layer:overview'; recordId='r:letter1686'}
    @{type='node-display.add'; id=$detail; layerId='layer:principia'; recordId='r:letter1686'}
    @{
      type='relation-display.add'; id="display:correspondence:$suffix"
      layerId='layer:overview'; relationId='rel:letter1686'
      branches=@(
        @{id='letter'; role='letter'; nodeDisplayId=$overview}
        @{id='writer'; role='writer'; nodeDisplayId='display:overview:isaac'}
      )
    }
    @{type='layer-transition.add'; id="transition:letter:$suffix"; upperNodeDisplayId=$overview; lowerNodeDisplayId=$detail}
  )
}
$edit | ConvertTo-Json -Depth 8 | node tools/project-client/cli.mjs layer_edit --input -
if ($LASTEXITCODE -ne 0) { throw '图层预览失败' }
```

核对预览后，将同一请求的 `mode` 改成 `commit` 并再执行一次 `$edit | ConvertTo-Json -Depth 8 | node tools/project-client/cli.mjs layer_edit --input -`。整个批次形成一项可撤销历史。修订变化时重新查询和预览。若提交后连接中断，以原请求 ID、原修订和原操作重试，服务会核对已发布的结果。

图层排布使用 `layer_layout` 和 `layer_move`，MCP 工具分别为 `project_layer_layout` 和 `project_layer_move`。`layer_targets` 的 `views[].layers[].layoutMode` 显示当前模式。创建图层时 `action` 可用 `{type:'add-layer',id:'layer:new',name:'新图层',autoLayout:false}`；省略 `autoLayout` 时默认自动排布。切换现有图层可用 `{type:'set-layout',id:'layer:new',mode:'auto'}`。开启自动排布会替换该层所有自定义节点位置，应先预览并由作者确认。

移动显示时提供 `viewId`、`nodeDisplayIds` 和 `delta:{x,y}`，先设置 `mode:'preview'`。结果的 `requiresConfirmation` 非空时，作者确认后使用同一修订、请求 ID、意图及返回的 `previewId`，设置 `mode:'commit'` 和 `confirmManualLayout:true`。取消时无需提交；零位移返回 `unchanged`，无需确认或提交。切换和移动各形成一次可撤销操作。

## 入口与验证

三个入口可在一个新会话中直接对照。浏览器新建工作区，创建名为“验收节点”的记录。从页面 URL 的 `project-session` 取会话 ID，在 CLI 执行 `connect` 和 `snapshot`，应能读到这条记录。用 MCP 的 `project_connect` 加入同一会话，以返回的修订和一个新请求 ID 执行 `project_undo`。刷新原标签后，记录应消失，重做按钮可用。在界面重做后，CLI 再读快照，原记录 ID 和字段值应恢复。这样可以分别定位界面是否连对会话、外部客户端是否写入统一历史、界面是否显示服务返回的修订。

| 位置 | 职责 |
| --- | --- |
| `tools/project-client/commands.mjs` | 声明输入结构、命令名称及其 HTTP 映射，供 CLI 和 MCP 共用 |
| `tools/project-client/http.mjs` | 本机连接、授权、响应处理及导出修订核对 |
| `tools/project-client/cli.mjs` | 解析终端参数，读取输入、写入副本及返回退出码 |
| `tools/project-client/mcp.mjs` | 使用官方 MCP SDK 注册工具并启动 stdio 传输 |
| `tools/local-project-server.mjs` | 服务端 HTTP 路由，进入项目会话和领域事务 |

运行 `npm run build:core` 后执行 `node --test tests/runtime/project-clients.test.mjs`。该测试启动隔离的 Node 服务、CLI 子进程和官方 SDK 的 stdio 客户端，以带附件的书页和牛顿案例副本检查工具发现、增量图层编辑、跨入口撤销、重启后按原请求重试、重做和导出重开。
