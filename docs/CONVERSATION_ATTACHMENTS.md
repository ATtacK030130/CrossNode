# 对话附件

2026-10-29。普通 Agent 对话支持选择文件、拖入和粘贴图片；附件上传完成后可连同文字发送，也可只发送附件。图片按原始支持的 MIME 类型作为制品导入，历史消息显示图片/视频预览或文件下载卡。上传请求正文不进入浏览器本地存储。

## 接口

- `artifacts.import_image`：`{project_id,label,mime_type:'image/png',image_base64}`，完整PNG验证，每张1MiB。这是视觉工具和旧调用保留的窄接口，不是普通对话图片入口。
- `artifacts.import_file`：`{project_id,name,mime_type,data_base64}`，单文件20MiB，标准base64；图片也通过这个接口导入并保留PNG/JPEG/WebP/GIF类型。返回不可变制品元数据，新增`name/mime_type/kind`。同Owner请求编号重试返回同一制品，不重复导入。导入不等于授权Agent访问。
- `conversations.send`：附件引用最多1500项、不重复，合计受Crossnode传输上限50MiB约束；`text`可为空，但文本和附件不能同时为空。对话消息返回`attachments`元数据快照，正文二进制不进入消息记录。
- `sessions.create`按Agent profile校验原生能力，再与Crossnode传输上限取较小值：DSH最多20张图片，Codex最多1500张，Claude API按保守的100张、单张10MiB、标准请求32MiB处理；Claude.ai或其他中转路由可能更小。当前Crossnode统一为单附件20MiB、消息图片合计50MiB、附件总数1500。运行前重新检查完整性及项目归属。
- `artifacts.read`和Agent工具`artifacts_read`新增`encoding:'utf8'|'base64'`，默认base64保持兼容。文本按字节offset/limit分页并返回`next_offset`，不截断UTF-8字符；不把二进制猜成文本。
- Owner预览：`GET /api/v1/attachments/{artifact_id}?project_id=...`，需要当前Owner Cookie和正确项目归属。只对识别到的图片/视频安全MIME内联，其他文件强制下载。支持单段HTTP Range便于视频定位。`download=1`强制下载。隔离浏览器仍受rpcGuard项目范围约束。

## 传入Agent

图片通过现有Claude/Codex/DSH原生图像消息，具体模型和API路由是否支持视觉取决于实际模型。会话返回的`agent_profile.attachment_limits`是当前有效值，`attachment_capabilities`同时说明Agent原生限制与Crossnode传输限制。普通文本/代码/CSV/JSON通过本地执行节点的授权工具读取；远端Agent只拿制品ID，不误把Windows路径当远端路径。

视频、PDF及其他二进制文件可上传、记录与下载；只有具备相应处理工具的Agent才能理解内容。本轮没有自动抽帧、PDF提取或任意解压。视频上传成功不代表模型已经观看视频。

同一对话上下文的后续轮保留历史显式附件工具权限；新上下文清除继承，最多256个上下文附件。审批续轮保留源附件。权限仍限同项目、显式制品，不开放任意磁盘文件。

普通会话提供附件入口；编队消息暂不显示这个入口。前端保留上传失败和原请求编号以供重试，发送失败保留已选附件。取消选择仅移除待发引用，不删除已经导入的不可变制品。
