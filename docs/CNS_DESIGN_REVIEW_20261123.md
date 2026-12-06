# Crossnode Service（CNS）设计与实现排查报告

- 报告日期：2026-11-23
- 源码范围：`D:/PythonCode/Agent/work`
- 排查对象：服务器端 CNS 的组件部署、安装清单、共享控制连接、控制服务及持久会话衔接
- 工作方式：源码阅读、现有隔离测试、针对性内存复现
- 交付状态：完成评估与报告；尚未修改业务代码、构建或部署修复

> 本报告以本次检查时的源码为依据。代码位置的行号可能随后续修改变化。80 项测试及两项针对性复现的执行结果来自本次会话前一轮排查；本轮编写报告核对了关键判断位置，复用这些验证证据，没有重复执行整组测试。

## 1. 总体判断

CNS 的主干架构值得保留。控制连接与执行进程分离、请求结果不明时不自动重放、使用租约和进程身份确认所有权、通过持久日志游标恢复观察，以及分别管理部署版本与 worker 复用身份，都是符合远程 Agent 客户端需求的设计。

当前最值得投入的方向是：

1. 修复已经发生偏差的跨模块规则，使组件修复、清单发布和重新发现形成完整流程。
2. 消除共享控制连接的累计请求触顶断开问题，完善长期运行行为。
3. 根据实际排队耗时改善会话之间的控制延迟隔离。
4. 为不再使用的连接、实例和组件版本建立明确的退出与回收条件。
5. 保留足够的结构化诊断信息，降低部署、恢复和运行失败的排查成本。

本次确认了两个可复现问题，并提出三个有代码依据的设计改善项。没有证据表明需要推翻现有架构或引入新的分布式服务框架。

### 1.1 结论与证据等级

| 编号 | 问题或改善项 | 建议优先级 | 证据等级 | 主要影响 |
| --- | --- | --- | --- | --- |
| R1 | 合法修复目录不被安装清单接受 | 高 | 实际 schema 隔离复现；发布与调用链静态核对 | 组件修好后，正常准备仍可能失败，无法进入 ready |
| R2 | 控制连接累计 65,536 个请求后关闭 | 高 | 实际服务处理函数在内存替身环境中复现 | 同一连接上的会话观察通道一起中断，需要重连 |
| R3 | 不同会话的部分控制请求共用串行队列 | 中 | 调度结构确认；未做本轮线上负载测量 | 慢校验或启动检查可能拖慢其他会话的停止、控制响应 |
| R4 | 旧连接、旧实例与历史组件的退休策略不完整 | 中 | 缓存与关闭路径核对；现有文档明确记录历史包回收未实现 | 连续升级、长期在线时可能积累资源 |
| R5 | 运行期错误归因与诊断保留不足 | 中 | 错误映射和进程输出配置核对 | 不同故障被归为相似错误，定位成本偏高 |

“高”表示建议优先处理的产品可靠性问题，不表示本轮已经观察到生产事故。“中”表示有明确设计依据，但收益或影响规模仍需结合实际使用测量。

## 2. 评估边界与系统结构

### 2.1 本报告中的 CNS 指什么

仓库中有两个名称容易混淆的子系统：

| 子系统 | 主要职责 | 本次范围 |
| --- | --- | --- |
| 远端 CNS | 在目标节点准备组件、运行控制 daemon、管理租约绑定的会话 worker、提供日志观察与控制 | 主要评估对象 |
| 本地 `packages/connection-service` | 管理反向 MCP/SSH 连接、本地主管与工作进程、授权期限和本地 IPC | 仅用于确认概念边界，未做完整审查 |

远端 CNS 的定义见 [CNS 准备与发送复用](CNS_PREPARATION_20261110.md:3)。本地托管连接服务的说明见 [托管连接服务](CONNECTION_SERVICE.md:3)。本报告中的远端资源回收和诊断结论，不直接套用于本地服务的 SQLite 事件记录、心跳及重启机制。

### 2.2 主要流程

```text
节点登记 / 后台预热 / 新会话准备
    → 校验 SSH 身份与实际执行身份
    → 校验或部署内容寻址组件
    → 建立并验证控制连接 hello
    → 发布服务器安装清单
    → CNS ready
    → 为具体会话验证租约、组件及启动条件
    → 启动或恢复持久 worker
    → 按日志游标观察输出，通过原租约提交控制请求
```

正常准备入口是 [ConversationRuntimes.prepareCns](../packages/coordinator/src/conversation-runtimes.ts:704)。关键顺序是组件准备、控制握手、清单发布，随后发布 ready。

恢复已有 worker 使用不同的责任边界：继续依赖原 worker、lease 和游标；安装清单补写不应阻塞恢复观察。这一差异已经体现在 [backfillCnsInstallation](../packages/coordinator/src/conversation-runtimes.ts:669) 及相应集成测试中。

### 2.3 主要源码职责

| 区域 | 文件 | 职责 |
| --- | --- | --- |
| 共享准备 | [cns-preparation.ts](../packages/coordinator/src/cns-preparation.ts:4) | 合并同一节点准备任务，隔离等待者取消，失效旧结果 |
| 组件部署 | [remote-runtime-bundles.ts](../packages/coordinator/src/remote-runtime-bundles.ts:73) | 组件哈希、文件缓存、压缩上传、原子发布和修复 |
| 版本身份 | [runtime-bundle-version.ts](../packages/coordinator/src/runtime-bundle-version.ts:19) | 区分 worker 复用、控制服务代码和完整准备版本 |
| 安装清单 | [cns-installation-manifest.ts](../packages/coordinator/src/cns-installation-manifest.ts:20) | 安装身份、合法路径、组件摘要及清单发布 |
| 重新发现 | [onboarding-cns-runtime.ts](../packages/coordinator/src/onboarding-cns-runtime.ts:46) | 校验已存在安装及其组件目录 |
| 控制客户端 | [remote-control-client.ts](../packages/coordinator/src/remote-control-client.ts:77) | 共享握手、RPC、订阅、结果不确定性和取消 |
| 会话接入 | [remote-controlled-runtime.ts](../packages/coordinator/src/remote-controlled-runtime.ts:112) | 启动、观察、工具转发及重连衔接 |
| 远端服务 | [remote-control-service.ts](../packages/agent-host/src/remote-control-service.ts:17) | 固定控制方法、连接调度、会话目录锁及订阅 |
| 远端执行 | [remote-control-runtime.ts](../packages/agent-host/src/remote-control-runtime.ts:44) | 租约校验、启动、暂存、提交和停止 |
| 持久日志 | [durable-runtime.ts](../packages/agent-host/src/durable-runtime.ts:44) | 命令认领、持久事件、进程归属和日志游标 |

## 3. 值得保留的设计

### 3.1 控制连接与实际执行生命周期分离

控制客户端关闭主要释放观察和传输资源，不直接等同于停止远端 worker。远端控制 daemon 的退出也不负责无条件终止所有会话。

这使桌面退出、SSH 短暂中断和观察通道重建能够与真实任务执行分开处理。优化连接调度或回收策略时，应保留这一点。

参考：[客户端关闭](../packages/coordinator/src/remote-control-client.ts:417)、[服务关闭](../packages/agent-host/src/remote-control-service.ts:164)。

### 3.2 请求结果不明时不自动重放

客户端区分 `not_sent`、`unknown` 和 `rejected`。发送启动或提交请求后丢失回执，不会仅凭“没收到成功响应”再次执行同一修改请求。

这比简单重试更符合带副作用的 Agent 任务。R2 的修复尤其不能通过“断线后自动重放所有挂起请求”完成。

参考：[请求结果分类](../packages/coordinator/src/remote-control-client.ts:17)、[启动结果不确定时的处理](../packages/coordinator/src/remote-controlled-runtime.ts:141)。

### 3.3 组件版本与运行实例版本分离

完整准备身份、控制服务代码哈希和 worker 复用身份是不同概念。元数据或控制服务变化，不必直接淘汰健康的原会话进程。

这给安全升级提供了基础。后续应在此基础上补齐旧版本引用和退休条件。

参考：[RuntimeBundleVersion](../packages/coordinator/src/runtime-bundle-version.ts:19)。

### 3.4 准备任务共享，同时隔离取消

多个调用方可以共享同一次准备；一个等待者取消时，不会取消仍有其他等待者的任务。复用结果还检查当前连接、节点身份和服务 epoch，而不单独依赖磁盘中的旧 ready 状态。

参考：[共享准备](../packages/coordinator/src/cns-preparation.ts:6)、[准备结果有效性](../packages/coordinator/src/conversation-runtimes.ts:689)。

### 3.5 权限与完整性校验有具体作用

代码中的组件哈希、执行身份、私有路径、租约和进程归属校验，分别承担防止错误执行身份、组件被替换、旧会话误操作新会话等责任。

本报告建议统一校验规则、改善调度与诊断，不建议以减少代码量或提升速度为由直接删除这些校验。

## 4. 详细发现

### R1：修复目录与安装清单的路径规则不一致

**性质：已确认的跨模块兼容缺陷。建议优先修复。**

#### 4.1.1 触发条件

目标版本的标准组件目录已经存在，但其中组件损坏，或被更强的控制服务校验拒绝。部署流程为避免覆盖旧目录，生成带随机后缀的备用修复目录：

```text
<root>/runtime-bundles/<bundle_version>-repair-<UUID>
```

这是部署模块主动生成、控制服务主动支持的目录格式。

#### 4.1.2 代码证据

| 环节 | 现有行为 | 位置 |
| --- | --- | --- |
| 部署与修复 | 生成 `destination + '-repair-' + nonce`，并允许返回该目录 | [remote-runtime-bundles.ts](../packages/coordinator/src/remote-runtime-bundles.ts:248) |
| 控制服务验证 | 目录正则明确允许合法 `-repair-UUID` 后缀 | [remote-control-bundles.ts](../packages/agent-host/src/remote-control-bundles.ts:10) |
| 清单 schema | 只允许根目录或精确的 `root/runtime-bundles/bundle_version` | [cns-installation-manifest.ts](../packages/coordinator/src/cns-installation-manifest.ts:38) |
| Windows 发布程序 | 对组件目录使用同样的精确路径限制 | [cns-installation-manifest.ts](../packages/coordinator/src/cns-installation-manifest.ts:107) |
| Linux 发布程序 | 对组件目录使用同样的精确路径限制 | [cns-installation-manifest.ts](../packages/coordinator/src/cns-installation-manifest.ts:162) |
| 已有安装检查 | 带清单检查要求标准目录；无清单扫描仅选择纯哈希目录 | [onboarding-cns-runtime.ts](../packages/coordinator/src/onboarding-cns-runtime.ts:61) |
| 正常准备 | 控制握手后等待清单发布，成功后才发布 ready | [conversation-runtimes.ts](../packages/coordinator/src/conversation-runtimes.ts:725) |

#### 4.1.3 影响链路

```text
发现组件损坏
    → 创建并验证 repair 目录
    → 成功建立控制连接
    → 发布安装清单时拒绝 repair 路径
    → 正常准备失败，不能发布 ready
```

清单发布程序中的拒绝可表现为 `CNS_MANIFEST_IDENTITY_CHANGED`。即使仅修改发布程序，清单 schema 和重新发现逻辑仍需同步，否则可能出现当前连接可用、重新登记却无法识别的后续问题。

这里的失败结论针对正常 CNS 准备路径，不意味着原本已经运行的 worker 会因此被停止。已有 worker 的恢复补写路径有独立的失败处理。

#### 4.1.4 本轮复现结果

调用实际 `cnsInstallationSchema.safeParse`，构造相同身份、组件摘要和版本，仅改变组件目录：

```json
{
  "standard_bundle_accepted": true,
  "repair_bundle_accepted": false,
  "issues": [
    {
      "path": ["bundle_directory"],
      "message": "Component directory is outside this installation."
    }
  ]
}
```

实际执行验证了 schema 拒绝；发布程序与准备失败的衔接来自源码核对。本轮没有在真实服务器上损坏组件来复现整条链路。

#### 4.1.5 建议修复边界

统一部署、控制验证、清单发布、schema 和重新发现对组件目录的规则：

- 保留对平铺安装和标准哈希目录的兼容。
- 接受版本哈希一致、UUID 格式合法、位于预期父目录下的修复目录。
- 保留实际路径、属主、权限、符号链接与组件哈希校验。
- 以实际已验证的组件目录发布清单，不将修复目录伪装成标准目录。
- 优先复用已有规则或提取小型共享校验，不增加通用部署框架。

**验收重点：**“损坏 → 修复 → 控制校验 → 清单发布 → ready → 清空本地发现历史后重新识别”完整通过；相似但非法的后缀、错误版本和越界路径仍被拒绝。

### R2：共享连接的累计请求集合触顶后直接关闭连接

**性质：已确认的长期运行缺陷。建议优先修复。**

#### 4.2.1 现有行为

服务端为每条 socket 创建 `requests` 集合，用于记录已经出现过的请求 ID。每次接收新请求前执行：

```typescript
if (requests.has(id)) throw controlError('IDEMPOTENCY_CONFLICT');
if (requests.size >= 65536) throw controlError('BUSY');
requests.add(id);
```

请求完成后，该集合没有删除或退休对应 ID。它限制的是整条连接生命周期内的累计请求数，而不是并发请求数。日志事件与普通心跳事件不计入这个集合。

上述异常发生在方法级 `try/catch` 之前，随后被连接级 Promise 链捕获并执行 `socket.destroy()`。

参考：[累计请求限制](../packages/agent-host/src/remote-control-service.ts:69)、[连接级异常处理](../packages/agent-host/src/remote-control-service.ts:132)。

#### 4.2.2 本轮复现结果

加载实际服务处理源码，去除模块导入并擦除 TypeScript 类型，使用内存 socket、文件系统和定时器替身，发送不同 ID 的 `hello` 请求：

```json
{
  "successful_requests": 65536,
  "next_request_closed_shared_connection": true,
  "source": "actual handler with in-memory filesystem/socket fixtures"
}
```

验证覆盖实际计数、分支、错误传播与连接关闭控制流。它不覆盖真实 SSH 传输、Windows 管道、进程权限或长时间线上运行。

#### 4.2.3 用户可见影响

一条控制连接由多个会话共享。触顶时，这条连接上的观察订阅会一起中断，需要重新连接和按各自游标恢复。

- 远端 worker 不会仅因这条连接关闭而自动终止。
- 不应将观察中断等同于任务执行失败。
- 挂起的请求可能进入结果未知状态，不能直接重放修改。
- 是否频繁触发取决于实际 RPC 使用量，本轮没有测量生产环境触发频率。

#### 4.2.4 建议修复边界

先明确三个层次的责任：

| 数据 | 应承担的责任 |
| --- | --- |
| 进行中的请求 ID | 防止同一连接内重复提交或响应混淆 |
| 已完成协议请求的历史 | 按明确的协议规则保留或通过连接轮换结束其生命周期 |
| 命令认领、租约及持久回执 | 防止真实任务和副作用被重复执行 |

可选择建立明确的有界请求生命周期，或在预算接近上限时安全地排空并轮换连接。不能直接删除历史集合后宣称仍具备原有去重语义，也不能仅增大上限。

**验收重点：**超过原有请求预算后，客户端行为明确且可恢复；多个会话的游标连续；重复请求处理符合契约；未知结果的启动和提交不会被重放。若采用连接轮换，应测试轮换期间的暂存、提交、订阅和取消。

### R3：共享控制连接中的请求串行调度扩大了延迟影响范围

**性质：已确认的结构性耦合；性能影响尚待真实负载测量。**

#### 4.3.1 现有行为

同一 socket 的解码帧加入同一条 Promise 链。`verify_bundle`、启动检查等操作会等待异步处理完成，随后才执行队列中的下一项。

同一连接上的另一个 runtime 即使没有共享该会话的目录锁，也可能等待前一个请求结束。这是连接级顺序与会话级互斥叠加产生的影响。

参考：[verify_bundle 与启动处理](../packages/agent-host/src/remote-control-service.ts:76)、[串行调度](../packages/agent-host/src/remote-control-service.ts:132)。

#### 4.3.2 具体场景

会话 A 正在执行较慢的组件校验或启动前检查；会话 B 同时请求停止或发送其他控制操作。B 的请求需要等待同一 socket 中 A 的处理完成。

这不意味着所有日志心跳都会被同样阻塞：日志订阅具有独立的异步发送流程。不能把控制请求排队直接表述为整个 daemon 停止工作。

现有 `request_idle_stop` 已经将等待决定的过程从连接级串行等待中移出，说明代码中已有可参考的局部处理方式。见 [空闲停止处理](../packages/agent-host/src/remote-control-service.ts:107)。

#### 4.3.3 优化建议

先利用已有 `queue_ms`、`server_ms` 和客户端耗时，判断排队是否构成主要延迟。

需要改进时，以 runtime 为边界保持写操作顺序和租约检查，对不同 runtime 的独立操作引入有界并发；为停止等控制请求保留及时响应的路径。涉及同一目录的暂存、提交和启动仍需保持正确的互斥关系。

不建议直接将所有处理改为无界 `Promise.all`，也不建议为了避免排队删除组件完整性验证。

**验收重点：**人为延迟 A 的校验或启动检查，确认 B 的独立控制请求不会被不必要地等待；同时验证同一 runtime 的启动、暂存和提交不会竞态。

### R4：资源保留策略较完整，资源退休策略仍需补齐

**性质：生命周期设计改善项；本轮未测量实际资源积累量。**

#### 4.4.1 已确认的事实

1. 组件部署使用内容寻址目录和文件缓存，保留历史版本。现有文档明确写明未实现历史包自动回收或自动回滚，见 [准备设计说明](CNS_PREPARATION_20261110.md:3)。
2. 控制客户端以节点、节点运行身份、控制脚本路径和控制版本作为缓存键。新的组件目录可能生成新的缓存条目，即使控制代码哈希没有变化。见 [客户端缓存](../packages/coordinator/src/remote-controlled-runtime.ts:66)。
3. 缓存中已有按节点或整体关闭的方法，主要调用位于节点关闭和运行时整体关闭路径。单个会话关闭不会自动移除所有旧版本控制连接。见 [关闭节点及运行时](../packages/coordinator/src/conversation-runtimes.ts:2898)。
4. 远端 daemon 的默认空闲退出条件要求没有连接、没有目录锁且空闲超过约五分钟。仍然连接但已无实际使用者的客户端会阻止这一条件成立。见 [空闲退出](../packages/agent-host/src/remote-control-service.ts:171)。

#### 4.4.2 影响条件

在持续升级、节点长时间保持连接的使用方式下，旧版本客户端条目、SSH 代理通道、控制实例或历史组件可能持续保留。

这里不能把所有旧版本资源都称为泄漏：活动会话或尚需恢复的会话可能确实依赖它们。问题在于缺少更明确的“仍需保留”和“可以退休”的区分。

#### 4.4.3 优化建议

分两步实施：

- **连接和实例：**记录实际使用者或最后使用状态，确认没有活动订阅、暂存请求、运行中操作及恢复依赖后，释放旧客户端；保留当前准备需要的连接。
- **组件磁盘资源：**先提供版本清单、占用量、使用引用和可清理候选，再按明确保留策略回收。清理必须保护活动 worker 和可恢复会话依赖的版本。

没有足够使用引用时，先报告可清理候选比直接按时间删除更合适。回收机制应优先复用已有会话记录和版本身份。

**验收重点：**多次升级后，仅保留需要的连接和组件；旧会话仍可继续观察及恢复；正在准备、正在启动或被持久记录引用的版本不会误删。

### R5：错误信息经过保护，但运行期归因仍不充分

**性质：可观测性改善项；不等于系统完全没有诊断机制。**

#### 4.5.1 已有能力与不足

已有能力包括控制请求耗时、固定原因码，以及代理和 daemon 启动阶段的诊断回执。客户端还验证服务身份、版本和 epoch。

不足主要集中在运行期：

- 服务端只透传安全代码白名单中的错误，其他异常归为 `RUNTIME_CONTROL_FAILED`，消息统一为拒绝请求。
- 常规 detached daemon 启动配置将 stdin、stdout、stderr 设为 `ignore`，IPC 用于启动确认；启动成功后，并没有因此获得持续运行日志。
- 本轮检查的主代码中可以看到 `onControlTiming` 回调，但没有确认它已形成完整的产品级历史汇总和诊断展示，不能据此声称已有完善的现场排障闭环。

参考：[错误映射](../packages/agent-host/src/remote-control-service.ts:14)、[daemon 启动](../packages/agent-host/src/remote-control-runner.ts:25)、[控制计时回调](../packages/coordinator/src/conversation-runtimes.ts:527)。

#### 4.5.2 实际影响

磁盘写满、权限不足、文件读写失败等不同原因，如果都折叠到相似的公共错误，使用者只能看到准备或控制失败，开发者也难以区分故障阶段。

脱敏是必要的，但不需要因此放弃所有可操作的诊断事实。

#### 4.5.3 优化建议

利用现有事件与计时结构，保留有容量限制的诊断记录，至少能关联：

- 请求 ID、方法和失败阶段；
- 经过白名单映射的稳定错误码；
- 服务 epoch、目标版本与运行版本；
- 客户端耗时、服务端排队和处理耗时；
- 是否已发送、明确拒绝或结果未知。

继续避免记录原始凭据、用户提示、敏感环境变量和未筛选的错误内容。优先补足常见失败原因及关联标识，暂不需要引入完整外部监控平台。

**验收重点：**在隔离夹具中分别模拟权限拒绝、磁盘空间不足、组件变化和连接丢失，确认诊断能够区分原因，同时不泄露测试用秘密值。

## 5. 测试覆盖与实际验证

### 5.1 本轮实际执行的既有测试

执行目录为 `D:/PythonCode/Agent/work`。命令如下：

```powershell
node --test --test-concurrency=1 --test-reporter=spec tests/cns-preparation.test.ts tests/cns-installation-manifest.test.ts tests/cns-manifest-integration.test.ts tests/remote-runtime-bundles.test.ts tests/remote-control-client.test.ts tests/remote-control-readiness.test.ts
```

结果：

```text
tests       80
pass        80
fail         0
cancelled    0
skipped      0
todo         0
duration_ms 4091.7108
```

该耗时是一次本地测试运行的总耗时，不是 CNS 启动速度或真实网络性能指标。

| 测试文件 | 本轮验证的主要内容 |
| --- | --- |
| [cns-preparation.test.ts](../tests/cns-preparation.test.ts) | 准备共享、独立取消、版本失效、元数据更新不改变 worker/控制复用身份 |
| [cns-installation-manifest.test.ts](../tests/cns-installation-manifest.test.ts) | 清单发布、原子替换、执行身份、路径边界、已有清单修复及 Windows 发布参数 |
| [cns-manifest-integration.test.ts](../tests/cns-manifest-integration.test.ts) | 清单发布与 ready 的顺序、共享发布、恢复补写不阻塞事件交付 |
| [remote-runtime-bundles.test.ts](../tests/remote-runtime-bundles.test.ts) | 压缩上传、组件缓存、修复、并发发布、取消及权限边界 |
| [remote-control-client.test.ts](../tests/remote-control-client.test.ts) | 共享握手、未知结果不重放、暂存传输、取消和订阅隔离 |
| [remote-control-readiness.test.ts](../tests/remote-control-readiness.test.ts) | 控制 hello、执行 UID、节点身份变化、Windows 连接路径和登记移交 |

这些测试主要使用隔离夹具及替身，不等同于两台真实服务器或真实模型联调验收。

### 5.2 为什么全部通过仍然存在 R1、R2

**R1 的缺口是流程组合。** 组件修复测试确认 repair 目录生成并通过组件校验；清单集成测试使用标准目录，确认发布完成后才 ready。两组测试分别正确，并未覆盖 repair 目录作为真实结果进入清单发布和重新发现的路径。

**R2 的缺口是连接寿命。** 已执行的客户端与准备测试验证握手、取消、未知结果和短期请求流程，没有在同一条服务连接上累计发送超过 65,536 个请求。

建议新增的测试应瞄准这两个明确边界，而不是仅复制实现中的条件分支。

### 5.3 两项针对性复现

| 复现 | 执行方式 | 已证明 | 未证明 |
| --- | --- | --- | --- |
| R1 | 调用实际清单 schema，改变合法组件目录后缀 | 标准目录接受，repair 目录拒绝 | 真实远端部署的完整故障过程 |
| R2 | 实际服务处理源码 + 内存 socket/文件系统替身 | 65,536 次成功响应后，下个请求关闭连接 | 生产触发频率、真实 SSH 下所有会话的恢复耗时 |

复现脚本与结果均来自本次会话工具输出；没有另行声称存在未生成的日志文件。本报告附录保留可再次执行的方法。

### 5.4 本轮没有执行的工作

- 没有修改 CNS 业务代码或测试源码。
- 没有连接真实服务器、进行线上故障注入、读取用户会话内容或调用模型。
- 没有运行全仓库测试、`npm run check` 或桌面/远端构建；本轮是评估与文档交付。
- 没有验证运行中的桌面和远端服务是否正好加载了本次检查的源码版本。
- 没有测量多会话高负载、慢磁盘、长期在线后的内存和磁盘占用。

仓库文档中的历史实测结果属于当时版本的证据，不计入本次 80 项测试或两项复现。

## 6. 建议的实施顺序与验收边界

| 顺序 | 工作 | 完成标准 |
| --- | --- | --- |
| 1 | 修复 R1 路径规则偏差 | 部署、控制校验、Linux/Windows 清单发布和发现规则一致；完整修复链路通过 |
| 2 | 修复 R2 累计请求生命周期 | 超过旧上限后的行为明确；观察可恢复；提交不重放；幂等语义保持 |
| 3 | 把现有诊断事实连接起来 | 一次失败能关联阶段、错误码、请求和服务实例；敏感值不进入记录 |
| 4 | 测量并按需改善 R3 | 独立会话的慢操作不会造成不必要的控制等待；同一 runtime 保序 |
| 5 | 完善 R4 退休与回收 | 活动及可恢复版本受保护；无引用资源能按策略释放；可解释保留原因 |

后续修复应遵循项目现有验证入口，运行 `npm run check` 和受影响测试。若修改远端服务与 Host，需要分别构建对应远端组件与桌面 Host；若修改前端展示，还需构建工作台并验证可见行为。

交付时应分别报告“源码已修复”“构建已完成”“运行中的应用已加载”和“真实功能已验收”，不能互相替代。任何线上验收都应保留现有任务、租约、日志游标及未知结果不重放的保证。

## 7. 本轮不建议直接推进的改动

- 为了消除校验耗时，删除组件哈希、执行身份或租约验证。
- 在断线后自动重放所有未收到响应的启动或提交请求。
- 未识别活动引用就按日期删除历史 bundle、日志或运行目录。
- 把所有控制方法改成无界并发。
- 仅因为源码文件较长就进行大规模拆分，或增加没有明确消费者的抽象层。
- 未测量就宣称同步持久化是主要瓶颈并削弱落盘保证。

例如 [DurableRuntimeJournal.append](../packages/agent-host/src/durable-runtime.ts:72) 对事件执行同步持久化，确实是未来性能测量的候选点，但它承担游标和可恢复数据的一致性责任。本轮没有性能证据支持直接改变该策略，因此不将它列为已确认缺陷。

## 附录 A：相关设计文档

- [CNS 注册、准备与发送复用](CNS_PREPARATION_20261110.md)
- [CNS 服务器安装清单与无本地历史登记](CNS_INSTALLATION_MANIFEST_20261113.md)
- [云端控制服务](CLOUD_CONTROL_SERVICE.md)
- [持久会话运行时](PERSISTENT_CONVERSATION_RUNTIMES.md)
- [本地托管连接服务](CONNECTION_SERVICE.md)

文档记录了各自日期的实现和验收边界。遇到文档快照与当前源码不同，应分别记录，不能把历史描述直接当作当前运行事实。

## 附录 B：R1 的最小复现

以下命令在 PowerShell 中运行。只构造内存对象并调用 schema，不创建安装、修改组件或连接服务器。

先进入源码目录：

```powershell
Set-Location 'D:\PythonCode\Agent\work'
```

执行：

```powershell
@'
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {cnsInstallationSchema} from './packages/coordinator/src/cns-installation-manifest.ts';
import {RUNTIME_BUNDLE_FILES} from './packages/coordinator/src/runtime-bundle-files.ts';

const sha = value => createHash('sha256').update(value).digest('hex');
const root = '/srv/cns', home = '/home/dev', user = 'dev';
const files = Object.fromEntries([...RUNTIME_BUNDLE_FILES].sort().map(name =>
  [name, {sha256: sha(name), size: 1}]));
const version = sha(JSON.stringify(Object.fromEntries(
  Object.entries(files).map(([name, file]) => [name, file.sha256]))));
const manifest = {
  product: 'crossnode-cns', schema_version: 1, state: 'ready',
  installation_id: sha(home + '\0' + user + '\0' + root),
  root, execution_user: user, home, remote_node: '/usr/bin/node',
  node_sha256: sha('node'), node_version: 'v24.0.0',
  runtime_directory: root + '/runtime-' + user,
  bundle_directory: root + '/runtime-bundles/' + version,
  bundle_version: version, files,
};
const standard = cnsInstallationSchema.safeParse(manifest);
assert.equal(standard.success, true);
const repaired = cnsInstallationSchema.safeParse({
  ...manifest,
  bundle_directory: manifest.bundle_directory +
    '-repair-12345678-abcd-4000-a000-123456789abc',
});
assert.equal(repaired.success, false);
console.log(JSON.stringify({
  standard_bundle_accepted: standard.success,
  repair_bundle_accepted: repaired.success,
  issues: repaired.error.issues.map(({path, message}) => ({path, message})),
}, null, 2));
'@ | node --input-type=module
```

上述断言描述排查时的缺陷状态。修复后，应将正式回归测试改为要求合法 repair 目录通过，而不是继续保留“必须拒绝”的断言。

## 附录 C：R2 的内存复现

以下脚本读取实际服务源码，并将平台 I/O 替换为内存对象。它不监听真实端口、不启动 daemon 或 worker、不写入实际服务状态。

它只验证请求集合和异常传播导致的连接关闭，不模拟完整网络协议环境。`stripTypeScriptTypes` 在所用 Node 版本上可能输出实验性功能提示。

在上述源码目录执行：

```powershell
@'
import fs from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import assert from 'node:assert/strict';
import {
  encodeControlFrame, ControlFrameDecoder, controlProtocolVersion,
} from './packages/agent-host/src/remote-control-protocol.ts';

let handler;
const server = new EventEmitter();
server.listening = false;
server.listen = (_path, ready) => { server.listening = true; ready(); };
server.close = ready => { server.listening = false; ready(); };
const fakeFs = {
  openSync: () => 1,
  writeFileSync() {}, fsyncSync() {}, closeSync() {},
  linkSync() {}, unlinkSync() {}, chmodSync() {},
  readFileSync: () => JSON.stringify({epoch: 'e'.repeat(32)}),
};
const source = fs.readFileSync(
  './packages/agent-host/src/remote-control-service.ts', 'utf8',
).replace(/^import .*;\r?\n/gm, '')
 .replace(/^export \{[^\n]*\r?\n/gm, '')
 .replaceAll('export ', '');
const sandbox = {
  fs: fakeFs,
  path: {join: (...parts) => parts.join('/')},
  net: {createServer: callback => { handler = callback; return server; }},
  randomBytes: () => Buffer.alloc(16, 0xee),
  ControlFrameDecoder, encodeControlFrame, controlProtocolVersion,
  RemoteControlRuntime: class {},
  controlError: code => Object.assign(Error(code), {code}),
  remoteControlPaths: () => ({
    directory: 'fixture', owner: 'owner', socket: 'fixture-socket',
  }),
  ensureControlDirectory() {},
  currentControlIdentity: () => ({uid: 1}),
  controlOwnerAlive: () => true,
  process: {platform: 'linux'},
  performance, Buffer,
  setInterval: () => ({unref() {}}),
  clearInterval() {},
};
vm.createContext(sandbox);
vm.runInContext(stripTypeScriptTypes(source) +
  '\nglobalThis.startService = startRemoteControlService;', sandbox);
const service = await sandbox.startService({
  root: '/fixture', version: 'a'.repeat(64),
  binding: 'sha256:' + 'b'.repeat(64),
});
try {
  const socket = new EventEmitter();
  const replies = new ControlFrameDecoder();
  let count = 0;
  socket.destroyed = false;
  socket.setNoDelay = () => {};
  socket.pause = () => {};
  socket.resume = () => {};
  socket.write = (bytes, callback) => {
    count += replies.push(bytes).length;
    callback();
  };
  socket.destroy = () => {
    socket.destroyed = true;
    socket.emit('close');
  };
  handler(socket);
  for (let i = 0; i < 65537; i++) {
    socket.emit('data', encodeControlFrame({
      type: 'request', id: 'r' + i, method: 'hello', params: {},
    }));
    await new Promise(resolve => setImmediate(resolve));
    if (socket.destroyed) break;
  }
  assert.equal(count, 65536);
  assert.equal(socket.destroyed, true);
  console.log(JSON.stringify({
    successful_requests: count,
    next_request_closed_shared_connection: socket.destroyed,
    source: 'actual handler with in-memory filesystem/socket fixtures',
  }, null, 2));
} finally {
  await service.close();
}
'@ | node --input-type=module
```

该脚本针对报告时的源码布局进行模块导入替换，适合复核当前发现，不应直接替代正式回归测试。后续修复应在项目测试夹具中建立稳定的连接寿命测试，并继续验证幂等与恢复保证。
