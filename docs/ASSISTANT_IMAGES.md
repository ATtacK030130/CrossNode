# Agent 回复图片

回复中的图片与用户上传的附件使用不同的接收入口，共用项目内不可变制品和已认证的附件读取接口。

## 展示契约

`ConversationTurn.assistant_output.images` 和团队回复中的同名字段返回 `AssistantOutputImage[]`（见 `packages/contracts/src/assistant-output.ts`）。图片状态包括 `generating`、`completed`、`failed`、`cancelled`、`unavailable`。时间来自接收到的实际事件；界面不估计百分比。`asset` 是完整图片，`preview` 仅供实际收到预览时使用，不能把预览当成完整交付。

消息和 SSE 事件只含状态、时间及制品元数据；图片字节通过 `/api/v1/attachments/:id?project_id=...` 单独获取，`download=1` 下载原文件。它要求当前 Owner Cookie 和项目归属检查。图片生成完成不代表任务验收通过。

## Codex 适配边界

已核对本机 Codex CLI `0.165.0-alpha.1.2` 的 experimental app-server schema：`imageGeneration` 图片项通过 `item/started`、`item/completed` 表达生命周期。当前该协议没有公开中间图片预览通知，因此此版本呈现生成占位卡片、已用时间和最终图片，不伪造逐步成图。前端和接收契约支持真实预览，供后续支持该能力的提供方接入。

可接收内联图片结果与允许目录中的真实 `savedPath`。仅有 `fileId` 且无可读取图片时返回 `unavailable`；该字段需要独立的服务端文件下载能力，不能从 app-server 附件列表猜出内容，也不借用桌面应用的登录令牌。

Markdown 中任意本地路径或远程 URL 不会自动触发文件读取或联网下载。原有 Markdown 链接行为保持不变。

## 传输与存储

运行端先将图片写入其本轮专属目录的传输副本，发出 `crossnode/imageOutput` 元数据。协调器仅接收约定文件名，检查实际目录、文件类型、字节数和 SHA-256，然后流式存入项目制品目录。本机和远程 SFTP 使用相同接收逻辑；串行图片传输与文字事件处理分开，单项超时或损坏只影响该图片卡片。

保护边界：单图 20 MiB，每轮累计传输 100 MiB，最多 32 张图片；这些是 Crossnode 接收边界，不是模型厂商的额度说明。取消、失败、重启后的会话丢失均会收束仍在生成中的卡片；已经保存的完整图片仍可从历史中查看。

验证使用本地合成事件与图片，不自动发起真实生图请求。具体账号、模型和中转 API 是否提供生图能力，仍由该 Agent 的实际能力决定。
