# Keeper 字体层级

以紧凑的开发工具界面为参考，保留对话、导航、设置和弹窗的现有层级。
以下是 Keeper 自身的设计值，不宣称是 Codex 的官方默认值。单位为浏览器
100% 缩放时的 CSS px；浏览器缩放继续正常生效。

| 用途 | 变量 | 字号 |
| --- | --- | --- |
| 时间、版本、状态、说明 | `--font-size-caption` | 12 |
| 次级信息、工具执行信息 | `--font-size-secondary` | 13 |
| 导航、列表、菜单、表单、按钮 | `--font-size-ui` | 14 |
| 用户消息、回复、消息输入框 | `--font-size-body` | 16 |
| 区域/弹窗标题、Markdown H3 | `--font-size-section` | 18 |
| 页面标题、Markdown H2 | `--font-size-title` | 20 |
| Markdown H1 | `--font-size-heading` | 22 |
| 欢迎页主标题 | `--font-size-display` | 28 |
| 代码块、ACE 编辑器 | `--font-size-code` | 跟随界面字号 14 |

字号数值统一定义在 `ui/styles.css` 的 `:root`；组件引用变量，跨页面的
语义规则在 `ui/typography.css`。正文行高 1.75，界面行高 1.6，代码行高
1.65。行内代码跟随正文（0.9em），Markdown H4–H6 采用正文大小与加粗。

新增页面请复用这些层级，不新增零散的字号常量。SVG、按钮中的字符图标
尺寸属于图形布局，不参与文字字号归一；KaTeX、终端和第三方地球渲染资源
保留各自的比例与渲染规则。
