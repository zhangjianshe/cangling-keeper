# Inkling-2-Mini 前缀缓存验证

日期：2026-11-29（北京时间）。已将开启前缀缓存后的配置持久化，保留双卡 1M、单并发和图片能力。

## 生效配置

- TP=2 / EP=2，context_length=max_total_tokens=1,048,576，max_running_requests=1。
- 移除 `--disable-radix-cache`，新增 `--enable-cache-report`，OpenAI 响应通过 `usage.prompt_tokens_details.cached_tokens` 上报真实命中数。
- `--swa-full-tokens-ratio` 从 0.01 调整为 0.005；实际 SWA 池为 5,120 token，完整 KV 池仍为 1M。
- Mamba 状态缓存 32，策略由引擎解析为 extra_buffer；page size 128，chunked prefill 1024。
- 保留 BF16 KV、FA4、关闭 CUDA Graph、图片能力和 Inkling 工具解析器。未改模型权重及 loop passes，Qwen 服务配置未变。

## 1M 精确重复和多轮续聊

首、中、尾三个不同标记均检索正确，所有请求正常 stop 结束且实际输入 token 与预先分词计数一致，无截断。

| 阶段 | 输入 token | 缓存 token | 耗时（秒） | 输出 token（含 reasoning） | 结果 |
|---|---:|---:|---:|---:|---|
| cold | 1,039,966 | 0 | 367.856 | 145 | 正确 |
| repeat | 1,039,966 | 1,039,872 | 18.712 | 158 | 正确 |
| continuation | 1,040,006 | 1,039,872 | 18.673 | 158 | 正确 |

同一输入的重复请求约加速 **19.66 倍**；重复及续聊命中约 99.99%。输出 token 数略有差异，完整计数见表，不把总耗时等同于纯预填充时间。

## 多轮工具调用

三轮 lookup 调用与回传，固定自动工具模式；另将最后一个工具结果改成 777，验证不会错误复用旧答案。7 个模型请求共耗时 **60.571 秒**，累计输入 1,021,265，命中 875,008（含首轮冷请求，合计 85.68%）。后续短回答约 1.7 秒。变更工具结果后正确输出 `GAMMA = 777`。

对照阶段的强制工具/禁止工具交替模式：关闭前缀缓存时 6 请求 203.046 秒；开启后 6 请求 176.528 秒，但命中数仍为 0。分词检查确认 forced 与 none 模板仅有 1 个公共前缀 token；切换模板会使长前缀失配。因此这两组耗时差异**不归因于缓存命中**，也不将自动工具模式与不同协议的基线直接计算加速倍数。

## Keeper 真实工具任务

严格验收通过：5 轮、4 次工具调用，耗时 104.35 秒。预期缺失文件错误恢复、apply_patch、实际 run_tests、独立检查及输入测试文件保留均通过。

Keeper/CIS 收到 28,800 缓存 token / 57,111 累计输入（50.43%）；工作预算 1M，任务上限 128 轮 / 128 次工具 / 1800 秒。累计输入不是单次窗口长度。

前次无缓存 Keeper 探针为 8 轮、7 次工具、228.75 秒；本次为 5 轮、4 次工具。行动路径和输出长度不同，不能据此把时间差全算成缓存收益。

## 显存与回归

- 关闭缓存阶段峰值：31,696 MiB/卡。
- 开启缓存阶段峰值：31,770 MiB/卡，最少空闲 340 MiB；两个阶段最大值相差 74 MiB。
- 约每 2 秒采样，开启阶段涵盖长前缀工具请求、1M 冷输入/重复/续聊、Keeper 任务及 64×64 图片回归。
- 未出现 OOM、Pod 重启或断言错误；图片正确识别为 Red。测得的是这些工作负载的峰值，不是对任意输入形状的显存保证。保持单并发。

## 持久化和记录

远端配置和脚本：`/opt/cl/share/cangling/llm-serving/deploy/inkling-2-mini/prefix-cache-20261129/`。`before.json` 和 `manifest-before.json` 保留修改前配置；主 `deployment.json` 和 `status.json` 已同步。运行配置通过 get_server_info 再次确认。

实际 Keeper 探针：`/tmp/keeper-inkling-prefix-live/`，临时登录令牌已清除。显存监测服务已停止。原始数据：[2026-11-29-inkling-prefix-cache.json](2026-11-29-inkling-prefix-cache.json)。
