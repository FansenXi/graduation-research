# 模块接口与状态契约

本契约对应trajectory_game.core.v2.1。模块路径、符号、依赖和配置以[模块清单](modules.json)为主记录，实现按已提交的架构版本推进。

## 数据类型

所有下表类型定义在src/trajectory_game/contracts.py，采用具名不可变数据对象。列表字段在模块边界使用tuple。ID使用字符串，帧号使用整数，时长使用整数纳秒，坐标和速度采用米与秒。诊断数据使用有声明含义的JSON字段。

| 类型 | 必需字段与含义 |
|---|---|
| ActorState | actor_id、position_sl_m、velocity_sl_m、body_heading_rad、motion_heading_rad(低速时None)、box_vertices_sl_m、availability |
| InitialStateSpec | position_sl_m、velocity_sl_m、body_heading_rad；参与者几何由后端建立 |
| WorldFrame | episode_id、frame、native_frame、time_ns、actors、feedback、contact_events；actors按稳定actor_id组织 |
| ObservedActor | actor_id、position_sl_m、velocity_sl_m、body_heading_rad、motion_heading_rad、box_vertices_sl_m、observed_frame、available_frame、valid、uncertainty |
| ObservationSample | observation_id、observed_frame、available_frame、own_state、observed_actors |
| Observation | actor_id、observation_id、observed_frame、available_frame、own_state、observed_actors、public_map、history |
| PublicGeometry | road_frame、ego_lane_lateral_bounds_m、conflict_s_m、conflict_margin_m；冻结的共同道路信息 |
| FeatureSpec | spec_id、encoder_version、各字段名称单位坐标估计器窗口锚点有效性及最大陈旧时间 |
| FeatureFrame | actor_id、spec_id、data_frame、available_frame、values、valid_mask；speed_instant与speed_fit_past_1s分别命名 |
| BeliefState | actor_id、hypothesis_probabilities、data_frame、filter_frame、last_observation_id、model_version、evidence；证据时刻与滤波时刻分别记录 |
| GoalSpec | goal_ref、owner_actor_id、region、kind(final或temporary) |
| TaskSpec | final_goal、temporary_goals、completion_rule、dwell_frames；目标区域内停止并持续dwell_frames后确认到达 |
| TaskView | actor_id、final_goal、allowed_temporary_goals、own_task_status；只包含自己的目标 |
| ActionCandidate | candidate_id、action、goal、desired_speed_mps；WAIT与STOP速度目标为0 |
| ReferenceSample | frame、position_sl_m、speed_mps、heading_rad |
| ReferenceTrajectory | frame_id、start_frame、end_frame、samples；用于假想展开 |
| PreviewTiming | decision_frame、reaction_delay_frames、control_application_lag_frames、horizon_frames、step_frames、physics_step_ns；步长由ClockSpec注入 |
| ResponseBranch | candidate_id、other_actor_id、hypothesis、probability、trajectory、validity与模型版本 |
| ResponseBundle | actor_id、origin_frame、candidate_ids、branches、model_version、coverage；分支概率按候选及他方分别归一化 |
| CandidateScore | candidate_id、feasible、progress_cost、waiting_cost、risk_cost、effort_cost、switch_cost、total_cost |
| DecisionContext | actor_id、frame、observation、features、belief、task、preferences、own_feedback、active_intent、active_plan；固定自车不使用的观测特征信念可为None |
| DecisionRecord | actor_id、frame、candidates、responses、scores、selected_candidate_id、proposed_intent、rng_key、policy_version |
| BehaviorIntent | actor_id、intent_id、sequence、action、goal_ref、desired_speed_mps、proposed_frame、replaces |
| ActiveIntent | intent、activated_frame、age_frames；提出意图由behavior持有，生效状态由scheduler持有 |
| PendingIntent | intent、eligible_frame、delay_frames |
| SchedulerSnapshot | actor_id、frame、active_intent、pending_intents；只读调度记录 |
| MotionPlan | actor_id、plan_id、intent_id、frame_id、generated_frame、valid_from_frame、valid_until_frame、phase、samples |
| ActorCommand | actor_id、control_mode、plan、evidence、direct_control。trajectory 携带 plan，vehicle_control 携带 direct_control |
| ActuatorCommand | actor_id、command_id、plan_id、intent_id、issued_frame、apply_frame、valid_through_frame、control_type、control_values、saturation。原生自车控制的 plan_id 与 intent_id 为空 |
| ExecutionFeedback | actor_id、frame、own_state、applied_command_id、control_readback、tracking_error |
| ContactEvent | frame、actor_ids、event_kind、evidence；原生接触与几何重叠分列 |
| TaskResult | frame、per_actor_status、goal_events、contact_events、joint_status、termination_reason |
| FrameRecord | world_frame、per_actor_observations、features、beliefs、decisions、pending_intents、active_intents、plans、issued_commands、task_result |
| EpisodeSummary | episode_id、participants、task_outcome、fault、frame_count、clock、artifact_manifest、architecture_id |
| CleanupReceipt | owned_actor_ids、destroyed_actor_ids、errors、world_ticks_requested |

## 配置类型

| 类型 | 内容 |
|---|---|
| ClockSpec | physics_step_ns、observation_period_frames、behavior_period_frames、motion_period_frames、control_period_frames、control_application_lag_frames |
| ObservationSpec | range_m、delay_frames、attention、noise、supported_visibility；采样周期由ClockSpec持有，注意和噪声随机键分别登记 |
| MotionSpec | kind、desired_speed_mps、max_speed_mps、acceleration_limit、deceleration_limit、heading_rate_limit、stop_speed_epsilon、turn_speed_mps、heading_tolerance_rad、motion_heading_min_speed_mps、transition_timeout_frames；到达半径由GoalSpec持有 |
| BeliefModelSpec | hypothesis_names、initial_probabilities、transition_matrix、observation_uncertainty、probability_floor、model_version |
| ResponseModelSpec | horizon_frames、step_frames、other_reaction_delay_frames、各假设的加减速设置、几何余量、模型版本 |
| PreferenceSpec | progress_weight、waiting_weight、risk_weight、effort_weight、switch_weight、choice_temperature |
| DelaySpec | 固定或有限离散延迟分布、单位为物理帧、采样目的键 |
| ActorSpec | actor_id、role、kind、blueprint、point_half_extent_m、initial_state、task、preferences、observation、feature_spec、belief、response、behavior、reaction_delay、motion、executor、ego_segments；字段按role能力校验 |
| SceneSpec | map、road_frame、public_geometry、actors、timeout_frames、tail_frames、warmup_frames；各任务随actor登记 |
| RunSpec | schema_version、architecture_id、carla_quality、scene、clock、episodes、resources、recording、evaluation、source_manifest |

configuration在启动前校验枚举、范围、周期、目标归属和组件能力。MVP注册的参与者为vehicle和pedestrian，后端为point与carla，行为为rule与belief；不支持的组件组合在装配前报告具体字段。

scenario中的clearance_m、overlap_area_m2和inside_goal为预测、运动及评价提供共同几何定义。几何采用道路坐标中的凸多边形，距离与面积分别以米和平方米计，重叠时clearance_m为0。到达半径仅由该GoalSpec的region决定。

scenario.rectangle_vertices统一根据中心、半长半宽和身体朝向构造多边形。PointSimulator使用同一几何函数计算反馈与事件，行为评分也直接使用共同几何函数。

[RunSpec样例](run_spec.example.json)给出完整首版参数结构。感知、信念、偏好和响应参数标记为工程初值；控制器数值沿用B041的pi_hold设置。参与者采样周期由ClockSpec统一持有；目标半径由GoalSpec统一持有。ResponseModelSpec中的other_reaction_delay_frames用于假想他方响应，自己的正式行动延迟由IntentScheduler按DelaySpec管理。

## 调用与生命周期

每个组件按模块清单的公开签名实现。configuration先解析并冻结RunSpec，再创建本回合组件。episode开始时为每个参与者分别reset；新回合创建新的状态实例。SimulatorPort固定reset、apply_batch、tick和close四个操作，行为组件实现BehaviorPolicyPort的reset与decide。

Runner缓存组件返回的不可变消息，用于协调、构造DecisionContext和记录；业务状态仍由所属组件唯一持有。Scheduler.snapshot返回只读队列。MotionGenerator.generate每物理帧调用，内部依据统一ClockSpec、意图激活及跟踪状态决定生成或续用当前计划。

固定自车只装配自己的计划提供器与执行器，NPC装配完整观测、信念及行为链路。PublicGeometry由configuration单独注入观测构建器。首个可用观测在初始化时建立，后续注意丢失产生缺失观测；行为层在观测过期时提出带原因的WAIT或STOP，依然经过正式调度和运动执行。

configuration构造组件时显式注入ClockSpec及该组件登记的配置；reset负责回合状态。构造函数只绑定配置和依赖，仿真对象在SimulatorPort.reset阶段创建。带frame字段的数据对象以该帧世界反馈为时间锚点，初始ExecutionFeedback的applied_command_id允许为None。

FeatureEncoder构造时接收ClockSpec，speed_plan显式接收ClockSpec，预览通过PreviewTiming取得步长。时间换算均使用同一物理时钟。

每帧按以下顺序执行：读取WorldFrame和上次控制反馈；更新任务事件；构建可用观测和特征；推进信念；激活已到期的意图；生成或续用当前计划；计算到期行为决策并提交新意图；生成自车计划；计算全部控制；批量下发；写FrameRecord；推进世界。MVP的正式NPC反应延迟至少1帧，因此本帧新提出意图进入后续帧的生效队列。行为评估时读取的active_intent与active_plan均为当前已生效版本。

观测采样到期时，即使没有新观测，也调用BeliefTracker.update(None, frame)推进滤波时间和不确定性。FeatureFrame保留最后实际数据时刻，陈旧程度在决策时计算。ResponseModel将他方估计运输到当前决策帧，并从当前自身反馈与生效计划展开候选。

同一帧全部控制计算完成后一次下发。第k帧命令标记apply_frame=k+1，其物理作用发生在k至k+1之间，在第k+1帧回读。尾段保持已完成参与者驻留。close在finally中执行，清理状态进入回执。

TaskView的完成或终止状态变化会触发一次行为决定。NPC仍由BehaviorPolicy提出WAIT或STOP并经过调度，自车提供器生成停车计划，尾段使用同一控制通道。发生组件故障时，Runner尝试发送有记录的受约束停车计划，随后清理；未推进的停车命令明确记录为尚未回读。Runner统一绑定WorldFrame与EpisodeSummary的回合标识，配置装配向评价器注入同源架构标识。

## 意图身份与运动状态

语义键由action、goal_ref和desired_speed_mps组成。连续选择相同语义键时沿用意图ID；改变目标速度也产生递增意图版本。动作参数的比较精度来自配置。

选择RETREAT后，BehaviorPolicy按自己已提出意图的goal_ref保持临时导航目标。到达该目标并停止前，候选包含继续退让及指向同一临时目标的WAIT或STOP；完成后重新开放指向最终目标的PROCEED。临时导航期间，进度成本针对已选导航目标计算；尚未选择退让及完成退让后，进度针对最终目标计算。安全停车仍可随观测更新，导航目标由本参与者保持。

MotionGenerator在新意图到来时承接自己的实际位置、速度和朝向。持续通过的变速版本更新参考速度并保持连续状态；停下或退让按对应阶段转移。候选预览与正式计划共同使用目标剩余距离约束制动，自车speed_plan同样在接近最终目标时减速驻留。调度器只在新意图上采样一次延迟，已经被较新生效版本覆盖的队列项失效。

最终目标到达每回合计数一次。临时目标只在applied_intents指向该目标时评价，按actor_id、intent_id和goal_ref去重；初始位置位于已登记退让区域时保持未激活状态。TaskEvaluator读取与当前反馈相对应的已执行意图，Runner保留上次下发与本帧回读的引用供核对。

身体朝向body_heading_rad、由速度计算的motion_heading_rad和计划中的参考heading_rad分别记录。低速时行进方向为None。行人TURN以turn_speed_mps小速度和受限参考方向完成调向，实际行进方向满足角度容差后进入退让；DECELERATE与TURN达到transition_timeout_frames仍无法满足结束条件时记录运动故障。CARLA行人控制通过移动输入接收方向和速度，因此阶段完成使用实际运动反馈。[CARLA 0.9.16源代码](https://raw.githubusercontent.com/carla-simulator/carla/0.9.16/Unreal/CarlaUE4/Plugins/Carla/Source/Carla/Walker/WalkerController.cpp)

MotionPlan覆盖的第一控制反馈帧为generated_frame+1，最后有效帧必须覆盖下次常规更新及控制生效。激活、目标变化或跟踪失效触发即时生成。计划过期或非有限数值进入组件故障路径，通信可用时发送有记录的受约束停车控制，随后执行有界清理。

## 推断与假想展开

BeliefTracker只处理未消费的可用观测。相同ID再次读取不会重复乘似然，缺失观测只推进预测及不确定性。概率保持非负且归一化。当前观测时刻、可用时刻与滤波时刻分别保存。

ResponseModel在独立局部状态中展开候选，并使用相同MotionSpec预测自己的可观察运动。候选激活前沿用active_plan，之后从已展开状态接入候选；展开包含正式延迟的模型副本、逐帧控制和有限加减速。YIELD与RESUME假设依据展开中的可观察几何与运动作出响应。各候选共用同一预测起点和时域；概率变化及冲突评估可以复算。

自身运动约束决定候选可行性，冲突风险进入CandidateScore。若所有运动候选均无效，则记录运动或配置故障；若可行候选均有风险，策略仍输出分支风险与代价，评价器按实际世界记录任务结果。

## 装配与运行入口

CPU及远端共同使用trajectory_game.cli.main，接受--config和--out。配置加载器接受正式RunSpec文件，或现有launcher冻结配置中baseline_protocol字段承载的RunSpec。资源与模型路径按配置文件及冻结清单解析。

assemble装配单回合RunSpec，EpisodeRunner.run执行该回合。CLI逐个选取episodes中的配置，分别装配新实例和输出目录，再在根目录写pilot_summary.json。Recorder在回合目录写逐帧记录与episode_summary.json。CLI的--out在配置冻结前确定唯一输出根目录。

tools/run_core.py是登记的运行入口，只调用trajectory_game.cli.main。打包时保存为冻结目录的run_core.py，并将src/trajectory_game保存为同层trajectory_game包。现有launcher继续使用client_script=run_core.py，源文件和入口的原始路径、冻结路径及哈希写入清单。CLI结束后生成launcher要求的pilot_summary.json。

CARLA只由已有GPU4隔离启动器启动，CarlaAdapter负责连接与本回合对象。配置装配在创建仿真对象前检查，接口失败、仿真故障和任务结果分列。原有model_adapter保留作未来开源模型接入依据，传感器与直接控制接口在接入前完成架构修订。

## 验收索引

| 编号 | 核验内容 |
|---|---|
| V01_types | 路径、公开符号、字段及单位符合本契约 |
| V02_clock | 整数时钟、可用时间、延迟与命令生效一致 |
| V03_permissions | 各策略输入仅含自身权限，完整记录与策略通道分开 |
| V04_goals | 最终与临时目标归属和到达计数正确 |
| V05_rng | 按actor_id、frame、purpose与draw_index索引，查询及新增角色不改变其他流 |
| V06_causality | 过去窗口、掩码、数据陈旧与未来扰动不变性 |
| V07_belief | 新证据更新、观测去重、缺失预测及历史对照 |
| V08_motion | 等待、变速、停下、转向、退让与恢复连续 |
| V09_response | 候选条件响应、概率与时间对齐、状态隔离 |
| V10_decision | 偏好进入成本，唯一选择，目标速度变化可传递 |
| V11_scheduler | 单一延迟所有者、单调版本、陈旧队列失效 |
| V12_control | 计划跟踪、约束与控制回读 |
| V13_world_loop | 统一Runner、批量控制、终态尾段与清理 |
| V14_resources | 169物理GPU4锁、UUID、冻结与实际归属 |
| V15_ego | 配置的自车分段及其实际控制与反馈 |
| V16_trace | ID、时间、候选至反馈链条、复算与文件冻结 |
| V17_evaluation | 双方任务、接触、重叠、停滞与故障分类 |
| V18_architecture | 模块路径、公开接口、依赖、状态及装配符合设计 |
| V19_configuration | 支持能力、目标、参数与版本兼容性 |
| V20_entrypoint | CPU与远端使用同一核心，正式入口与launcher回执一致 |

### N06 物理后端实现约定

CarlaAdapter 连接启动器独占的本机 RPC 端口，按 SceneSpec 加载地图、选取直线路段并建立纵向与右向坐标轴。首轮物理回合从静止开始，预热期间保持停车。每回合重载地图并登记原点、朝向、实际初态和原生对象标识。Runner 以首个正式反馈为帧零，适配器记录 CARLA 原生帧号。

适配器批量提交同一帧控制，核对 RPC 应答后推进世界一帧。实际控制通过车辆和行人 get_control 回读，浮点分量允许 1e-5 的表示误差。回读验证通过后才关联 command_id。参与者位姿、速度及三维包围盒由该帧采集，投影后的凸包用于共用几何评价。

俯视相机用于逐帧同步与视频记录。碰撞回调保留原生发生帧，随首次可读取的世界帧交给评价器，并保存发生与收到的帧号。单方重复报告合并为一次配对事件。几何重叠使用独立事件种类。收尾先停止传感器，再销毁并核查本回合对象，原生世界保持同步模式至启动器关闭进程。收尾过程推进零帧，未交付的正式配对碰撞计入清理异常。

批次客户端在 GPU4 启动器内调用 tools/run_core.py 的同一 CLI，每个场景使用独立输出目录。启动器保留源码冻结、资源锁、设备归属和服务退出证据。现有模块、端口签名及信息权限沿用 v2.1。


### CARLA 行人逐帧反馈

行人运动配置可选择 `walker_acceleration_gain`。该参数绑定 CARLA 物理后端、50 毫秒步长与 B047 使用的行人蓝图。每帧从实测自身状态生成运动计划。计划样本的 `walker_command_speed_mps` 保存受指令速率约束的 WalkerControl 请求速度，`speed_mps` 保存该指令下预计实际达到的速度。未启用该参数的配置沿用原参考生成方式。

对标定行人，一步实际速度估计为 min(请求速度, 当前实测速度 + gain × 请求速度)。候选展开以当前反馈为起点，对假想后续帧应用同一个状态转移。候选沿用当前计划时读取对应请求值，使用展开状态重新核对指令变化约束。执行器仍按当前实测状态约束请求值。跟踪误差使用实际速度与预计实际速度的差值，策略反应延迟仍由调度器持有。


### N07 行人统计先验与 PPO

`policy_models.py` 装载冻结的 B041 行人经验表、神经先验或 B039 PPO 导出权重，校验原始 JSON 字符串的 SHA256、模型标识、特征时钟和张量维度。运行配置的 `scene.actors[].behavior.policy_model` 包含 kind、asset_sha256 和 asset_json，经验与神经先验另设 weight。配置快照随 CLI 完整保存，可用同一个入口独立复跑。批次装配只携带统计聚合和冻结权重。

信念策略可读取当前可用的 `speed_fit_past_1s`，并按数据帧累计低速或移动态持续时间。缺失、过期或跨较长数据缺口时重新起算，重复帧不增加时长。先验按速度档和时长档给出 0.5 秒后的速度边缘分布。B041 的前后标签均由 1 秒位置窗口拟合。运行时把源窗口的可用时刻视为窗口末端，状态时长按 0.5 秒分档，从首个有效状态开始计 0.5 秒。候选速度使用相同的最小二乘估计，窗口结束于特征数据帧后 0.5 秒，拼接已投递的自身位置、当前实测位置和候选位置。样本按 10 Hz 对齐，端点或最小样本数不足时跳过先验评分。速度代价取负对数并在可行通过候选中扣除最小值，写入 CandidateScore.prior_cost。等待、停车、退让沿用原代价，策略保留转角分布用于后续运动先验研究。

PPO 策略以 250 毫秒为决策步，复用 B039 冻结的 20 维两步输入布局。当前 10 维由允许观测、私有偏好样本、已知场景几何和本回合时间构成，上一决策向量由策略持有。速度标签映射至当前场景最近的通过候选，退让标签绑定已登记的临时目标与受限步速。不可用候选经掩码和概率归一化处理，缺失观测进入现有安全回退。正式动作延迟由公共 IntentScheduler 管理。PPO 的动作采样使用参与者和帧索引的独立随机流。

DecisionRecord.policy_evidence 保存资产哈希、模型输入或速度概率、映射结果、分布、掩码、随机数和回退原因。两条路径都输出 BehaviorIntent，之后共享运动反馈与控制，候选预测、模型和执行器均沿用已登记的信息权限。历史规则和信念配置可按原格式装配。


### N07 时序行动策略与独立对手留出

行人 `behavior.kind=temporal` 使用冻结的二分类时序模型。特征编码使用本次可用观察和至少早 250 毫秒的已投递观察。每次观察编码公开冲突位置、车辆前后缘和速度、行人位置和速度。历史不足时沿用本次向量并记录来源。模型输出通行概率。训练标签取 B049 与 B050 已核验回合中规则／信念策略提出的 PROCEED 或 WAIT/STOP；训练与开发按种子分开。模型选择在公共间隙判定允许的候选内进行。已观察到车辆通过冲突线或在冲突线前停稳时，按已登记的通过条件推进。其余情况按冻结阈值采用模型输出。所有行动仍通过 IntentScheduler 生效。

留出对手 `behavior.kind=reactive_yield` 使用自己的 ObservationBuilder 与自身反馈。在车辆前缘进入配置的接近范围后，依据行人实测观测是否进入扩展车道区域，切换停车与巡航。该策略使用公开几何和已经投递的观测，不读取行人策略、意图或未来状态。自车提供器共用纵向参考与 PI，ActorCommand.evidence 和 FrameRecord.ego_evidence 记录实际使用的观察、触发条件和目标速度。固定自车保持原装配。Runner 可装配只有观测构建器的自车，按组件存在性更新特征和信念。

B052 用规则、信念和时序策略在相同新种子上执行预设行驶与反馈让行配对。训练与模型选择只用预设车辆历史。分别验收时序输入、候选限制、控制回读、独立对手响应、接触、重叠与任务结果。


### CARLA 低速调头的指令反馈

启用标定行人响应时，TURN 阶段使用上一帧回读的方向指令延续转向限幅，并根据当前位置更新目标朝向。在指令方向进入角度容差前请求停车，随后以调头步速启动。阶段结束仍要求实际速度达到门限且实际行进方向进入容差。位置与速度每帧从实测状态重算。候选从可用控制回读或局部预测状态展开，TURN 的方向参考按相同规则推进。


### 实测调头受阻与临时目标失效

标定行人的 TURN 阶段连续 1 秒满足三项条件时进入 BLOCKED：回读的方向已经对准目标，回读的速度请求大于 0.05 米/秒，实测速度不超过 0.01 米/秒。BLOCKED 保持同一意图并生成有界停车参考，等下一次行为更新。行为层读取同一生效意图与 BLOCKED 计划，如果目标是临时目标，则在本回合将该目标从导航承诺与候选集合中移除。之后按可用观测重新比较最终目标方向的通过和停止。控制不可用、时序错误及方向指令未对准而导致的阶段超时继续记作组件故障。

B091环境接触约定：与外部环境物体碰撞的ContactEvent.actor_ids只包含本任务参与者，evidence.scope为environment，other_id及other_type保存外部对象。任务参与者之间仍记录双方ID。TaskEvaluator依据正式接触事件终止回合。

B091视觉配置约定：正式SimLingo基线采用Epic画质；低画质诊断显式设置resources.degraded_visual_audit=true。launcher的最终画质写入回合RunSpec，协议、启动命令和回合配置须一致。

### B092 终止后的目标事件

TaskEvaluator在回合首次进入终态的帧完成最后一次目标判定，并冻结complete集合、目标计数和目标事件。收尾帧继续记录实际运动、等待、接触与重叠；新的接触仍按现有优先级记入安全结局。超时后到达目标的实际位置保留在FrameRecord，个人任务状态保持terminated。EpisodeSummary只统计正式任务期间达到的目标。
