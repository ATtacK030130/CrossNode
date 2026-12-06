# 节点硬件信息与实时占用

2026-10-25。Owner 接口，前端由 Claude 接入。能力标志为 `system.capabilities.features.node_hardware_telemetry`。

## 接口

```ts
const current = await client.call('nodes.telemetry.get', {node_id});
const history = await client.call('nodes.telemetry.history', {
  node_id, after: 0, limit: 120, // 可选 epoch: 上次响应的 epoch
});
```

仅支持已登记的远端节点。已连接的远控桥接可按需自动准备任务采样通道，复用节点已保存的认证，并始终校验已固定的服务器身份；未连接、手动停止或状态未确认的节点不会因监控查询自动连接。不接收自定义 Shell、文件路径或采样脚本。通过节点配置的 Node 与执行用户执行固定只读采集器，不安装服务、不调用 Agent、不传输项目或认证内容。

`get` 包含：

- `node_id/node_revision`：被采集的节点与配置修订。`connected/lifecycle` 与 `nodes.list` 使用同一聚合状态（任务 SSH 或远控桥接）；`sampling_connected` 独立表示任务采样 SSH 是否就绪。
- `status`：`available` 采样可用、`preparing` 正在准备采样通道、`paused` 手动暂停、`disconnected` 节点未连接、`unavailable` 采样失败或状态未确认。`reason` 为固定原因码或 null。采样失败不会把仍正常的远控桥接说成整个节点断开，也不会变为“0%正常”。
- `retry_requires_reconnect`：缺少认证、认证被拒绝或服务器身份不匹配时为 true，停止自动连接尝试；用户核对并显式连接节点后恢复。临时网络故障以 5/10/20/40/60 秒退避，`next_sample_after_ms` 表示剩余冷却；查询不会重放任何 Agent 操作。
- `epoch/sequence`：当前连接/运行配置的采样序列。断连、重新连接、配置变更或后端重启会清除旧序列。
- `sampled_at` 为服务器时钟；`received_at/age_ms` 为本机接收时刻与缓存年龄。时钟可能不一致，不能用服务器时间计算本机缓存年龄。
- `cached/next_sample_after_ms/sample_interval_ms/stale`：是否复用采样、下次可采样时间、默认5000ms间隔和旧数据标志。保留上次成功数据时，采集失败同时返回 unavailable/stale，界面不得继续标成实时。
- `snapshot`：无成功采样时为 null，否则为以下硬件与用量数据。

| 字段 | 含义 |
| --- | --- |
| `system` | 操作系统、架构、内核、运行时间；`scope:'os_visible'` 表示当前系统/虚拟机可见资源，不推断物理宿主机配置或云厂商配额 |
| `cpu` | 型号、逻辑处理器数、可获取时的频率；`used_percent` 为约500ms内CPU时间差，null表示不可计算；load_average 是独立负载信息，不是CPU百分比 |
| `memory` | Linux总内存、MemAvailable、已用内存、使用率、是否使用兼容估算及交换空间；Linux信息不可用或非Linux时为null |
| `disks[]` | 去重后的非临时文件系统：挂载点、设备、文件系统、总量/可用/空闲/已用/保留字节与使用率；逐卷失败有 unavailable，不伪造数值 |
| `warnings[]` | 内存/磁盘不可用、卷列表截断或非Linux等明确限制 |

磁盘占用为 `(total-free)/total`，可用量来自 `bavail`，保留量为 `free-available`；文件系统保留空间会导致“已用+可用”小于总量。虚拟盘不代表真实物理磁盘；本轮不提供温度、SMART、GPU、网络带宽或磁盘I/O速率。

## 采样、历史与显示

前端在节点页可见时每5秒调用 get；暂停/隐藏页面后停止轮询。只在有请求时采集，多窗口对同一节点的并发读取合并；成功和失败均有5秒间隔，不允许无限强制刷新。全局最多4项采集并行，SSH单次最多8秒、输出最多128KiB，最多32个文件系统。

每节点在内存保留最多120个成功样本（每5秒持续读取时约10分钟）；history只读取已采样记录，不连接节点、启动后台轮询或落库增长。`after` 为序号，`limit` 1..120；返回 items/next_cursor/epoch/reset 以及与 get 一致的 connected/lifecycle 和独立的 sampling_connected。epoch变化或游标早于保留窗口时 reset=true，先清除旧图表。没有持续请求时历史会有间隔，不可补画为连续采样。

任务采样连接失效会清除旧历史与快照；节点总体仍连接时返回 preparing/unavailable，总体确实断开才返回 disconnected，手动停止返回 paused。超时、无Node运行时、权限不足、非法输出或非0退出都有固定失败状态。取消/关闭只关本次SSH channel和监控自己的准备等待，不断开共享连接或中止Claude。

## 桌面主题配合

新版 Tauri 壳观察 `document.documentElement.dataset.theme` 的 `dark/light/auto` 并同步原生窗口主题；auto随系统。当前前端已有此属性，无须改颜色方案。也提供可选的 `window.crossnodeDesktop.setTheme(mode):Promise<void>`，仅桌面环境存在，普通浏览器不得无条件调用。

原生权限只对本次Owner的精确回环来源、主窗口开放 `core:window:allow-set-theme`，没有新增文件或命令权限。需要关闭旧窗口并使用新EXE启动；本轮不会结束用户活动进程。原生暗/浅色同步已经通过独立隐藏窗口集成检查，不代表用户当前窗口已自动更新或完成视觉验收。

隔离前端验收会拒绝访问真实节点的遥测、认证和模型测试接口；SCOPE_DENIED应显示为验收范围限制，不能为绕过验收而连接生产节点。
