# 本机文档读取

2026-11-13。新增 Crossnode MCP 工具 `documents_read`。解析在执行节点的独立 Node Worker 中进行；原始文件不复制到云端 Agent 目录，返回给模型的正文和页面图片仍会进入工具结果及会话历史。

## 接口与范围

- `path` 或 `artifact_id` 二选一。项目文件使用现有项目路径检查；本机绝对路径沿用 `full_access` / 本地 Owner 的执行节点范围。附件必须属于项目并明确列入当前会话的 `artifact_ids`。
- `mode: info` 返回文档信息和可提取的目录；`text` 返回正文、Word 标题及表格；`pages` 返回指定 PDF 页的真实图片。
- `pages` 是 PDF 页码，例如 `1-3`、`2,5`；`query` 搜索文本；`offset`、`max_chars`、`expected_hash` 用于同一版本续读。
- PDF、DOCX、UTF-8 文本由 PDF.js、Mammoth 及本机 canvas 解码。DOCX 结果是作为数据返回的 HTML，不在界面执行。外链内容不会被 Mammoth 读取。
- 文档路径读取不经过附件上传的 20 MiB 限制。文本默认每次返回 20,000 个字符并附续读位置。PDF 页图沿用已有媒体传输预算，每次最多 3 页。
- Word 内嵌图片提供占位提示，尚不渲染 Word 页面版式。扫描 PDF 可按页查看图像，工具不声称执行了 OCR。加密或损坏文件返回具体错误。

Claude 云端原生 `Read` 仍读取云端文件系统；本功能通过其正常 MCP 工具调用完成本机读取，没有重定向或冒充原生 `Read`。

```json
{"path":"C:/Documents/report.pdf","mode":"text","pages":"1-2"}
```

```json
{"artifact_id":"artifact_example","mode":"text","max_chars":20000}
```

## 生命周期

文件身份、内容哈希和项目路径在读取期间核对。完成后再次检查当前授权；撤权或关闭后不返回内容。Worker 按需创建，保留最多两份内存解析缓存，Host 关闭时释放。工具复用现有分块结果回执与断线续收，丢失回执不会自动重复解析；续读的文件版本改变时明确提示。

## 验证

- 51 项文档、附件、MCP、媒体传输及相关回归通过，类型检查通过。
- 构建后的 CNS MCP 入口验证了正文和完整页面图片传输。
- 真实本机 24.5 MB、12 页 PDF 的正文与页面图，以及约 2.9 MB DOCX 的中文正文和表格读取通过；源文件哈希保持不变。使用桌面 Host 构建流程生成的解析器也通过验证。
- 未向模型发送真实任务，未复制原始文档到云端，未修改现有会话记录。运行中的 Host 需要正常重开加载更新，CNS 组件随既有准备流程检查更新。

证据：`.scratch/local-documents-20261113/`。

## 来源

- [Claude Agent SDK 工具与 Read 接口](https://code.claude.com/docs/en/agent-sdk/typescript#read)
- [PDF.js](https://github.com/mozilla/pdf.js)
- [Mammoth](https://github.com/mwilliamson/mammoth.js)
- [本机 canvas](https://github.com/Brooooooklyn/canvas)
