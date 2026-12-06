# Fable 额度归一与额外付费用量

日期：2026-11-11。修复同一 Fable 周额度以 Fable、Overage 两行同时显示的问题。

## 标识与兼容

已核实两路输入：原生事件中的旧 `seven_day_overage_included`，以及额度目录 `limits[]` 的明确 Fable 模型周额度。它们归一为 `seven_day_fable`。只接受纯 Fable 模型族范围；包含产品 surface、其他 scope 属性或另一个模型 ID 的窗口不按 Fable 合并。

旧版本已保存的三个明确 Fable scope 哈希 ID 亦可在读取时归一。该兼容表来自既有 canonical scope 算法，不按百分比、重置时间或笼统展示名称猜测。同一桶两种表示冲突时优先结构化表示；其他模型/产品范围即使数值和重置时间完全相同，仍单独保留。

归一覆盖采集、Host 额度源缓存、历史会话 dashboard 和前端保留快照。旧缓存无需等新模型回合才消除重复，也不批量改写生产会话。额度源/账号身份隔离以及暂时失败保留读数的规则继续生效。

实现入口：`packages/contracts/src/claude-quota.ts`；采集在 `quota-native.ts`、`dashboard-claude.ts`，缓存处理在 `dashboard-quota.ts`、`dashboard.ts` 与 `lib-dashboard-reading.ts`。

## 真正的额外付费用量

`extra_usage` 与原生付费 `overage` 统一为独立支出窗口，绝不与 `seven_day_overage_included` 混为一项。新结构增加可选 `used`（主币单位）和 `enabled`，沿用 `limit` 表示月度支出上限。

- 明确 USD/CNY 时按最小货币单位换算，显示已用金额和月上限。
- `monthly_limit:null` 显示月上限未提供，不推断为无限；零上限明确显示 0，不当作缺失。
- `enabled:false` 显示未启用，不把它当可用额度主指标。
- 币种缺失或未支持时仅显示可验证百分比，不假设美元或伪造金额。
- 支出窗口与普通账户余额的展示分开，也不冠以“每周额度”。同一支出的旧百分比与新金额表示共存时，新金额表示优先。

依据为固定 Agent SDK 0.3.312 的 `SDKUsageReport.rate_limits.extra_usage`/`SDKControlGetUsageResponse` 公共声明，以及当前目标原生事件和账户目录观测。`resetsAt` 仍表示额度周期重置，不是重置卡。没有接入重置卡或消费操作。参考[官方 usage credits 说明](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans)。

## 验证

16 个相关测试文件共 185 项：184 通过、0 失败、1 项真实 DSH 运行环境验收条件跳过。包含数值不同的同桶合并、数值相同的独立范围保留、旧缓存重开、零读数、显式空/零上限、币种、禁用、真实浏览器面板、限流保留、账号隔离、权限、持久会话及恢复。类型检查与生成契约通过。

对生产缓存进行了只读投影：两份包含旧重复行的缓存均由 4 行变为 3 行，Fable 恰好一行，原百分比保持；未获取账号凭据、调用模型或重放用户任务。证据：`.scratch/claude-quota-identity-20261111/cache-projection.json`。

回归与构建日志在 `.scratch/claude-quota-identity-20261111/`。前端、Host、CNS 均需加载本轮产物才构成实际运行更新；不把源码或构建通过当作生产界面已验收。
