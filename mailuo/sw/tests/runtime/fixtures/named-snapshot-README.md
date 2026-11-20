# 命名快照 CLI 完整性样本

`named-snapshot-gui.json` 和 `named-snapshot-gui-origin.json` 是合成数据。生成脚本在真实浏览器中读取 `tests/fixtures/authored-view-two-layers.json`，创建 V2 工作区，编辑人物名称和视图坐标，调用 `createLocalSnapshot` 与 `exportLocalSnapshot`，再调用 `importLocalSnapshot` 核对恢复器接受导出。第二份样本的输入额外带有一个合成原件。两份文件不包含真实历史数据。

复现与核对步骤：

1. 构建内核后运行 `node tests/runtime/named-snapshot-cli.test.mjs`。该测试独立计算快照摘要，并以相同输入检查预览、写入、输出路径与输入字节。
2. 修复前，输入无原件样本，执行 `workspace-edit apply` 修改人物名称，命令返回 `ok: true`，输出名称为“CLI 修改”，而摘要与扩展中记录的不符。执行 `workspace-pack convert --to workspace` 也返回成功；输出新增 `exchange.origin`，摘要同样失配。
3. 在浏览器中使用原有 `importLocalSnapshot` 导入导出样本成功；修改正文后导入会报 `local snapshot checksum mismatch`。可设置 `MAILUO_PLAYWRIGHT_MODULE` 和可选的 `MAILUO_EDGE`，以一个不存在的输出路径运行 `node tests/runtime/generate-named-snapshot-fixture.mjs NEW_FILE` 重做此校验；加 `--with-origin` 可创建带原件的样本。
4. 修复后，通用 CLI 对识别出的命名快照拒绝写出，错误为 `named snapshot cannot be written by the generic CLI; import and restore it in the browser`。测试检查 apply、无变化 apply、JSON/ZIP/目录转换、存储提交与索引重建均无新输出，预览、只读操作、原件恢复及普通 V2 包仍可使用。旧 store 的当前代若是命名快照，即使 checkpoint 指向普通工作区，也只能预览恢复，不能发布新代；两份已有代文件的字节保持不变。

命名快照的完整会话仍由浏览器校验。通用 CLI 暂不承诺重新计算摘要或验证会话；即便转换不会改变工作区，也会拒绝写入该快照。原始输入始终保留。
