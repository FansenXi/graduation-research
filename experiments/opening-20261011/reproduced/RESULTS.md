# 开题证据与覆盖复现

面向机器人学习策略的更新验证系统研究与实现

从逐次执行记录重新计算；保留会话、历史确认和重复核验身份。结果属于固定初态池描述。

| 任务 | 初态池 | 覆盖状态 | 父成功 | 子成功 | 成功丢失 / 失败修复 | 净变化 |
|---|---|---|---:|---:|---:|---:|
| put_the_bowl_on_the_plate | [10,30) | OBSERVED_COMPLETE | 20/20 | 20/20 | 0 / 0 | +0.0 pp |
| put_the_bowl_on_the_plate | [30,50) | UNMEASURED | 未知 | 未知 | 未知 | 未知 |
| put_the_cream_cheese_in_the_bowl | [10,30) | OBSERVED_COMPLETE | 20/20 | 20/20 | 0 / 0 | +0.0 pp |
| put_the_cream_cheese_in_the_bowl | [30,50) | UNMEASURED | 未知 | 未知 | 未知 | 未知 |
| put_the_bowl_on_the_stove | [10,30) | OBSERVED_COMPLETE | 19/20 | 16/20 | 4 / 1 | -15.0 pp |
| put_the_bowl_on_the_stove | [30,50) | OBSERVED_COMPLETE | 16/20 | 18/20 | 2 / 4 | +10.0 pp |
| put_the_wine_bottle_on_the_rack | [10,30) | OBSERVED_COMPLETE | 20/20 | 20/20 | 0 / 0 | +0.0 pp |
| put_the_wine_bottle_on_the_rack | [30,50) | UNMEASURED | 未知 | 未知 | 未知 | 未知 |
| open_the_top_drawer_and_put_the_bowl_inside | [10,30) | OBSERVED_COMPLETE | 17/20 | 19/20 | 0 / 2 | +10.0 pp |
| open_the_top_drawer_and_put_the_bowl_inside | [30,50) | OBSERVED_COMPLETE | 18/20 | 19/20 | 1 / 2 | +5.0 pp |

## 完整性与边界

核验 107 个来源文件、48 个执行单元。

覆盖目录含5项任务×2个初态池；未测项保持未知，不意味着此前实验违反协议。
重复执行逐项列在JSON报告中，不累计为独立样本。历史确认池已经访问，后续新方法只能将其作为开发证据。
成本按执行回执及会话范围分别保存；缺失成本未知，未进行方法总成本或统计接受判断。

## 未完成执行与异常

- attempt-01-parent-history：缺失24，额外0，技术错误0，回执完成=False。
- attempt-02-parent-history：缺失0，额外0，技术错误24，回执完成=True。

## 后续缺口

真实信号接入、预算比较程序、计划执行反馈、独立更新族测试、短程探测和正式接受规则留到开题后。
