# G1 实体设备验收

用同一份生产构建复跑下列任务。测试前记录构建提交、操作系统、浏览器及版本、设备型号、显示分辨率、刷新率和渲染模式。用于浏览器验收的生产目录是 sw/apps/web-react/dist。通过 HTTP 提供静态文件，完整保留 assets 和 packs。设备直接打开 /?pack=history-seed；实验场为 /motion-lab.html。

| 环节 | 操作和观察 |
| --- | --- |
| 正式图谱二维 | 搜索摆钟与精密计时，打开关联专题。双指张开，核对合同链接。选航海计时与船体摇摆，双指收拢，确认返回航海与经度。点返回专题入口，确认恢复摆钟。 |
| 正式图谱三维 | 用相同资料复跑，观察双指中心附近的内容是否保持可辨。中途反向，确认画布连续响应且不触发误选。缩小后应回到航海与经度，历史保留进入点和航海焦点。 |
| Motion Lab | 选微观移动后跨区返回，沿偏离中心的指针或双指推进。切换航海试验并退出。检查前景离屏、镜头转向、最终落点和反向操作。导出轨迹 JSON，并保留录屏。 |
| 稳定性和性能 | 用相同资料分别完成正式二维、三维流程。采样帧时间、交互延迟和长任务，另外记录启动和切换时的异常及降级情况。记录真实设备和浏览器，保留原始采样及屏幕录像。 |

每项登记通过、失败或未执行，附截图、录屏或性能采样。模拟触屏、桌面浏览器与实体设备的证据分别记录。正式三维与 Motion Lab 的效果也分别判断。

关联 GitHub #13、#14、#16、PR #18。当前桌面 Edge 生产验证与实体设备验收分开登记。

## 复验构建

首次实体设备复验可使用 b2d1458（PR #18 对应源码 0ec7cb8）的生产包。协调机上的归档为 _work/integration/mailuo-g1-b2d1458-device.zip，SHA-256 为 1A96A0BF360F6E663E24B8A4897F6F4166E191B74CF50AAD403FBC02CD25D64E。归档检查确认包含正式图谱、Motion Lab、静态资源和两套领域包。将解压目录用测试设备可达的 HTTP 服务提供，分别打开：

- 二维探索 /?pack=history-seed
- 三维探索 /?pack=history-seed&renderer=3d
- 运动实验 /motion-lab.html

同一生产构建已在 Edge 录制 Motion Lab 穿越及跨锚点返回，录屏和终点截图位于协调机 _work/integration/g1-production-b2d1458。录像用于审阅镜头运动，实体触屏和目标设备采样按上表单独记录。

后续实体复验改用含来源导入的 643f45f 生产包。协调机归档为 _work/integration/mailuo-g1-643f45f-device.zip，SHA-256 为 EC2BF14F2E81FBFFDA7A0A276F5BC30F9272268C8407A79ADFB366CF8418D396。运行入口与上一构建相同。

当前复验包以 adec9cb 为准，含三维历史路径名称修复。协调机归档 _work/integration/mailuo-g1-adec9cb-device.zip，SHA-256 为 CE3C4A6C4EC81C1831D294D30330A7B2438EFCDDA6B25C6422CC03F18F9A14FA。Web 类型检查、四入口生产构建、完整 Edge G1 和 Motion Lab 用例均通过。截图、录像与无头采样保存于 _work/integration/g1-adec9cb-device-evidence。
