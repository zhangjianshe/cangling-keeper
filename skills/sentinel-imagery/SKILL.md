---
name: sentinel-imagery
description: 检索、筛选和下载公开 Sentinel-2 L2A 遥感影像，处理日期、范围、云掩膜和辐射缩放；用于影像获取与分析准备。
---

# Sentinel-2 公开影像获取

先确认年份、时间范围、AOI 和景数。地名不是精确边界；一景瓦片不等于全市覆盖。用户仅询问方法时说明步骤；要求执行时使用实际工具。

## GeoNeMo Sentinel 接入（优先检查）

若本项目有已启用的 `GeoNeMo Sentinel` MCP，优先使用其真实工具定义执行检索、下载和入库，避免另写下载脚本。该本机桥接调用 GeoNeMo 仓库的公开 Sentinel 示例和官方目录/媒体 API；不等于原生 CDSE 完整 SAFE 下载。原生 `geonemo-services sentinel plan/sync/verify/catalog` 仍是需要 CDSE S3 凭据的独立路径，不能编造凭据。

1. `sentinel_search(tile,start,end,max_cloud)`：日期跨度最多32天，选一景低云量影像。地名须先解析 AOI，并确认对应 MGRS 瓦片；例如信阳市区可用50SKA，但该瓦片不等于全市覆盖。
2. 每个启动工具返回 `job_id`。用 `sentinel_job_status(job_id,wait_seconds=5)` 等待真实 `succeeded`；`queued/running` 不是失败，不要重复启动。成功检索任务的ID就是 `plan_id`。零候选时调整合法范围或说明没有命中，不下载空结果。
3. `sentinel_download(plan_id)`：下载十个分析波段、SCL与元数据子集，大小上限2GiB；按提供方固定版本、大小和校验值验证。完成资源位于当前项目 `resources/sentinel/`，脚本日志及未完成文件在 `tmp/geonemo-sentinel/`。已有文件只有校验通过才复用。
4. 下载成功后 `sentinel_ingest(plan_id,collection)`：经 GeoNeMo API 入库，生成20米RGB，并读回空间检索、影像尺寸和预览。使用明确集合名，不覆盖无关记录。返回 `persisted`、`record_id`、`preview` 等证据后才能报告完成；入库失败不等于下载失败，可以修复服务后重试入库，不重新下载。
5. 后台任务独立于一次模型回复。用户要求停止时调用 `sentinel_cancel_job`，不能仅停止回复后声称下载已取消；保留已完成文件。GeoNeMo API 未启动或媒体根目录未授权时，报告具体错误，不能绕过服务访问数据库或自行扩大允许目录。

若这些工具不存在或未启用，再使用下述公开 STAC 路径；不能把本地 GeoNeMo 目录为空解释为公开档案没有影像。

## 已验证的公开目录

Earth Search STAC API：`https://earth-search.aws.element84.com/v1`。
先用 Python 标准库 `urllib.request`、`json` GET `/collections`，确认当前可用的 Sentinel-2 L2A 集合 ID；不要猜测新旧集合别名。2026-12-02 本机已实测 `sentinel-2-l2a` 可查询。
再 POST `/search`，例如：

```json
{"collections":["sentinel-2-l2a"],"intersects":{"type":"Point","coordinates":[114.09,32.15]},"datetime":"2026-08-01T00:00:00Z/2026-08-31T23:59:59Z","limit":100}
```

这是格式示例，不替代用户的区域或日期。范围查询用 bbox=[西,南,东,北]，不能同时传 bbox 和 intersects。点查询不代表覆盖整个行政区。设置 `Content-Type: application/json`、合理超时和有界响应，跟随服务返回的分页 links（核对 HTTPS、来源及请求方法），否则说明仅检查了当前页。按真实 `properties.eo:cloud_cover` 排序；整景云量不等于 AOI 云量。返回并保存完整 STAC Item，包括 ID、datetime、geometry、assets 和来源。

该公开目录查询不需要用户账号；不要编造任何“公共用户名/密码”。不要使用已退役的 scihub.copernicus.eu/dhus 入口。401/403 是权限错误，应核对该具体来源，不代表所有公开数据都不可用；不得绕过认证。

## 下载与分析准备

- GeoNeMo catalog 是本地目录，不是外部卫星档案；本地没有命中时，在用户允许联网的前提下使用上述公开服务。没有专用 MCP 下载工具时，使用已声明的 run_command 和 Python 标准库，不默认安装 requests/pystac 等依赖。
- 只下载实际 Item.assets 中声明的所需影像和元数据，不能编造 URL。优先可直接访问的 HTTPS 资产。s3:// 不能直接当 HTTPS 使用；核对提供方规则和费用/权限后再选其他公开 HTTPS 资产。缩略图不能替代分析波段。
- 先汇报选中景、覆盖、整景云量和预计大小。按用户景数下载，不悄悄扩大时段或批量下载。临时脚本、日志及未完成的 .part 文件放项目 tmp/；完成并校验后移动到项目 data/。保留源 URL、大小和 SHA-256，响应错误不保存成影像。实际返回 0 结果不应当作网络失败。
- 水稻分析至少考虑可见光、近红外、短波红外和 SCL 云/云影掩膜。读取当前产品元数据中的 scale/offset 和 BOA_ADD_OFFSET；不要对已做偏移修正的数据再次减1000。NoData、云、云影是未知，不是非水稻。
- 仅单景且没有训练/验证样本时，不能承诺可靠水稻分类。植被/湿度阈值只作未验证候选，明确可能混入森林和其他作物，不以整景 footprint 代替目标分布，不把候选面积当作水稻种植面积。
- 请求显示影像或掩膜时继续加载 earth-workbench 技能，按真实像元和地理变换生成叠加预览。

来源：https://github.com/Element84/earth-search ，https://sentiwiki.copernicus.eu/web/s2-products 。服务契约以实时响应为准。
