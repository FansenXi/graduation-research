# V3 迁移和关系补全独立验收：7eab45d

- 被测提交：`7eab45d32483d4bf6e248c809e2fd9fd4db6b4d5`；旧读取器来自 `593c29910f55ccad0f287a7cc50fe639a348b49c`。
- 范围：真实生成的合成 V2/V3 ZIP 文件、命令行和包 API。不是用户的真实案例，也不构成 App 接线验收。
- 开发者现有 `node --test tests/runtime/node-delete-completion-v3.test.mjs`：14/14 通过；独立脚本最终运行 `run-9lCNGE/` 通过，保留输入、操作、命令结果、包、历史快照及摘要。

## 独立预期与实测

1. 将合成工作区转为 V2 ZIP，再显式迁为 V3 ZIP。比较旧读取器解出的 V2 原包与新读取器解出的 V3 内容，除版本号外完全一致，包括两份来源、引文、未知扩展和二进制附件。旧版 V2 CLI 与旧版 `decodePackArchiveV2` 均拒绝新包。
2. 删除 `qa:b` 后，`qa:letter` 仍存在，sender 和 author 均为 `qa:a`，recipient 为空并标记缺失；原来源、原引文保留。同一事务新增 `qa:s2/v2/p2` 正文及目标为该关系的引文；逐字段核对新旧引文与来源版本。该混合事务的历史前后快照与实际工作区逐项相同，一次撤销、重做分别恢复两侧。
3. 缺失角色的工作区拒绝 V3→V2，且失败的 CLI 不产生输出；将 recipient 补为 `qa:c` 后移除缺项标记，来源、引文保留，API 允许转换回 V2。单独位置修改 `qa:a` 时保留原位置中的未知 `vendor` 字段。
4. V2 原包 SHA-256 在所有操作前后均为 `6890662f8ca169755f949989e8c148f948de8d4ba52eabca8c6880eae35e4a73`。以源文件自身作目标和覆盖已有目标均被拒绝；已有目标字节保持不变。附件 `assets/original.bin` 的 SHA-256 为 `a5aab518b8427b5c7ef26eb504947734e3730345fb78874f3e0d65f68b533ed9`，它通过交换数据保留在工作区。

`run-t6YOLp/` 是首次测试脚本预期错误：V2 ZIP 转换会增加输入 JSON 的 `exchange.origin`，当时误将转换前 JSON 与 ZIP 内容直接比较。`run-hMH9jH/` 是脚本将只能单独执行的视图修改和删除放在同一事务；调整为单独测试位置后运行通过。两次均保留原日志，不作为产品缺陷。

## 复现

在两个指定提交各自编译 `node node_modules/typescript/bin/tsc -p tsconfig.build.json` 后，从独立测试工作树 `mailuo/sw` 运行：

```powershell
$env:MAILUO_PRODUCT_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_pr99_7eab/mailuo/sw'
$env:MAILUO_OLD_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_layers593/mailuo/sw'
$env:MAILUO_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-v3-migration-7eab45d'
node tests/browser/independent-v3-migration-7eab45d.cjs
```

脚本在证据目录中新建唯一子目录，不覆盖既有结果。开发者测试运行时将 `TEMP` 和 `TMP` 指向独立临时目录。
