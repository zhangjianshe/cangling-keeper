# Qwen Coder Next / Inkling-2-Mini：按需能力发现评估

日期：2026-12-08。本地 Keeper 0.0.149，真实配置的 Qwen Coder Next 和 Inkling-2-Mini，通过 Keeper 会话 API、模型服务及真实 CIS 公开统计 / Exa MCP 执行。未使用模拟模型或伪造工具返回。每个模型同一时刻只运行一个案例；两个模型并行。

## 结论与边界

两种模型均完成五类测试的验收覆盖：MCP 发现并查询、技能发现与正文加载、未命中后换关键词、自然输入补充工具并计算、跨服务发现网页搜索和正文读取。

这不是“一次全绿的十个会话”：最后一轮完整十案例仍发现 Qwen 选用不变价 GDP。修复统计口径后重跑两模型该案例；改用十进制计算后，又重跑两模型五年均值。下表和会话记录采用完整轮其余三案例加上述四个定向回归。保留了所有失败阶段，不能据此推导生产成功率。Qwen 最后两项仍各有一次被运行时拒绝的错误查询，均在同一会话纠正；Inkling 最终选取的五项没有失败工具调用。

## 相同测试

1. 显式 search_capabilities，真实查询 2025 年全国 GDP。
2. 搜索 earth-workbench，再 load_skill 正文，不执行地球操作。
3. 搜索不存在的 zz_unmatched_728193，再以 GDP statistics 搜索，实际查询 2024 年 GDP。
4. 不提示发现工具名称，查询最近五个完整年度 GDP 并计算均值。
5. 查询 GDP 后，自主发现网页搜索和正文读取，给出国家统计局 GDP 定义链接。

原始提示均禁止命令和创建文件；未通过额外提示指定正确答案、目录 ID 或模型内部步骤。实际验收包括：generationStatus=complete；无错误消息、意外审批或禁止的命令/写文件调用；有真实查询回执；大结果引用校验完整文件 SHA-256；技能确实调用 load_skill；跨服务确实读取网页正文；最终数值与回执一致。

校验值为此次真实国家统计局目录返回的普通现价口径，单位亿元：2021 1173823.0、2022 1234029.4、2023 1294271.7、2024 1348066.2、2025 1401879.2；合计 6452069.5，均值 1290413.9。明确要求不变价或支出法等特殊口径的请求仍允许，不把其数据视作错误。

## 工具定义占用

| 模型 | 五类验收覆盖 | 初始 MCP 定义 / 可用定义 | 五项首次业务请求定义合计 | 全目录对照 | 减少 |
|---|---:|---:|---:|---:|---:|
| qwen-coder-next | 5 / 5 | 4 / 30 | 44,110 bytes | 187,372 bytes | 76.5% |
| inkling-2-mini | 5 / 5 | 4 / 30 | 42,137 bytes | 185,399 bytes | 77.3% |

度量来自 requestContextStats。对每项取首个包含完整目录基线的请求；比较相同原生工具下，按需 MCP schemas 加发现入口，与移除发现入口、放回全部授权 MCP schemas 的序列化 UTF-8 字节数。这是构造的定义基线，不是另跑全量工具模型的 A/B；不是全对话 token、总上下文、费用或速度下降比例。后续发现会增加已加载定义，不能把首轮节省率套到所有轮次。

## 发现和修复

- 猜测 MCP 哈希名称、调用未加载工具：执行端拒绝，返回本轮允许目录的候选；下一轮实际提供已发现定义，不连接猜测服务。
- 英文 GDP 检索排序、中文指标精确匹配不足：补充有界领域别名和标题排序；保留未命中换词路径。
- 大目录超过原 40 KB 限制：文本上限改为有界 1 MiB，完整结果先落快照再裁剪；目录返回最多八条保留真实引用的摘要和分页指引。另做两模型大结果读取回归，52908 字节快照均能继续读取且 SHA-256 一致。
- 目录引用混用、猜全国地区代码：保存真实 dataset/root/indicator/region 引用，已观察到的引用在查询前成组校验。
- 空值误推断未发布、训练知识截止年替代最近年度：提供空值纠错说明、真实年度候选、当前日期，并校验已知数据源的最新完整年度。
- 未指定口径时选择不变价或支出法：对内置公开统计服务，未指定时采用普通现价 GDP；明确特殊口径仍可查询。
- 五个值正确但平均值算错：同指标、地区、单位、年度记录使用十进制整数计算，mean/sum 返回十进制文本，均值最多六位小数；最终同单位均值与计算证据核对，不符则要求改写。
- 技能已加载却被业务证据规则误拦截：技能加载/目录发现分别按真实工具回执判断，不据此宣称业务执行成功。
- 显式禁止命令仍尝试运行 Python：相关原生定义过滤加执行端拦截，仅识别有限明确短语，不宣称通用自然语言沙箱解析。
- 发现、加载本身误触发开发计划：范围判断区分目录操作和开发，不要求无关计划更新。

以上统计适配仅用于识别的内置 CIS 公开数据服务；能力白名单、账号/项目范围和原审批机制保留。

## 评估阶段（均保留原始失败）

| 原始证明文件（/tmp 下） | 会话数 | 说明 |
|---|---:|---|
| keeper-discovery-two-models-before-fix.json | 10 | 初始失败包括旧年份、工具名称和禁止命令 |
| keeper-discovery-two-models-after-fix.json | 10 | 核心修复后回归，仍有恢复重试 |
| keeper-discovery-two-models-final.json | 10 | 发现空值解释、均值窗口、技能证据问题 |
| keeper-discovery-two-models-targeted.json | 4 | 最近五年及大型快照读取 |
| keeper-discovery-two-models-last-regression.json | 4 | GDP、技能加载 |
| keeper-discovery-two-models-fallback-final.json | 2 | Qwen 引用/地区混用失败 |
| keeper-discovery-two-models-reference-final.json | 2 | 引用修复后可恢复，Inkling 检索轮次偏多 |
| keeper-discovery-two-models-compact-final.json | 2 | 有界目录摘要后再次回归 |
| keeper-discovery-two-models-unified-final.json | 10 | 发现特殊口径排序问题 |
| keeper-discovery-two-models-accepted-final.json | 10 | 发现 Qwen 均值数字错误 |
| keeper-discovery-two-models-computed-final.json | 10 | 均值正确，Qwen 未命中案例选不变价 |
| keeper-discovery-two-models-price-decimal-final.json | 2 | 默认口径修复后两模型通过；Qwen 一次被拦截后恢复 |
| keeper-discovery-two-models-exact-mean-final.json | 2 | 十进制计算回归；Qwen 旧年份被拦截后恢复 |

合计 78 个真实模型会话，含失败与重跑；不是 78 次全部成功。开发过程改变了实现，不混算为一个成功率。/tmp 文件为本机详细临时证明，持久的验收摘要见同名 JSON；完整工具回执和消息可按以下会话 ID 在本地数据库复查。

## 最终验收会话

| 模型 | 测试 | 会话 ID | 阶段 |
|---|---|---|---|
| inkling-2-mini | MCP发现与真实查询 | 4c96493c-a825-4b51-9be1-c2bedfb05205 | 完整十案例轮 |
| inkling-2-mini | 技能发现和加载 | 5acf97c0-e1aa-4ef6-a6fb-1377bdbfe646 | 完整十案例轮 |
| inkling-2-mini | 未命中后继续发现 | e4cf6c3b-203a-4c01-871a-f829f65876d2 | 口径定向回归 |
| inkling-2-mini | 自然输入自动选择并计算 | a3e7d350-cf74-45ef-93b1-8abb78dde9bb | 均值定向回归 |
| inkling-2-mini | 自然输入跨服务补充发现 | cdf694e4-4f9c-41af-b6ac-a12884bfb26a | 完整十案例轮 |
| qwen-coder-next | MCP发现与真实查询 | b90ced6c-5805-44e3-93b6-9c0ca05b1dd9 | 完整十案例轮 |
| qwen-coder-next | 技能发现和加载 | 99180fe0-1e3f-4ec4-9a62-14c563dcf9d6 | 完整十案例轮 |
| qwen-coder-next | 未命中后继续发现 | 0c757a78-83f7-4eb8-990b-cca908b26707 | 口径定向回归 |
| qwen-coder-next | 自然输入自动选择并计算 | 5a127aca-adf0-4d8a-a3ef-589a8eafa070 | 均值定向回归 |
| qwen-coder-next | 自然输入跨服务补充发现 | 922fade9-acc7-4191-96b3-c61272cde1d5 | 完整十案例轮 |

## 构建和部署验证

- cargo test --lib -- --test-threads=1：388 passed，1 ignored，0 failed。
- 并行全量测试曾出现 single_instance 锁恢复测试失败；单独复测和串行全量通过，未把该并行结果写成全绿。
- cargo build --release 成功；备份并替换本机安装程序，通过 systemd 重启；/api/health 正常，版本 0.0.149。
- 替换前确认没有模型任务和待审批工具；验证后无残留运行任务。
- 发布二进制 SHA-256：`c32e34de7e341f4d05e63837c63c9997a4d4486f96f59a83710cafc63d9e59c8`。
- src/*.rs 与 prompts/*.md 的文件名/内容有序聚合 SHA-256：`77989b2b3083720daa759a6accb8e5979a2c3dd6a22ea6764be3d7702fe99c5c`。
