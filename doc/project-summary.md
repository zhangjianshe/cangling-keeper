# Cangling Keeper 项目总结

> 统计基准：版本 `v0.0.157`（2026-12-10）

## 1. 项目定位

**`cangling-keeper`** 是一个基于 **Rust + Axum** 构建的跨平台（Linux / Windows）本机浏览器服务。项目最初定位于苍灵（Cangling）体系的远程主机、SSH 隧道与软件仓库运维工具，现已演进为**集本地 AI 智能体工作台、三维地球空间交互与远程主机运维于一体的单二进制本地管理平台**。

---

## 2. 技术架构与工程形态

| 层次 | 技术栈与说明 |
| --- | --- |
| 后端服务 | Rust（Edition 2024），`src/` 共 81 个源文件（约 3.56 万行） |
| HTTP / WebSocket | `axum`（0.8）、`tokio`、`tokio-rustls`、`reqwest`、`tokio-tungstenite` |
| SSH / 隧道 | 纯 Rust 异步 SSH `russh` + `russh-sftp`（`ring` 加密后端，无 OpenSSL/libssh2 依赖）、`tun` |
| 本地存储 | SQLite（`rusqlite` bundled），默认存于平台用户数据目录 `data.sql` |
| 文件边界与 Diff | `cap-std`（项目目录能力句柄）、`similar`（统一文本差异） |
| 前端界面 | 原生 HTML / CSS / JS（无构建工具链），通过 `rust-embed` 打包进单二进制 |
| 内置离线库 | Marked、DOMPurify、Highlight.js、KaTeX、ACE 编辑器（1.5.0） |
| 三维地球 | 内嵌来自 `cangling-desktop` 编译的 Web/WASM 产物（`ui/earth/`，默认 WebGL2 兼容后端） |

- **运行方式**：默认监听本机回环地址 `127.0.0.1:7801`（可选本机 HTTPS），启动后自动打开系统浏览器，Windows 无需 WebView2，不依赖外部运行时。
- **核心入口**：`src/main.rs`、`src/lib.rs`、`src/web.rs`，前后端通过 JSON API 与 WebSocket 通信。

---

## 3. 核心功能模块

### 3.1 本地 AI 智能体工作台

#### 多项目与多工作目录管理
- 会话按项目组织，每个项目拥有独立主目录（默认 `~/cangling/projects/<项目名>`，首次启动自动创建“通用项目” `general`）。
- 支持每个项目关联最多 **16 个附加本机工作目录**（`src/agent_project_roots.rs`），Agent 可通过 `rootId` 在各目录间隔离操作，删除项目仅将主目录移入项目回收站，保留外部附加目录文件。
- 内置项目文件浏览器（`ui/project-browser.js`）：支持目录树浏览、新建文件/目录、ACE 在线编辑（带 SHA-256 并发冲突校验）、多文件拖拽上传与进度展示、文件回收站及项目回收站恢复/彻底删除。

#### 多模型服务与会话体验
- 支持配置多个本地 LLM Server（DeepSeek 与 OpenAI 兼容 Chat Completions）及登录后的 **CIS 集中代理模型**（`src/model.rs`、`src/cis_models.rs`）。
- 支持 SSE 流式输出、断线/刷新状态恢复、精确停止生成、用户消息原位编辑与多版本回复重新生成（保留完整版本树与原始上下文快照）。
- 支持图片（PNG/JPEG/WebP）与 UTF-8 文本附件、Markdown + 代码高亮 + KaTeX 公式安全渲染、会话目录与桌面右侧时间轴导航、全文搜索/归档/回收站、Markdown 导出，以及带 SHA-256 校验的当前账户对话 JSON 备份与恢复。

#### ReAct Agent 循环与长任务治理
- 基于原生 `tool_calls` 执行多轮任务循环，可按会话配置阶段预算（默认 128 轮 / 128 次工具 / 1800 秒，工作上下文 16K–1M Token）。
- 自动上下文压缩与 Token 用量累计（`src/model_context.rs`），按精确前缀 SHA-256 复用历史摘要；预算到达时进入“阶段暂停”并支持一键生成“继续任务”草稿。
- 内置任务计划与验收清单工具 `update_plan`（`src/agent_plan.rs`）、超过 8 KiB 的大工具结果自动落盘与按关键词检索（`src/agent_tool_result.rs`）。
- 内置统一测试工具 `run_tests`（Python `unittest` 异常归并诊断与 5 分钟内同指纹通过结果复用，`src/agent_test_reuse.rs`、`src/agent_test_summary.rs`）。
- 多重防空转保护（`src/model_loop_guard.rs`）：连续相同工具调用、双步骤 A/B 循环、流式长段重复解释及无进展重复读取检测。

#### 工具体系与安全审批
- 文件读取、锚点/分页续读、批量读取、字面搜索、写入与多组补丁受 `cap-std` 项目目录边界约束，过滤符号链接与常见密钥/缓存路径；写入与补丁强制检查 `expectedSha256` 并采用原子替换（`src/agent_files.rs`）。
- 提供三档会话安全模式（`src/agent_security.rs`）：
  - **请求批准（默认）**：项目内只读直接执行，写入/补丁/命令/MCP 逐次审阅确认；
  - **自动审批**：项目路径与敏感文件检查通过的文件修改自动批准，Shell 命令与 MCP 仍逐次确认；
  - **完全访问**：显式确认后跳过本机会话工具逐次审批（仍保留路径边界与并发保护，不宣称 OS 沙箱）。
- 审批预览与数据库 `run_id` 不可变绑定、防重放；本机命令子进程按 Unix 进程组 / Windows Job Object 托管清理。

#### 扩展生态：智能体配置、Skills、MCP 与语音
- **智能体配置（Agent Profiles）**：可自定义名称、128×128 图标、系统提示词、绑定模型、关联 Skills 和 MCP 工具白名单，每次生成冻结配置快照（`src/agent_profiles.rs`）；同时支持只读镜像同步 CIS 下发的智能体目录（`src/cis_agents.rs`）。
- **三类 Skills 与项目规则**：每轮自动加载项目根 `AGENTS.md`，并按需通过 `load_skill` / `read_skill_file` 读取**账户共享技能**、**智能体专属技能**与**项目技能（`.agents/skills/`）**；仓库内置 `coding-workflow`、`earth-workbench`、`ppt-workbench`、`sentinel-imagery` 等系统技能（`skills/`）。
- **MCP 完整支持**：支持 stdio、Streamable HTTP 与旧版 HTTP + SSE，覆盖 `tools`、`resources`、`prompts` 与 PNG/JPEG 图片结果；具备会话级连接池复用、项目作用域限制、stdio 环境变量隔离及 JSON 配置插件清单导入（`src/agent_mcp.rs`、`src/agent_plugins.rs`）。默认按账户自动注册 **Exa 联网搜索 MCP**（`src/agent_search_mcp.rs`）和 **GeoServer 地图 MCP**（`src/agent_map_mcp.rs`），并支持同步 CIS 公共 MCP（`src/cis_mcps.rs`）。
- **自建语音输入**：输入框支持麦克风录音，对接自建 GPU Whisper ASR 服务转写填入草稿（`src/agent_speech.rs`、`integrations/speech/`）。

---

### 3.2 三维地球与行业集成

- **项目三维地球工作台**（`docs/earth-integration.md`、`src/agent_earth.rs`、`ui/earth-panel.js`）：
  - 支持对话分屏、全屏地球工作台及双屏独立标签页（`earth-window.html`），相机视角、图层与选择按账户和项目持久化。
  - 提供 `earth_get_view`、`earth_fly_to`、`earth_set_layer_visibility`、`earth_get_selection`、`earth_add_geojson_layer` 等 Agent 联动工具，支持 WGS84 GeoJSON 叠加、点选拾取与截图。
- **地球屏幕影像分割**（`src/agent_segmentation.rs`、`integrations/earth-segmentation/`）：基于 Grounding DINO + SAM2.1，支持文字、点选（含 Shift 排除点）与框选分割并导出 PNG/JSON 掩膜。
- **GeoNeMo Sentinel-2 遥感桥接**（`integrations/geonemo/`）：项目级本地 MCP，支持 Sentinel-2 L2A 影像检索、带哈希校验下载及 GeoNeMo 目录入库发布。
- **PPT 文件插件**（`integrations/ppt/`、`plugins/`）：项目级 MCP + Skill，支持 PPTX 读取、文本/图片替换、模板填充、逐页 PNG 预览与 PPTX/PDF 导出。
- **自托管模型部署脚本**（`integrations/qwen-fp4/`、`integrations/devstral-small-2/`）：提供量化转换、Tokenizer 校验及 K8s 部署配置。

---

### 3.3 基础设施与远程运维

原有维护中心功能统一收归“账号 → 安全 / 工具”入口，持续维护：

- **SSH 主机与交互终端**（`src/host.rs`、`src/ssh.rs`、`src/host_actions.rs`）：主机增删改查、远程命令执行与 WebSocket 交互终端、SSH 环境检查。
- **SSH / WSS 隧道与代理注入**（`src/tunnel.rs`、`src/websocket_tunnel.rs`、`src/proxy.rs`）：支持粘贴 `ssh -N -L` 自动解析、Ed25519/密码认证、WSS 隧道诊断与日志轮转、本地代理探测及向远程主机反向注入代理端口。
- **证书与系统根信任**（`src/certificate.rs`、`src/certificate_sync.rs`、`src/root_certificate.rs`）：Ed25519 密钥生成与按公钥指纹跨账号同步；支持在 Windows / Ubuntu / 麒麟一键安装 `Cangling Root CA` 至系统信任库。
- **软件仓库与集群管理**（`src/repo.rs`、`src/drive_sync.rs`）：默认从 HTTP 网盘目录递归同步 `cangling-repo`（Range 断点续传、SHA-256 校验、完整验证后原子切换快照，同时兼容 Git/LFS）；支持将本地软件包增量同步到 Master 主机 `cangling-update` 的 `repo/<软件集>/` 目录，并自动探测端口打开集群 `/console`。
- **安装与在线自更新**（`src/install_service.rs`、`src/app_update.rs`）：提供用户级 `install-service` 快捷方式安装（兼容旧 systemd 卸载迁移）、单实例保护、下载校验 + 辅助进程原子替换 + 健康检查失败自动回滚的在线自更新，以及 Windows 代码签名发布流（`docs/windows-signing.md`）。

---

## 4. CIS 平台对接与账号隔离

- 账号体系默认对接现场 CIS Server（`https://train.cangling.cn/ib/`，登录框带图形验证码），支持同步主机、隧道、证书以及集中下发的 CIS 模型、智能体和公共 MCP。
- 所有会话、草稿、附件、模型选择、安全模式与三维地球场景均按“规范化服务器地址 + 用户标识”在本机 SQLite 中严格隔离；未登录时使用独立的本机访客空间。
- 模型密钥、MCP 凭证与会话数据仅保存在本机 SQLite（Unix 权限 `0600`），不上传至 CIS。

---

## 5. 测试验证与工程规范

- **自动化验证体系**（`scripts/`）：
  - Rust 单元测试：`cargo test --locked --lib -- --test-threads=1`
  - 隔离 HTTP / 端到端测试：覆盖 ReAct 循环、审批防重放、附件、备份恢复、MCP（stdio/HTTP/SSE/内容/图片）、Skills、三维地球、账号隔离等（使用临时库与本机 Mock 模型，无外部调用费用）
  - 前端回归测试：基于 `jsdom` 的 `.cjs` UI 行为与安全渲染测试
- **真实模型评测沉淀**（`docs/evaluations/`）：系统记录了 Qwen、Inkling、Devstral 等模型在长任务编程、上下文精简、视觉识别、影像分割与公共 MCP 场景下的定量评测报告与对照数据。
- **目录结构参考**：
  - `src/`：Rust 后端业务与内置运维脚本（`src/scripts/`）
  - `ui/`：前端页面、样式、交互模块与内嵌三维地球（`ui/earth/`）
  - `prompts/`：编译嵌入的智能体基础系统提示词（`prompts/agent-system.md`）
  - `skills/`：系统内置技能定义
  - `integrations/`：PPT、语音、遥感、影像分割、联网搜索及推理部署集成
  - `docs/` & `doc/`：设计文档、接入说明、发布回归清单与模型评测报告
