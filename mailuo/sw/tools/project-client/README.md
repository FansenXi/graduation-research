# CLI 与 MCP 接入

从 `mailuo/sw` 目录使用 Node.js 22.12+ 和 npm。首次检出运行 `npm ci`。运行 `npm start` 将编译内核和前端，再启动本机项目服务。服务在标准输出报告浏览器地址，默认是 `http://127.0.0.1:5180/`。下次使用同一数据目录启动，可从首页接续项目会话和编辑历史。

服务默认在当前用户的 `~/.mailuo/projects` 保存工作会话和本机客户端凭据。自定义存储位置时，将 `MAILUO_SERVICE_ROOT` 设为独立的本机用户目录。可通过 `MAILUO_SERVICE_PORT` 指定端口，通过 `MAILUO_SERVICE_TOKEN` 提供自管的访问令牌。CLI、MCP 和服务使用相同的目录，或使用相同的显式令牌。客户端连接自定义地址时设置 `MAILUO_SERVICE_URL`。

## CLI

下例使用 PowerShell。先在界面建立或打开一个项目，在另一个终端列出会话，按名称选取其 `sessionId`，再连接并读取。每次连接得到独立的 `clientId`。

```powershell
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

## 入口与验证

三个入口可在一个新会话中直接对照。浏览器新建工作区，创建名为“验收节点”的记录。从页面 URL 的 `project-session` 取会话 ID，在 CLI 执行 `connect` 和 `snapshot`，应能读到这条记录。用 MCP 的 `project_connect` 加入同一会话，以返回的修订和一个新请求 ID 执行 `project_undo`。刷新原标签后，记录应消失，重做按钮可用。在界面重做后，CLI 再读快照，原记录 ID 和字段值应恢复。这样可以分别定位界面是否连对会话、外部客户端是否写入统一历史、界面是否显示服务返回的修订。

| 位置 | 职责 |
| --- | --- |
| `tools/project-client/commands.mjs` | 声明输入结构、命令名称及其 HTTP 映射，供 CLI 和 MCP 共用 |
| `tools/project-client/http.mjs` | 本机连接、授权、响应处理及导出修订核对 |
| `tools/project-client/cli.mjs` | 解析终端参数，读取输入、写入副本及返回退出码 |
| `tools/project-client/mcp.mjs` | 使用官方 MCP SDK 注册工具并启动 stdio 传输 |
| `tools/local-project-server.mjs` | 服务端 HTTP 路由，进入项目会话和领域事务 |

运行 `npm run build:core` 后执行 `node --test tests/runtime/project-clients.test.mjs`。该测试启动隔离的 Node 服务、CLI 子进程和官方 SDK 的 stdio 客户端，以带附件的书页案例副本检查编辑、跨入口撤销、重启后按原请求重试、重做和导出重开。
