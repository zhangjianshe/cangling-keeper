# Keeper PPT 插件（MCP + Skill）

项目范围的本地 stdio MCP 服务，配套 `skills/ppt-workbench/SKILL.md`。
无需修改或重启 Keeper 核心。安装器使用 Keeper 自己的插件审阅/安装接口，
保存插件清单和项目范围，再发现工具、启用 MCP、安装项目 Skill。

## 第一版能力

| 工具 | 用途 |
| --- | --- |
| `ppt_inspect` | 查看页数、对象ID、正文/表格、图片信息；slide从1开始 |
| `ppt_edit` | 精确替换指定对象中的文字、替换图片，另存新PPTX |
| `ppt_apply_template` | 复制本地PPTX模板，按对象ID填充文字图片 |
| `ppt_preview` | LibreOffice渲染、逐页PNG；单页返回MCP图片供模型查看 |
| `ppt_export` | 另存PPTX或导出PDF |

文字匹配支持跨run，替换内容继承第一个匹配run的样式，保留其余文本。
表格单元格和分组内文字可编辑。图片保留原尺寸、位置及裁剪。
模板是包含母版、布局与占位内容的普通 `.pptx` 文件。不是任意旧文稿的自动母版迁移；
不新增幻灯片、不自动调整布局、不编辑图表/SmartArt/备注/动画。
Python读写与LibreOffice渲染不保证完全保留所有PowerPoint高级效果。

## 安装到一个项目

Linux宿主机先安装LibreOffice Impress、Poppler和所需字体：

```sh
sudo apt install libreoffice-impress poppler-utils fonts-noto-cjk
python3 -m venv ~/.local/share/cn.cangling.keeper/integrations/ppt/.venv
~/.local/share/cn.cangling.keeper/integrations/ppt/.venv/bin/pip install -r integrations/ppt/requirements.txt
python3 scripts/install-ppt-plugin.py \
  --keeper http://127.0.0.1 \
  --project-id '<Keeper项目ID>' --project-root '/绝对/项目目录' \
  --python "$HOME/.local/share/cn.cangling.keeper/integrations/ppt/.venv/bin/python"
```

安装器校验项目ID和目录的一致性，不覆盖自定义同名Skill。同一配置可重复安装；
不同配置或版本须先在Keeper中审阅。插件有本机程序执行权限，MCP调用继续遵循Keeper审批规则。
未发布到公共插件市场；清单source是源码位置说明，Keeper会标记sourceVerified=false。
插件清单在安装时生成，命令和项目目录均为宿主机绝对路径，不可直接跨机器复制。

在该项目中新建会话，例如：

> 使用 $ppt-workbench，读取 template.pptx，另存并将标题替换为“季度报告”，
> 使用 replacement.png 替换封面图片，逐页检查预览，导出PPTX和PDF。保留所有原文件。

编辑示例（先inspect取得实际shape_id）：

```json
{"path":"template.pptx","output":"resources/presentations/report-v1.pptx",
 "text_edits":[{"slide":1,"shape_id":2,"old":"{{TITLE}}","new":"季度报告"}],
 "image_edits":[{"slide":1,"shape_id":3,"image":"resources/images/cover.png"}]}
```

所有路径为项目相对路径，输出拒绝覆盖任何已有文件。输入最多100MiB、展开最多300MiB、
最多100页；inspect默认前10页，后续使用slide；超过10页的预览须逐页调用。替换图片最多4000万像素。拒绝符号链接、项目外路径、宏、ActiveX、嵌入对象和外链媒体。
普通链接保留；该检查不是操作系统级沙箱，勿以特权用户处理不可信文档。
临时转换位于项目 `tmp/ppt-workbench` 并自动清理，PNG在
`resources/presentations/previews/<随机ID>/slide-NNN.png`。
导出缺失字体会影响版式，模型应检查渲染结果；PDF不保留动画。
卸载使用Keeper的插件删除，并按需移除项目 `.agents/skills/ppt-workbench`；不会删除文稿。

## 验证

```sh
<venv>/bin/python integrations/ppt/test_ppt_mcp.py
<venv>/bin/python scripts/test-ppt-plugin-http.py
```

集成测试须在已构建 `target/debug/cangling-keeper` 的Keeper仓库运行；源码包不包含Keeper二进制。

第一项使用真实PPTX、LibreOffice和Poppler，核对文字/图片、样式、位置、PDF正文、
两页PNG及原稿SHA256；覆盖路径/符号链接/覆盖/外链/嵌入对象拒绝和stdio错误恢复。
第二项启动隔离Keeper，安装并发现5个工具、加载项目Skill，通过本地确定性模型驱动
8步ReAct、工具审批、单页图片和PPTX/PDF交付；不连接付费模型或操作用户现有数据库。
