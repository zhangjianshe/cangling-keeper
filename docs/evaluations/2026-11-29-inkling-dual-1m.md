# Inkling-2-Mini 双卡 1M 部署

日期：2026-11-29（北京时间）。

## 生效配置

- k3s-w2：2 × RTX 5090 32GB，SGLang Inkling 专用镜像。
- TP=2、EP=2；窗口和 KV 池均为 1,048,576 token；最大同时运行请求数为 1。
- BF16 KV、FA4、page size 128、预填充分块 1024；关闭预填充/解码 CUDA Graph。
- Mamba 状态缓存上限 32，关闭前缀复用，滑动窗口比例 0.01。
- 保留多模态能力、Inkling reasoning parser 和 inkling2 tool parser。
- 模型目录 ID 沿用原记录，Keeper/CIS 上限为 1,048,576，输出预算保留 16,384。未修改 Qwen 默认模型及服务参数。

## 实测

- 文本乘法、工具调用与结果回传、64×64 图片识别、流式回复、鉴权检查均通过。
- 当前生产配置的首中尾检索：实际输入 1,039,966 token，生成 105 token，耗时 401.82 秒；三个标记全部正确，正常 stop 结束。
- 1M 含图片能力配置运行时每卡显存约 31,690 MiB，空闲约 420 MiB。单并发属于本次验证范围，显存余量较小。
- Keeper 真实工具任务严格通过：8 轮、7 次工具调用，预期缺失文件错误恢复，文件修改、两次测试及独立检查均通过；预算 1M / 128 轮 / 128 次工具 / 1800 秒。公网 CIS 1M 流式链路通过：输入 1,039,966 token，生成 105 token，三个标记均正确，正常 stop / [DONE]；耗时 507.96 秒（含排队），首个模型事件 496.57 秒，收到 1 条 CIS 心跳。

## 修复和验证

- Keeper/CIS 模型上限校验从 128K 放宽至 1M。
- 修复 CIS 图片/消息校验器残留的 1M 字符上限：按窗口大小放宽，1M token 模型允许最多 8M 字符；小窗口保留原限制，图片数量/字节/像素限制不变。
- Keeper 会话默认使用服务上限，显式设置的较低预算保留；会话选项增加 256K、512K、1M。
- 修复 generation_budget 和 context_policy 的 128K 静默截断。
- CIS 上游和 Keeper 流式空闲读取超时改为 1800 秒；网关由 600 秒改为 1800 秒；CIS Nginx 模型路由读写超时由 300 秒改为 1800 秒。任务总时限继续生效。CIS 保留 15 秒 SSE 心跳，但心跳在上游响应头返回后才开始，等待响应头的阶段依靠上述超时配置。
- 实测发现 CIS 会移除 openai-compatible 的 thinking，且原白名单不转发 reasoning_effort。新增有界字符串校验和转发，Keeper 为 Inkling 使用 reasoning_effort=none，覆盖任务范围判断、常规生成及摘要请求。
- Keeper 314 项单元测试通过，1 项忽略；CIS 20 项模型/图片/心跳/诊断测试通过。
- 额外 1M HTTP 检查覆盖模型保存、会话默认预算、生成、显式降低预算及超限拒绝。

## 部署与回退

- Inkling 原配置及新配置位于 `/opt/cl/share/cangling/llm-serving/deploy/inkling-2-mini/dual-1m-20261129/`；主 deployment.json 已更新，网关持久化清单同步。
- 本地 Keeper 经原有免密码更新流程安装并由 systemd 重启，80/443 仍由 systemd socket 管理。
- CIS 在 10.0.0.150 的 cangling/cis-server 部署，原 JAR 保留。新 JAR 基于原在线 JAR，仅替换经测试的 KeeperModelService.class 和 KeeperModelImages.class；其他条目 CRC 一致。
- 已确认所有相关 Deployment 就绪、Keeper 服务和 80/443 socket 活跃；Qwen Pod 与测试前相同且重启次数为 0。
- CIS 当前 JAR：`/opt/cangling/jars/releases/20261129-inkling-1m/cis-server-1.0.0-text-limit.jar`。
- CIS 原 JAR：`/opt/cangling/jars/cis-server-1.0.0.jar`；Deployment 快照在同一 releases 目录，权限 0600。
- CIS 管理页校验源码同步到 1M；本次未重编译或发布整套 CIS GWT 静态前端。Keeper 在线模型配置界面已更新。
- 修复前两次工具探针主动取消；一次修复后的探针完成修改/独立测试但最终流超时，未计为通过；原始记录保留。最终新探针完整通过，临时登录令牌已清除。

## Qwen Coder Next 的 1M 可行性

官方原生窗口 262,144；当前部署窗口 131,072。现有 vLLM 运行指标显示 KV 池约 602,179 token，不能直接容纳一个完整 1M 请求。官方 GGUF 指南提供约 1M 的 YaRN factor=4 示例；当前 FP8 权重/vLLM 部署需要另行验证 YaRN、FP8 KV 及并发/显存配置，尚未进行 1M 实测。本次未调整 Qwen。

来源：[官方模型卡](https://huggingface.co/Qwen/Qwen3-Coder-Next)、[官方 GGUF 长文本示例](https://huggingface.co/Qwen/Qwen3-Coder-Next-GGUF)。

## 实测记录

汇总数据：[2026-11-29-inkling-dual-1m.json](2026-11-29-inkling-dual-1m.json)。最终 Keeper 探针目录 `/tmp/keeper-inkling-dual-1m-live-verified/`，最终公网长流日志 `/tmp/inkling-1m-cis-stream-nginx.log`。之前的字符上限拒绝和 Nginx 超时/错误页结果保留，未计为通过。

本次更新本机 Keeper 和在线 CIS/模型服务，未发布新的公共 Keeper release。其他旧 Keeper 客户端需升级对应代码以读取 1M 目录配置。

长预填充期间上游可能尚未发送响应头，CIS 此时还不能发出心跳或立即感知下游断开；测试中旧连接断开后曾继续预填充，导致后续请求排队。本次验证了超时覆盖和完整输出，不宣称取消可以立即回收 GPU。

## 后续：前缀缓存已开启

本文保留首次 1M 上线时的基线配置。随后已开启前缀缓存并保留双卡 1M，详见 [前缀缓存验证](2026-11-29-inkling-prefix-cache.md)。
