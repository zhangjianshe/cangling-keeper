# Grounding DINO + SAM 2.1 部署及真实地球截图验收

已在10.0.0.140管理的k3s集群部署 `keeper-vision/earth-segmentation`，固定k3s-w2的一张RTX 5090，并接入实际运行的Keeper v0.0.150。地球工具栏新增“影像分割”，提供文字、点选、框选及PNG/JSON下载。文字指分割面板中的文字提示，本阶段没有新增可由聊天模型直接发起浏览器截图的工具。

## GPU检查与部署

初始资源：k3s-w1共4张卡均由Qwen占用；k3s-w2共3张卡，Inkling占用GPU1、2，GPU0空闲约32,107MiB。新Pod申请1张独占GPU，使用剩余GPU0；未减少Qwen/Inkling副本或修改其显存配置。最终两个原模型Deployment均保持1/1就绪。

节点宿主机已加载驱动580.178.04，但NVML库被更新为580.196.07，原CDI还引用33个已不存在的版本化文件及失效persistenced socket。新GPU探针初次因这些挂载失败，未将其计作部署成功。从仍运行容器的既有只读挂载恢复缺失版本文件，备份CDI并移除不存在的可选socket挂载后，真实CUDA探针返回RTX5090、8元素求和=8。未重启节点、重载内核驱动或重启LLM Pod。

**维护项仍存在**：宿主机NVML/内核版本尚未统一，本次修复保证当前CDI容器可运行，不等于完成整个宿主机驱动升级。应在维护窗口统一版本；CDI备份保留于节点 `/opt/cl/share/cangling/vision-segmentation/driver-repair/`。

SAM2源码固定commit `2b90b9f5ceec907a1c18123530e92e794ad901a4`；Grounding DINO固定HF revision `a2bb814dd30d776dcf7e30523b00659f4f141c71`，均由公开来源下载，不使用SAM3受限仓库或HF登录token。权重和服务代码SHA、Pod镜像imageID见机器可读记录。

服务单副本、只读根文件系统、UID1000；GPU1张、CPU请求2/上限6、内存请求6Gi/上限16Gi。启动离线安装小型依赖，不升级基础镜像Torch/Transformers。Grounding DINO采用FP32，SAM采用BF16；不能把同时改变提示词/画面/阈值后的结果当成精度模式的严格A/B。

通过NodePort30084及Bearer认证提供服务；没有新增公网Ingress。Keeper侧经已有4np SSH入口转发至127.0.0.1:19084，user systemd自动重连；已为satway启用linger，退出交互登录后用户服务仍可运行。凭证仅保留在Kubernetes Secret和本机0600配置，不写入浏览器、提示词或仓库。

## Keeper接入与安全

`POST /api/earth/segment`校验本机同源、当前账户、活动项目，调用服务后再次核对身份/项目目录。结果PNG、源截图和JSON写入项目 `tmp/keeper-segmentation/<UUID>/`，HTTP下载按当前账户和活动项目隔离。普通项目文件工具仍可访问项目tmp，不是独立文件沙箱。

截取的是地球GPU画布，同一渲染帧记录相机/尺寸/时间；冻结后所有交互坐标转换为该截图的原始像素。切换项目/账户或关闭窗口后不把旧响应应用到新画面。没有把倾斜截图四角直接当作地理配准；返回 `georeferenced=false`，面积是像素数，不是平方米。

Keeper通过既有带备份/健康回滚的update流程更新；当前运行进程文件SHA与release一致。原程序备份在 `/opt/cangling-keeper/app/.keeper-update-330ee676-3d0e-4233-ad72-fab39bdad618/previous`，部署前SQLite一致性备份保留在本机忽略的构建目录。未覆盖已有项目文件；实际验收使用新项目“地球分割验收 20261208”。

## 真实截图与效果

使用Chrome真实WebGL2地球，位于界面相机经116.3906、纬39.9915、高1700米的体育场场景。瓦片来源为地球正常加载的影像，不是合成测试图。正式三模式复用同一张1874×912冻结截图，源PNG SHA一致；掩膜同尺寸且仅含0/255。源图保留渲染器水印/HUD。

| 模式/提示 | 返回掩膜 | 服务耗时ms | 前景像素 |
|---|---:|---:|---:|
| text / white oval building . | 1 | 1482 | 43,935 |
| point / 像素提示 | 1 | 60 | 28,697 |
| box / 像素提示 | 1 | 60 | 28,498 |
| text / stadium . | 0 | 84 | 0 |

耗时仅为该次服务处理计时，包含不同冷热状态，不是端到端延迟或正式性能基准。手动点选和拖拽均通过实际浏览器交互触发，不以模拟结果冒充模型效果。

- 具体描述 `white oval building` 可定位中央椭圆屋顶；文字掩膜边界相对较宽，仍需人工核对。
- 点选、框选更紧地覆盖屋顶环，并排除内部开口及大部分周边区域，目视验证可用；没有人工逐像素标注，**未计算真实IoU、准确率或全图召回率**。
- 初版 `stadium . building .` 产生近全屏掩膜，约1,689,623像素，属于失败而非有效地物分割。后来单词stadium/building仍可能产生近全屏检测，说明通用模型的遥感域局限，不能只靠返回200或高自评置信度判断成功。
- 最终默认检测阈值0.35，文字模式剔除>90%画面的候选框/单体掩膜，返回原因。正式服务对 `stadium` 的复验返回0个掩膜及警告，避免将整幅画面误认为目标。真实覆盖全画面的目标也可能被此保守门槛排除，此时用明确点/框。

![正式文字分割](assets/earth-segmentation-20261208/text-final-ui.png)

![正式点选分割](assets/earth-segmentation-20261208/point-final-ui.png)

![正式框选分割](assets/earth-segmentation-20261208/box-final-ui.png)

## 验证范围与使用

- 388项Rust单元测试通过、1项原有忽略，不将它们全部视为本功能覆盖。
- 新增 `scripts/test-earth-segmentation-http.py` 使用真实Keeper+模拟推理服务，验证跨站/账户拒绝、推理期间身份切换、PNG边界、保存/下载与符号链接限制；不用于证明模型精度。
- 实际GPU空白图框选用于CUDA链路探针；正式效果结论仅依据真实地球图像和实际浏览器三模式操作。
- 服务最终约allocated1,019MiB、reserved2,512MiB，为当时进程采样而非峰值显存需求。调度仍独占整张GPU，不代表剩余显存可直接调度其他GPU Pod。

刷新Keeper，打开地球，点击“影像分割”。点选支持Shift排除点，框选直接拖拽；文字建议使用包含形状/颜色的英文描述，常见中文类别有显式映射，复杂中文未自动调用LLM翻译。PNG/JSON可从面板下载，验收项目与页面保留。

没有验证跨节点高可用、大并发、长时稳定性、全部地物类别或地理矢量导出。本次交付的是可部署、已接通且做过真实画面验收的截图分割，不是遥感生产精度认证。

[完整机器可读记录](2026-12-08-earth-segmentation.json)；[部署与API说明](../../integrations/earth-segmentation/README.md)。
