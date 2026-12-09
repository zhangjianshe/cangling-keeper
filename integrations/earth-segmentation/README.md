# Keeper 地球截图分割

已在 10.0.0.140 管理的 k3s 集群部署，工作负载为 `keeper-vision/earth-segmentation`，固定使用 k3s-w2 的一张 GPU。文字由 Grounding DINO Tiny 定位，再交给 SAM 2.1 Small；点与框直接提示 SAM。不是聊天模型，也不通过 OpenAI Chat 接口推理。

## 当前交付

Keeper 的地球工具栏点击 **影像分割**，冻结当前 GPU 画布及相机状态。三种模式：

- 文字：支持英文描述，以及建筑物、水体、道路、植被、车辆、农田等常见中文类别映射。复杂中文描述目前需改为英文，未自动调用聊天模型翻译。
- 点选：点击添加正向点，Shift+点击添加排除点，最多32点。
- 框选：在冻结截图拖拽矩形。可清除选择重新推理。

结果透明叠加在冻结截图上，不伪装成随地球移动的地理图层。PNG掩膜、透明预览、源截图和JSON元数据保存在当前项目 `tmp/keeper-segmentation/<UUID>/`；界面可下载掩膜和JSON。结果为图片像素坐标，没有地理参考，`areaPixels` 不能解释成平方米。相机及捕获时刻只用于追溯，未实现像素射线/地形的地理配准。

## 服务与配置

- 基础镜像复用节点已验证支持 RTX 5090 的 `docker.io/lmsysorg/sglang:inkling-2-mini`，使用其中PyTorch/Transformers运行视觉模型，**不会在此Pod加载Inkling权重**。应保存实际imageID，不依赖该可变tag在未来保持相同。
- SAM2源码固定 `2b90b9f5ceec907a1c18123530e92e794ad901a4`；Grounding DINO权重固定HF revision `a2bb814dd30d776dcf7e30523b00659f4f141c71`。
- `/service` 对应节点 `/opt/cl/share/cangling/vision-segmentation`，只读挂载。准备 `server.py`、`start.sh`、SAM2源码tar、离线wheels、`models/sam2.1_hiera_small.pt` 和完整HF模型目录 `models/grounding-dino-tiny/`。
- 启动在可写emptyDir `/runtime` 离线安装 SAM2（关闭可选CUDA扩展）、Hydra、OmegaConf、iopath等；不会在线更新Torch/Transformers或拉取模型。
- GPU请求/上限1；CPU请求2/上限6；内存请求6Gi/上限16Gi；单进程串行推理，忙时429，不自动重放。Pod以UID1000、只读根文件系统运行，使用NVIDIA runtime。
- `deployment.yaml` 使用NodePort30084，没有创建公网Ingress；`segmentation-auth` Secret的token用于Bearer鉴权，须单独生成，禁止提交到Git。
- 本机 `keeper-segmentation-tunnel.service` 通过既有SSH主机 `4np` 将127.0.0.1:19084转发到10.0.0.140:30084；单位文件安装在当前用户systemd目录并设置自动重连。
- Keeper服务的数据目录放置私有 `segmentation.json`：`{"url":"http://127.0.0.1:19084","token":"与Secret一致的值"}`，文件权限0600。请求不接受浏览器传入的任意模型服务URL或凭证。

接口：`POST /api/earth/segment`，字段 `projectId/accountKey/image/mode/text/points/box/viewSnapshot`。图片为PNG data URL或base64；points为源图片像素 `[x,y,1或0]`，box为 `[x1,y1,x2,y2]`。模式分别为text、point、box。必须从Keeper本机同源请求。原始服务 `/segment` 用Bearer鉴权。

## 质量与边界

Grounding DINO未对本项目遥感影像微调，俯视画面上泛类词可能漏检或误检。默认检测阈值0.35；文字模式排除面积超过画面90%的检测框/单体掩膜，返回排除原因而非当成可靠定位。此保守门槛也可能排除真实覆盖全画面的目标，此时请明确点选/框选。`white oval building` 比 `building` 更能约束本次体育场画面。没有目标时不声称屏幕没有该类地物。

`samPredictedIoU` 是模型自身估计，不是人工标注测得的IoU，也不是概率保证。截图含渲染器水印和HUD；未做语义擦除。小目标、阴影、屋顶孔洞和相邻物体边界仍需人工核对。

输入限单边4096、600万像素、6MB PNG；请求9MB、响应18MB；文字最多200字符，每次最多24个掩膜，超限明确标记。账户结果登记容量256MiB，不自动删除证据；达到上限需管理员清理登记记录。项目tmp可由普通项目文件工具访问，不是独立账户文件沙箱；HTTP下载按当前账户和活动项目隔离。手动修改/删除项目tmp会影响结果文件。

关闭窗口、切换项目/账户后不把旧响应应用到新画面；关闭显示不保证服务端GPU工作立即取消。模型服务部署为单副本、节点本地模型目录，当前不提供跨节点高可用。

## 验证

`python3 scripts/test-earth-segmentation-http.py`：独立Keeper及模拟推理服务，验证同源/账户、推理期间身份变化、PNG边界、文件保存、下载与符号链接限制；不将模拟结果当模型效果。真实GPU和浏览器截图效果见 `docs/evaluations/2026-12-08-earth-segmentation.md`。
