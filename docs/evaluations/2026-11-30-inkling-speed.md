# Inkling 双卡 1M 速度优化（2026-11-30，北京时间）

原生 SGLang、CIS 公共流式接口和两次隔离 Keeper 实际任务均通过后，已保存最终部署。主要收益来自解码 CUDA Graph。数据明细见同名 JSON。

## 最终配置

- k3s-w2：两张 RTX 5090，TP=2、EP=2，最大同时运行请求数 1。
- 上下文及完整 KV 池均为 1,048,576 token，前缀缓存开启。KV 仍为 BF16，FA4，page size=128，chunked prefill=1024，SWA/full 比例 0.005，Mamba cache=32。
- 移除 `--disable-decode-cuda-graph`，添加 `--cuda-graph-max-bs-decode 1`。运行时确认 decode.backend=full、bs=[1]。
- 保留 `--disable-prefill-cuda-graph`；本轮没有测试开启预填充图。完整 1M 冷输入仍有较长的计算时间。
- 保留 `--disable-custom-all-reduce`，使用 NCCL。保留多模态、Inkling reasoning parser 和 inkling2 tool parser。
- 将节点 `/var/cache/inkling-2-mini/runtime-cache` 挂载到容器 `/root/.cache`，复用编译产物。模型前缀 KV 不会因此跨 Pod 持久保存。

## 生成速度对照

每配置、每长度测试两次，温度 0、固定生成 128 token。速度按 `(completion_tokens−1)/(最后事件时间−首次非空生成事件时间)` 计算，是近似的 SSE 解码速度；包括推理 token，不等同于用户可见文字速度。语义和工具正确性另行验证。初次基线脚本错误要求截断的推理响应必须含可见文本，修正后完整重跑；该失败不计入模型稳定性失败。

| 配置 | 短输入 | 约 36,451 输入 token | 约 145,651 输入 token |
| --- | ---: | ---: | ---: |
| 原配置：图关闭、显式 NCCL、EP=2 | 9.41 | 8.96 | 9.25 |
| 解码图开启、显式 NCCL、EP=2（初测） | 195.26 | 179.07 | 150.22 |
| 图关闭、自定义通信自动检测、EP=2 | 9.13 | 9.14 | 8.99 |
| 解码图开启、通信自动检测、EP=2 | 191.32 | 171.79 | 144.80 |
| 解码图开启、显式 NCCL、EP=1 | 190.79 | 170.94 | 144.39 |
| 最终候选重新部署后复测、EP=2 | 190.20 | 170.61 | 144.24 |

单位：token/秒，每组两次的中位数。内部用例名为 32k/128k，实际输入长度以上表为准；配置标记差异最多造成 2 token 的差别。最终复测相对原配置约提升 20.2、19.1、15.6 倍。这是固定负载的生成速度比较，不能直接解释为全部任务耗时等比例缩短。

GPU 拓扑显示 PHB、没有 NVLink，P2P 矩阵均为 NS。允许自定义通信后，运行日志明确显示 CustomAllReduceV2/CustomAllreduce 因 P2P 不可用而禁用，回退到 NCCL。EP=1 未显示稳定收益，因此保留原 EP=2。

## 实际 1M 与缓存

- 首中尾检索实际输入 1,039,966 token，冷请求 352.104 秒，三个标记全部正确，正常 stop。
- 同输入重复：2.922 秒，缓存 1,039,872 token，约 99.991%。
- 续聊：输入 1,040,006 token，2.928 秒，缓存 1,039,872 token，三个标记仍正确。
- 接近 1M 的流式固定生成测试：输入 1,040,013 token，解码分别 64.185 / 64.197 token/秒。首请求缓存未命中，首 token 349.968 秒，总计 351.947 秒；立即重复命中 1,039,872 token，首 token 0.492 秒，总计 2.470 秒。不推断这次跨任务缓存未命中的具体原因；后续重复和公共 CIS 请求均命中。
- CIS 公共 1M 流式请求：2.80 秒，首数据 1.25 秒，正常 stop/[DONE]，缓存 1,039,872，三个标记正确。

生成速度从短上下文约 190 降到接近 1M 时约 64 token/秒，表明解码调度开销减少后，长上下文自身的注意力/KV 访问成本变得明显。未测关闭图的 1M 流式解码基线，不计算该长度的提速倍率。

## 正确性与稳定性

- 两组原生多轮工具测试，各 7 个请求、3 次 lookup 调用及结果读取；输入约 145,758 token。两组分别 25.957 / 25.356 秒，修改最后工具结果为 777 后均正确读取新值，未复用旧答案。
- 64×64 图片识别：正确回答 Red，0.596 秒。
- 两次隔离 Keeper 工具失败恢复任务严格通过：46.93 秒（10 轮、9 次工具调用）与 16.72 秒（6 轮、6 次工具调用）。每次有一项预设读取失败；随后实际修改代码、运行测试、独立验收并保留输入测试文件。
- Keeper 预算为 1M / 128 轮 / 128 次工具 / 1800 秒。两次任务均未达到压缩阈值，也未触发循环停止，不将其计作压缩或强制循环恢复路径的验证。
- 最终候选每 2 秒采样，503 个样本/卡：使用中的 GPU 1、2 均峰值 31,786 MiB，最低剩余 324 MiB。两张卡均无 OOM，最终 Pod 重启数 0；这是单并发测试范围。
- Qwen Pod 保持同一实例且重启数 0，网关确认两个模型均 ready；Keeper 目录的两个模型上限仍均为 1,048,576。

## 启动缓存与持久化

首次图候选 rollout 395.350 秒；持久缓存生效后的最终候选 rollout 68.173 秒。解码图捕获从初次 87.75 秒降至最终 8.91 秒。中间 graph-custom 另有一次缓存挂载变更，其 168.722 秒包含被替换 Pod 的时间，不作为纯启动配对数据。编译缓存位于节点磁盘，后续同镜像/ABI 的启动可复用；CUDA Graph 仍在进程内重新捕获。

远端目录 `/opt/cl/share/cangling/llm-serving/deploy/inkling-speed-20261130/` 包含测量脚本、分组结果、已脱敏日志和回滚资料。

- `before.json`：原 live Deployment。
- `manifest-before.json` / `status-before.json`：更新前持久部署清单和状态。
- `validated-deployment.json`：最终部署；`ALL_PASSED`：全部验收完成。
- 主清单 `/opt/cl/share/cangling/llm-serving/deploy/inkling-2-mini/deployment.json` 与 status.json 已同步。
- 如需回滚，在 master 执行 `python3 /opt/cl/share/cangling/llm-serving/deploy/inkling-speed-20261130/manage.py restore`，会恢复原清单、状态和 live Deployment。原配置本身仍为双卡 1M、前缀缓存开启。

测试监控和回滚定时器已停止；隔离评估数据库的临时登录令牌已清除。本轮更新模型部署，未发布 Keeper release。单卡运行未测试，因此不推断单卡能否在保留完整 1M 缓存的同时更快。

参考：[SGLang 服务参数](https://docs.sglang.io/docs/advanced_features/server_arguments)、[Inkling 官方模型说明](https://huggingface.co/thinkingmachines/Inkling-2-Mini)。
