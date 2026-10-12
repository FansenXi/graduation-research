# 父模型任务筛选结果

完成 132 次执行，技术错误0，未训练或评测子模型。确认池未启用。

| 任务 | 角色 | 开发池成功 | 成功执行步数中位数 |
|---|---|---:|---:|
| open_the_middle_drawer_of_the_cabinet | candidate | 9/10 | 135 |
| put_the_wine_bottle_on_top_of_the_cabinet | candidate | 10/10 | 88.0 |
| open_the_top_drawer_and_put_the_bowl_inside | candidate | 7/10 | 177 |
| put_the_bowl_on_top_of_the_cabinet | candidate | 10/10 | 86.5 |
| push_the_plate_to_the_front_of_the_stove | candidate | 10/10 | 122.5 |
| turn_on_the_stove | candidate | 10/10 | 75.0 |
| put_the_bowl_on_the_plate | control | 10/10 | 76.0 |
| put_the_bowl_on_the_stove | control | 9/10 | 85 |

## 冻结结果

PARENT_TASKS_FROZEN
- open_the_top_drawer_and_put_the_bowl_inside：cabinet，两轮开发初态结果稳定。

## 运行与解释

总墙钟 386.07 秒，包含入口/出口身份校验、加载、校准和诊断写盘。正式运行 4 进程。

10个开发初态只用于初筛，60%–90%为工程筛选区间；同初态两轮重复分别统计，不视作新增独立初态。父模型公开训练可能接触过这些任务。

没有比较子模型，不能报告更新导致的差异或验证方法有效。查询帧支持人工诊断，不等于每步录像或已实现的子目标/抓取重试指标。
