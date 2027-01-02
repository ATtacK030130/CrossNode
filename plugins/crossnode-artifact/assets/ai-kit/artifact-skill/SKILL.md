---
name: crossnode-artifact
description: 什么时候把回答做成可预览产物（Artifact）、选哪种类型、文件怎么写、指针围栏怎么给。触发场景以插件当前引导为准。
---

# 产物（Artifact）选型与创作

## 0. 先立禁区（违反即错）

- 优先遵从用户明确要求或禁止。进度播报、中间态、简单确认、短问答、短代码片段、单条命令、diff、日志、报错堆栈和没有实质成果的失败汇报默认留在正文。
- 每回复最多 1 个主产物，多项合并。已有产物优先更新，正文只给结论或短摘要，不复述全文。
- 不要为了“看起来完整”建产物。产物是给用户看的成品，不是把回复搬进文件。
- 产物内容不要写进指针围栏；围栏里只放 `v`、`id`、`rev` 三行。
- 不要在围栏或回复里写标题、路径、作者、联网标记等字段；指针只带 id 与 rev。
- 不要用裸 `.html` 路径当指针。
- 不要引用任何外网资源（CDN、外网图片、外网脚本、外网字库）。产物默认离线自包含。
- 不要依赖父页面：不读 parent / top、不发 postMessage、不开新窗口、不请求宿主接口。
- 不要改写已存在的 rev 文件；迭代一律升 rev。

## 1. 什么时候做

每轮交付前用 `memory_read(scope_kind="global", slug="crossnode-artifact")` 读取插件当前引导，按其中的档位、场景和例子判断。长任务以改动至少 3 个文件或调用工具至少 5 次为准，只在有实质成果的完工汇报时判断。行数不决定是否创建，短架构图也可能需要产物，长流水账仍写正文。

只采用本轮读到的有效插件引导，不沿用旧会话里的档位。若条目缺失、已停用或读取失败，仅在用户明确要求时按下文写文件。普通图片直接用本地路径或 Markdown 图片，图文报告可在 `.md` 内嵌本地图片，不需要另建画廊。Markdown 图片原位显示，方括号内填写图注。把图片各自放在连续的独立行会自动排成网格，用正文或标题分组。超出预览预算的图片在下方图库查看。本地图片逐张独立加载，不设整批张数与总大小上限。大图建议适当压缩以加快预览，也可直接用原图。

## 2. 选类型

- `json`（声明式交互，`schema: "cn-artifact-interactive/v1"`）：可调参数的**测算器**（`kind: "calculator"`）与**参数曲线图表**（`kind: "param-chart"`），在对话气泡内直接宿主原生交互；**不做看板筛选，不支持任意 Chart.js/ECharts 配置或 HTML 富文本**。
- `html`：用户明确要求自由 HTML / 自定义网页排版，或复杂静态页面展示时照写 `.html`（不压制自由 HTML；内置预览运行在隔离子进程中、默认断网，无本地浏览器时退回静态展示）。
- `svg`：静态图形、示意图、组合图，不需要交互。
- `mermaid`：流程图、时序图、状态机、类图、ER 图。
- `markdown`：长清单、对比表、说明文档，不需要交互。
- `react`：协议预留，本期不渲染，不要选。

优先级：流程图用 `mermaid`，长文档/对比表用 `markdown`，可调参数测算器/参数图表优先用声明式 `json`，用户明确要求自由 HTML 时照写 `html`，静态示意图用 `svg`。

## 3. 写文件

- 位置：项目内 `.crossnode-artifacts/<id>.r<rev>.<ext>`
- `id`：2 到 64 位小写字母、数字、`-`、`_`，首字符是小写字母或数字；不能是 Windows 设备名（con / prn / aux / nul / com1-9 / lpt1-9）
- `rev`：从 1 开始的正整数，迭代 +1，不带前导零
- `ext`：`json`（声明式交互）、`html`、`svg`、`mmd`（mermaid）、`md`（markdown）
- 单个文件不超过 2 MiB（声明式 `json` 不超过 128 KiB）
- id 取与内容相关的短词（如 `req-flow`、`quota-calc`、`plan-compare`），同一件事全程复用同一个 id

## 4. 各类型写法

### json（声明式交互：仅测算器与参数图表）

- 纯 JSON 数据，严格顶层字段白名单（未知字段或原型键直接拒收降级）：
  - `schema`：固定 `"cn-artifact-interactive/v1"`
  - `kind`：仅 `"calculator"` 或 `"param-chart"`（禁止看板/表格筛选器）
  - `title`（≤80 字纯文本）、`summary?`（≤180 字）
  - `images?` 可选，项目内本地位图路径组成的字符串数组（不设整批张数与总大小上限，大图建议适当压缩以加快预览，也可直接用原图）。
  - `controls`（1–16 项）：
    - `slider` / `number`：`{ id, label, type, min, max, step, default, unit? }`（禁止 `options`）
    - `select`：`{ id, label, type, options: [{ label, value }], default, unit? }`（2–12 个有限数值选项，禁止 `min`/`max`/`step`）
    - 控件 `id` 匹配 `^[a-zA-Z_][a-zA-Z0-9_]{0,31}$`
  - `presets?`（0–8 项）：`[{ label, values: { <controlId>: <number> } }]`
  - `formulas?`（0–24 项，无环 DAG）：`[{ id, expr }]`
  - `metrics`（0–12 项，`calculator` 必填）：`[{ label, expr, format?, unit?, decimals?, emphasis? }]`（`format`: `number|integer|percent|currency|duration_ms|ratio`，`decimals`: `0–4`，`emphasis`: `primary|neutral|warn|good`）
  - `notice?`：`{ when, text, tone?: "info"|"warn" }`
  - `breakdown?`：`{ title?, items: [{ label, expr, tone?: "a"|"b"|"c"|"d" }] }`
  - `table?`：`{ title?, sweepControl, values: [2–12 有限数], includeCurrent?, columns: [{ label, expr, format?, unit?, decimals? }] }`
  - `chart?`（`param-chart` 必填）：`{ type: "line"|"bar"|"area"|"scatter", title?, x: { param, label?, min, max, steps(2–60), unit? }, yLabel?, yUnit?, yFormat?, markerControl?, series: [{ name, expr, tone? }] }`（仅宿主白名单 SVG，禁止 Chart.js/ECharts 配置）
- 所有 `expr`/`when` 限 ≤240 字符、AST 深度 ≤12、≤64 节点，仅允许数值/布尔运算（`+ - * / % > >= < <= == != && || ! ? :`）及白名单数学函数（`min`/`max`/`abs`/`round`/`floor`/`ceil`/`sqrt`/`log`/`log10`/`exp`/`pow`/`clamp`/`if`），禁止字符串、属性访问与脚本。

### html

- 单文件自包含：CSS 与脚本都内联写进文档内部，不要用 `<link>` 引用外部 CSS，不要用带 `src` 的 `<script>`。
- 不要请求任何网络地址，不要用外网字库。
- 脚本只操作本文档内部的节点；不要访问 parent / top / opener，不要 postMessage，不要 `window.open`，不要改 `location`。
- 不要用 `<iframe>`、`<object>`、`<embed>`。
- 不要用 localStorage / sessionStorage / indexedDB / document.cookie。
- 用普通文档流排版，窄宽度下也要能读。
- 交互要有可见反馈；输入控件要有初始值。

### svg

- 单个 `<svg>` 根元素，带 `viewBox`。
- 不要 `<script>`，不要 `<foreignObject>`，不要外链图片，不要 `on*` 事件属性。
- 文字用 `<text>`，字号不要过小。

### mermaid

- 只写图表定义本身，第一行是图类型（`flowchart`、`sequenceDiagram`、`stateDiagram-v2`、`classDiagram`、`erDiagram`、`gantt`）。
- 节点文字可以写中文，但不要写 HTML 标签。
- 节点较多时用子图分组，保持可读。

### markdown

- 标准 Markdown，标题层级从 `#` 开始。
- 表格用管道表；不要内嵌 HTML 标签。
- 不要写外网图片链接。
- 可直接内嵌项目内本地位图路径（如 `![优化前](docs/before.png)`），逐张独立加载，不设整批张数与总大小上限。大图建议适当压缩以加快预览，也可直接用原图。

## 5. 迭代

- 用户要改：复用同一个 id，rev +1，写新文件，再输出新指针。
- 不要覆盖旧 rev 的文件；旧版本要留着，用户可能要回看。
- 内容换了就换 id = 新产物，不要这么干。

## 6. 输出指针

确认文件已写入且指针有效后，根据回复结构自行选择位置，让围栏与引用它的段落自然衔接。每份只放一次。每个指针围栏内只写三行。

```cn-artifact
v=1
id=req-flow
rev=1
```

- 围栏语言只写 `cn-artifact`（或 `crossnode-artifact`）。
- 围栏体最多 20 行，实际只写三行。
- 只能有 `v`、`id`、`rev` 三个键，每行一个 `key=value`。
- 不要写标题、路径、作者、联网标记或任何其它字段。
- 先写完文件再输出指针；不要先给指针后补文件。

## 7. 出错怎么办

- 写入失败、文件缺失或指针不合法时，保留正文结论，不发无效指针，不反复报错或重试。用户明确要求交付文件时，如实说明交付状态。
