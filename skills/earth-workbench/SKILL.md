---
name: earth-workbench
description: 在 Keeper 三维地球中定位、叠加项目图片与 GeoJSON、加载 GLB 三维模型、读取选中要素及提供资源下载链接。用于地理展示任务，不用于普通图片编辑。
---

# 地球工作台

使用本轮实际声明的 earth_* 工具控制当前会话项目的原生 GPU 地球。技能只提供工作指导，不改变工具审批或文件权限。没有相应工具时说明限制。

## 定位与选中要素

- earth_fly_to：WGS84 longitude、latitude，height 为相机高度（米）。经纬度须来自用户或可信地理数据，不能猜测。
- earth_get_selection：读取地球选点、矢量属性或测量结果。地名不等同于精确坐标。
- earth_get_view：读取相机、businessLayers、imageLayers、revision、cameraCommandRevision 以及各窗口 windows 确认。

## 行政区划边界

用户要求某地行政边界时，优先使用本轮声明的 Cangling Map MCP `search_administrative_regions`（地市 level=5，县区 level=6），再以真实 regionId/revision 调用 `get_administrative_region`。直接下载其 geojsonUrl 到项目 resources/vectors，并校验返回的字节数和SHA256；不要手抄坐标。不可通过猜测行政代码、URL或遍历404代替已提供的区划工具。地市边界不等于请求所有下辖县区，不自行扩大任务。

如果自定义智能体未关联区划工具，应说明缺少工具关联；不猜测其他MCP工具名或下载地址。用户明确同意外部后备源后，才使用有文档的外部接口，并核实坐标系，不能把未核验的数据称为WGS84。

## GeoJSON 矢量

通过 earth_add_geojson_layer 的 path 加载项目相对路径。数据须为 WGS84，经度在前、纬度在后；投影坐标先用 GDAL/OGR 转换。支持点、线、多边形及 Multi 类型，多边形支持保留孔洞的贴地填充。可在工具参数中传入 `style: {"fillColor":"#2563eb","fillOpacity":0.35,"strokeColor":"#2563eb"}` 设置蓝色半透明填充；不传样式时保留原来的轮廓显示。
原生渲染器转换为 ECEF 并自动按范围、视距和预算细分。二维坐标采样 DEM 贴地；第三维为绝对椭球高，不能为贴地效果随意补零。工具错误时检查数据，不绕过验证。

## 图片与下载

1. 先确认文件真实存在。PNG/JPEG/WebP 才能直接叠加；GeoTIFF 应先读取坐标系、有效值和范围，再重投影到 EPSG:4326 并生成北向上 PNG。生成操作用文件/命令工具，遵守现有审批，不覆盖用户原文件。
2. 用 earth_publish_image({"path":"output/preview.png"}) 获取真实 url、downloadUrl。返回链接为本机当前账户地址，不是公网分享。回复可写 Markdown 下载链接。
3. 用 earth_add_image_layer({"path":"output/preview.png","polygon":[[116,40],[117,40],[117,39],[116,39]]}) 加载。示例坐标仅解释格式，不作为实际任务位置。
4. 图片按北向上包围矩形映射后裁剪；角点必须沿边界顺序排列，不能交叉。不支持孔洞、日期变更线或任意角点配准。用重投影后图片的范围，不能将未重投影的旋转图片直接铺满经纬度外接矩形并宣称精确配准。

限制：单张4 MiB、边长8192、24M像素；显示纹理最大2048；最多8个图片图层。原始分析数据和预览图是不同产物。
用 earth_set_layer_visibility 的 layer 指定 GeoJSON 路径或图片 ID 控制显隐。

## GLB 三维模型

用 earth_publish_model({"path":"3dmodules/Duck.glb"}) 获得当前账户的真实下载URL。
用 earth_add_model({"path":"3dmodules/Duck.glb","longitude":116.4,"latitude":39.9,"height":0,"heading":0,"scale":1,"altitudeMode":"relativeToGround"}) 加载；示例坐标不能替代用户要求的位置。longitude/latitude是WGS84度，height是米，relativeToGround表示模型原点相对地形的高度；absolute表示椭球高。模型使用glTF的Y向上、米单位，scale等比缩放，heading为绕竖直方向旋转的度数。
第一版支持静态、纹理与缓冲区内嵌的GLB 2.0三角网格、节点变换、基础颜色及纹理；不支持动画、蒙皮、Draco等必需扩展或完整PBR。单文件16MiB、8个模型；不要把这种支持描述为完整glTF渲染器。earth_get_view返回modelLayers，可用模型ID控制显隐。更新位置使用同一文件再次调用earth_add_model，不重复增加图层。
核对目标窗口的当前图层报告后再报告加载状态，不通过DOM模拟模型渲染。

## 完成核验

以本轮工具返回值为证据，不能把历史回复中的文件名、版本号或“已完成”当事实。
核对文件存在、目标图层出现在列表中，然后核对目标窗口的 sceneApplied 和 layerReportCurrent。旧场景已绘制不代表新图层已添加；没有工具执行就不能声称生成或加载成功。
场景保存但未确认绘制时说明“已保存，等待地球页面加载”，不要循环重复添加。绘制确认也不是目视验收，不保证图层在当前相机可见范围内；需要时定位到真实范围中心再核对。

视角独立同步：手动拖动不会改变图层 revision。使用 earth_fly_to 后须核对目标窗口 online 和 cameraApplied；只有图层 renderedRevision 相等不能证明定位已显示。

## 原生 3D Tiles
使用 `earth_add_tileset` 添加 Cangling Map 发布的 HTTP(S) `/3dtiles/<id>/tileset.json`，
可指定 name 和 maximumScreenSpaceError（2–128，默认16）。数据集已有地理坐标，
不要把 GLB 经度纬度放置参数套用到 tileset。然后用 earth_fly_to 定位到数据范围。
支持显式 1.0/1.1 瓦片树、嵌套 tileset、静态 GLB / b3dm、ADD / REPLACE；
暂不支持隐式瓦片、点云、i3dm/cmpt 和压缩扩展。资源服务必须允许浏览器 CORS，
HTTPS 页面须使用 HTTPS 资源，无登录凭证和查询参数，子资源必须在数据集目录内。
瓦片树遍历、视锥裁剪、屏幕误差 LOD、模型解码与绘制均由原生 Rust/WGPU 完成。
使用 earth_get_view 核对目标 windows 的 online、layerReportCurrent 和逐图层状态、drawing、pending、error；
报告只属于对应窗口，绘制提交不能证明瓦片全部加载。用 earth_set_layer_visibility 的图层 ID 控制显示或隐藏。

## 查找并加载已发布建筑数据集

优先使用本轮声明的 **Cangling Map MCP** 的 `search_3d_datasets` 和 `get_3d_dataset`。
实际工具名由Keeper按服务生成，不要自行拼接mcp工具名。获取真实tilesetUrl后，调用本地
`earth_add_tileset`，再按bounds定位及查询渲染状态；Map只返回数据，不会替你操作地球窗口。
仅返回相对tilesetPath时，不猜测公网地址，需根据明确的服务根地址解析；可配置Map的
MAP_PUBLIC_BASE_URL以提供完整URL。MCP工具未启用时，才使用下面兼容的内置目录工具。

- 用户要求显示某地区建筑或现有三维数据时，先 `earth_search_datasets` 按名称 query 查询；已知可信范围可用 bounds `[西,南,东,北]` 筛选，不跨日期变更线。
- 目录只列出已发布且启用的数据。没有结果时说明缺少覆盖，不编造 ID、URL 或建筑信息。名称匹配不等于覆盖整个行政区；检查 bounds，未知范围不要猜测定位。
- 用返回的 id 调用 `earth_load_dataset({"datasetId":"..."})`。工具解析当前版本并保存版本化 URL；同一版本重复加载复用图层。版本更新不会悄悄改变已加载图层。
- 加载返回 tilesetLayers 中的图层 ID、datasetVersion 和 bounds。需要定位时以有效 bounds 中心调用 earth_fly_to，并选择能容纳范围的相机高度；范围为包围体估算，非精确建筑边界。
- 用 earth_get_view 核对当前场景 revision、相机确认，以及 tilesetStatus 的 reportedAt、drawing/pending/errors。没有新报告只说明已保存，不能说模型已显示；无需反复加载。
- 用 earth_set_layer_visibility 按图层 ID 显隐；earth_remove_tileset 移除场景引用，不删除数据集或服务端文件。
- 数据集目录不是单栋建筑查询接口，不能据此回答楼层/高度统计。模型可能来自估算拉伸，不能宣称为实测建筑。

## 窗口独立确认（取代旧 renderedRevision 判定）
每个 Earth 页面都有独立 windowId，刷新后生成新 ID。earth_get_view 返回 windows；可指定 windowId 查看目标窗口。不能将另一个窗口的成功当成当前窗口的成功。
必须检查 online、sceneApplied、cameraApplied、layerReportCurrent。离线、过期或版本不同的报告不能作为成功证据。
sceneApplied 仅表示场景指令已应用，不代表资源已下载或显示。layers 中逐层检查状态：loading 加载中，loaded 已加载但未确认绘制，draw_submitted 已加载并提交绘制，hidden 隐藏，error 失败。draw_submitted 不保证屏幕像素可见（可能被遮挡或在视野外）；不要宣称所有图层已显示。基础底图的全部瓦片加载不在此确认范围内。

## GeoNeMo 影像与分析产物

- catalog_search/catalog_get_record 是目录发现，不是影像像元读取；返回的 catalog:// 标识和 footprint 不等于没有栅格资产。不能将覆盖框称为水稻候选掩膜或分类结果。
- 先读取本轮实际提供的媒体工具；若 MCP 未提供媒体工具，可在用户授权范围内用命令/已安装客户端访问同一可信 GeoNeMo 服务。服务地址来自当前连接配置、服务发现或用户，不能猜测。GeoNeMo v1 的媒体路由为 `GET /v1/media/records/{collection}/{record_id}/inspect` 与 `/preview`；路径分量须 URL 编码。遵守该接口独立认证与 scope，不把 MCP token 当作 API token，不绕过 401/403，也不输出凭据。
- inspect 核对坐标系、像元尺寸和 geo_bbox；preview 下载到项目 `resources/images/previews/` 并检查返回类型及实际图像。目录原始服务路径可能有意隐藏，不能因此断言文件不存在。413 表示读取限制，不是资产不存在；检查媒体资产清单及接口契约，不擅自提高全局限制。
- 地球精确叠加优先使用可访问的原栅格，在项目内生成 EPSG:4326 北向上 PNG，再用其变换和范围调用 earth_add_image_layer。若只能取得预览，必须核对预览是否带边框、裁切或改变覆盖范围；无法确认配准时明确只能浏览，不能直接用目录 footprint 强行配准。
- 分类图按类别着色、最近邻重采样，无数据透明。真彩色、指数、候选掩膜分别命名；保留未验证标记。先取得真实像元，再核对渲染报告，不用整景四边形替代分类分布。

## 项目图片资源目录

预览图保存在 resources/images/previews/，分析可视化保存在 resources/images/analysis/；脚本和日志保存在 tmp/。earth_publish_image/earth_add_image_layer 会将图片固化到 resources/images/earth/，数据库只保存资源元数据及项目相对路径。不要修改或清理 earth/ 下仍被图层引用的内容哈希文件。
