# Qwen Coder Next 四卡 1M CUDA Graph 优化（2026-11-30，北京时间）

原生推理、接近 1M 的长前缀工具续轮、CIS 公共流式接口及两次隔离 Keeper 任务均通过，已保存部署。原始结果见同名 JSON。

## 最终部署

- vLLM 镜像：`hub.cangling.cn/docker/vllm/vllm-openai:v0.32.0`；k3s-w1 四张 RTX 5090，TP=4，最大同时运行请求数 1。
- 最大上下文 1,048,576 tokens，前缀缓存开启，FP8 E4M3 KV；保留 YaRN 4×、`gpu-memory-utilization=0.92`、`max-num-batched-tokens=2048`、`qwen3_coder` 工具解析器。
- 移除 `--enforce-eager`，加入解码图配置：

```json
{"mode": 0, "cudagraph_mode": "FULL_DECODE_ONLY", "cudagraph_capture_sizes": [1], "max_cudagraph_capture_size": 1, "cudagraph_num_of_warmups": 1}
```

- `mode=0` 保留关闭 torch.compile；解码 CUDA Graph 独立捕获并启用，运行日志已确认捕获完成。未测试预填充图或提高并发。
- 节点 `/var/cache/qwen-coder-next/runtime-cache` 挂载到容器 `/root/.cache`，复用运行时编译缓存。模型前缀 KV 存在进程显存中；Pod 重启后重新建立。
- KV 池 1,482,862 tokens，高于保留的上下文上限。候选启动到就绪 113.0 秒。
- Keeper 目录模型上限确认仍为 1,048,576。

## 解码速度

温度 0，固定生成 128 tokens，通过 SSE 计算 `(completion_tokens−1)/(末事件时间−首个非空生成事件时间)`。本次 eager 每长度测一次，候选每长度两次，随后再复测两次；表内候选及复测为中位数。总请求耗时另含预填充、排队和工具执行，不能按解码倍数直接推算。

| 输入长度 | eager token/s | 图开启 token/s | 复测 token/s | 复测 / eager |
| --- | ---: | ---: | ---: | ---: |
| 短输入（49 tokens） | 7.37 | 132.54 | 132.33 | 17.96× |
| 32,252 tokens | 7.41 | 131.93 | 131.88 | 17.80× |
| 128,853 tokens | 7.27 | 129.15 | 129.25 | 17.78× |

本次重新测量短/32K/128K eager 基线。1M eager 门限参考同日此前完成的同镜像标签、同部署参数测试，来源记录在远端 `baseline-reference.json`；本报告的 1M 图开启数据均为本次实测。

## 1M、前缀缓存与工具调用

- 固定生成输入 1,035,396 tokens：冷输入首 token 235.568 秒、总计 236.768 秒、解码 105.798 token/s。
- 立即重复：缓存命中 1,035,232 tokens，首 token 4.044 秒，总计 5.262 秒，解码 104.318 token/s。
- 复测的 1M 解码为 104.798 / 104.321 token/s，首 token 2.954 / 3.201 秒。
- 首、中、尾三个标记检索及续聊正确；相同长前缀下的 ALPHA/BETA/GAMMA 三次 lookup 参数、工具结束原因和结果读取均正确。将最后结果改为 777 后正确使用新值。
- CIS 公共 1M 流式请求通过：输入 1,035,393，缓存命中 1,035,232，4.96 秒完成，正常 stop / [DONE]。更新后的 JAR 在原 eager 配置下也通过了 241.97 秒的冷输入请求。两次缓存状态不同，速度对照采用上面的原生固定生成测试。

## Keeper 与显存

- 两次隔离工具失败恢复任务严格通过，耗时 27.63 / 26.00 秒，各 10 轮、9 次工具调用。每次均实际触发一次预设读取失败，随后修改代码、运行测试并通过独立验收，输入测试文件保留。
- Keeper 预算：1M / 128 轮 / 128 次工具 / 1800 秒，每请求输出上限 16,384。两次均未触发上下文压缩或 no-progress 停止，本轮未强制测试这两条路径。
- 每 2 秒采样，eager 每卡 127 个样本，候选就绪后每卡 234 个样本。四卡采样值一致：eager 峰值 31,322 MiB、最低剩余 788 MiB；图开启后峰值 30,888 MiB（30.16 GiB）、最低剩余 1,222 MiB。
- 推理测试全部通过，最终 Pod `qwen-coder-next-646947c49b-gbp7h` ready，重启数 0。测试范围为单并发。
- 日志复核补记：启动阶段有 2,340 条 `memory allocation failed with OOM` 分配重试警告，均在 ready 前，服务随后成功启动；推理阶段此类警告及 OOM 异常行均为 0。原报告只匹配异常字符串而漏计启动警告，已修正，详情见 JSON 的 `startupLogAuditCorrection`。

## 持久化与回滚

已将候选保存到 `/opt/cl/share/cangling/llm-serving/deploy/models.json` 的 Qwen Deployment 项。原始清单、已验证清单、运行日志、CSV 和结果位于：

`/opt/cl/share/cangling/llm-serving/deploy/qwen-cuda-graph-resume-20261130/`

`ALL_PASSED`、`PERSISTED` 已写入。临时回滚计时器和显存采样已停止，隔离 Keeper 登录令牌已清除。人工回滚命令（在 master 执行）：

```bash
python3 /opt/cl/share/cangling/llm-serving/deploy/qwen-cuda-graph-resume-20261130/run.py restore
```

回滚恢复测试前的四卡 1M、前缀缓存、eager 配置及对应 Qwen 清单项。此次更新模型部署，未修改或发布 CIS/Keeper 程序。
