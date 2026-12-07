# Keeper 自建语音输入

输入框附件按钮旁的麦克风：点击开始，点击停止后转写；识别结果插入当前草稿光标后，
不覆盖现有文字、不自动发送。Esc取消，最长90秒/1MiB。
HTTPS或localhost访问才能录音；首次使用由浏览器请求麦克风权限。
切换会话/账号会停止录音、释放麦克风并丢弃迟到结果。

浏览器录音 -> Keeper同源 `agent_transcribe_audio` -> 自建ASR HTTP(S)服务 -> 文字回填。
默认服务为 `https://voice.cangling.cn:22002`，由 Traefik 转发到 GPU Whisper 服务，
无需额外配置。可通过 Keeper 服务的 `KEEPER_ASR_URL` 环境变量覆盖该地址。
音频会传送到配置的识别服务，不存入Keeper会话或附件库；ASR临时文件识别后删除。
以下为可选的本地部署方式，服务默认只监听127.0.0.1:8179。
首次下载模型需要访问Hugging Face；下载完成后服务使用离线模式。

## Linux CPU 部署

```sh
python3 -m venv ~/.local/share/cn.cangling.keeper/integrations/speech/.venv
~/.local/share/cn.cangling.keeper/integrations/speech/.venv/bin/pip install -r integrations/speech/requirements.txt
HF_HUB_DISABLE_XET=1 ~/.local/share/cn.cangling.keeper/integrations/speech/.venv/bin/python -c \
 'from huggingface_hub import snapshot_download; print(snapshot_download("Systran/faster-whisper-small",allow_patterns=["config.json","model.bin","tokenizer.json","vocabulary.*"]))'
python3 scripts/install-speech-service.py --model '/上一步下载的模型目录'
```

安装器创建用户systemd服务并启用登录后启动，无需root。下载模型和Python依赖不在安装器内隐式执行。
默认CPU/int8、4线程、自动检测语言，适合中文/英文；准确率取决于口音、噪声和模型。
宿主机已安装的PyAV用于解码浏览器WebM/Ogg/MP4；不要求浏览器提供WAV。

```sh
systemctl --user status keeper-speech.service
journalctl --user -u keeper-speech.service -n 50
curl http://127.0.0.1:8179/health
```

可在该用户服务的Environment中配置 `KEEPER_ASR_THREADS`、`KEEPER_ASR_LANGUAGE=zh`、
`KEEPER_ASR_DEVICE=cuda` 和兼容的 `KEEPER_ASR_COMPUTE`。GPU模式需自行准备CUDA依赖。
更大的模型通常更准确但更慢。端口冲突可修改 `KEEPER_ASR_PORT`，并给Keeper服务设置
`KEEPER_ASR_URL=http://127.0.0.1:新端口` 后重启。使用上述本地服务时设置
`KEEPER_ASR_URL=http://127.0.0.1:8179`；未设置时使用默认的远程 HTTPS 服务。
若改为其他主机地址，音频会传送到该管理员配置的服务；当前服务自身没有公网认证机制，
不要直接对公网开放。Keeper转发忽略系统HTTP代理，禁止重定向，录音数据及上游详细错误不写入日志。

## 验证

- `cargo test agent_speech`：录音大小、MIME和编码校验。
- `python3 scripts/test-speech-http.py`：临时Keeper和本地ASR夹具，验证真实HTTP转发与错误处理；不使用真实麦克风。
- `NODE_PATH=<jsdom目录> node scripts/test-speech-input-ui.cjs`：浏览器状态机、文字保留、取消、权限拒绝和会话隔离。
- 部署验收应额外用真实模型转写已知音频，并在浏览器允许麦克风后实际口述测试。

## 本机验收（2026-12-07）

Whisper small CPU/int8已部署，模型SHA256校验通过，用户服务keeper-speech运行且健康检查正常。Keeper本地服务更新前确认无模型任务，二进制已备份。Rust352项通过、1项忽略；HTTP代理与浏览器状态测试通过。真实英文公开音频经Keeper接口转写耗时2.24秒，返回JFK的ask not原句；中文公开测试音频耗时1.66秒，返回“每一天都要快乐哦”，该样本无独立参考转录，不宣称测得准确率。初始中文测试错误假设样本内容包含“欢迎/语音”，断言失败后保留了原始结果，未将其当作识别服务失败。

Chrome页面已显示麦克风入口；真实用户麦克风的授权、硬件和口述仍需用户第一次使用时验收。截图 `/tmp/keeper-speech-input.jpg`；音频链路证据 `/tmp/keeper-speech-real-evidence.json`、`/tmp/keeper-speech-chinese-evidence.json`。

## 局域网 HTTP 服务

服务默认仅监听回环地址。部署到局域网时，在服务的 systemd Environment 中设置
`KEEPER_ASR_HOST=192.168.3.215`、`KEEPER_ASR_PORT=8179`，并将下载好的
Whisper 模型目录配置为 `KEEPER_ASR_MODEL`。不需要 GPU；默认 CPU/int8。

接口：
- `GET /health` → `{"ready":true}`。
- `POST /transcribe`：请求体为音频二进制，Content-Type 为 `audio/webm`、
  `audio/ogg`、`audio/mp4` 或 `audio/wav`，返回 `{"text":"识别的文字"}`。
- 单次上限 1 MiB、约 90 秒；并发忙碌返回 429；空音频 400、格式不支持 415、
  无法解码 422、体积超限 413。

```sh
curl --noproxy '*' http://192.168.3.215:8179/health
curl --noproxy '*' -H 'Content-Type: audio/webm' --data-binary @recording.webm \
  http://192.168.3.215:8179/transcribe
```

Keeper 服务通过环境变量 `KEEPER_ASR_URL=http://192.168.3.215:8179` 指定服务。
浏览器仍访问 Keeper 自身，不直接连接 ASR，所以不需要配置 ASR 的浏览器 CORS。
当前为内部 HTTP 接口，没有 API Key 验证；如跨公网使用，需要额外的 HTTPS 和认证代理。
