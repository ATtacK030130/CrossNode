# DeepSeek 浏览器与命令被历史操作阻塞

2026-11-13，源码 D:/PythonCode/Agent/work。此问题由用户实际会话截图和本机只读数据库核查定位。

## 原因

一条旧的公网 browser_navigate 在先前Host退出后被记为unknown。浏览器创建记录明确为同项目public_web、原始origin为公网，且没有本地服务、文件预览或命令绑定；没有文件修改证据。旧Store将导航的不确定结果视为整个workspace的未知修改，后续另一个DeepSeek会话的commands_exec和browser_open因此在执行前被拒绝。

截图中模型已成功发现browser_tabs和browser_open，并说明项目被挂起操作锁住。并非工具目录缺浏览器或MCP握手失败；缺口是Host隔离范围过宽，以及返回值没有说明本次未执行、没有给出阻塞源。过去的SDK隔离验收不能代替该跨会话实际场景。

## 修复

- Store通过Coordinator提供的可信创建记录识别公网导航；origin/navigation_mode在创建后不变，mutable last_url/status不作范围证明。
- 只有同项目public_web、无服务/本地预览绑定、目标公网、无文件修改且无清理未确认标记的导航未知结果，缩小到原browser和URL。原unknown及reconciliation均不改，未声称浏览器资源或导航业务结果已经核实。
- 同原browser的导航/交互，以及任何browser重新导航同一未知URL仍需核对；独立命令、新公网网址、无关项目操作不再因此全局阻塞。无可信元数据、本地页面、未知命令/MCP和文件变化仍沿原规则处理。
- workspace_info.recovery提供最小阻塞摘要及readable。跨会话不泄露原请求、输出、凭据，也不扩大operations_get的现有权限。
- 执行前拒绝明确executed:false和phase:workspace_preflight，错误显示“项目状态待核实 · 本次未执行”或“项目暂忙 · 本次未执行”。不计入实际运行命令，不隐藏失败。
- 模型工具说明和DSH上下文指出：先查workspace_info，再按可读性查原操作；当前events_list不能发现所有历史grant阻塞，STATE_UNKNOWN不代表浏览器缺失。

## 验证和生效范围

- 73项相关回归通过，覆盖DSH原生query/状态/审批、旧权限、错误投影与浏览器；日志 `.scratch/dsh-browser-fence-regression.log`。
- 最后同URL另一browser绕过检查及真实Task Browser组合22项通过，包含同浏览器/网址不重试、独立commands_start/commands_exec成功；日志 `.scratch/dsh-browser-fence-final-tests.log`。两集合有重叠，不累加不同用例数。
- TypeScript检查通过。模型指引和错误展示独立35项通过，相关lint无错误/告警。
- 对用户实际数据库使用production Store/Browsers/TaskBrowsers只读方法核对：修复前全局阻塞1条，修复后全局阻塞0条；原导航仍unknown，同browser与URL仍受保护。没有写生产数据库、重放命令/导航或向模型发送测试消息。私有证据 `.scratch/dsh-browser-fence-20261113/production-readonly-observation.json`。
- 前端、远端组件及Host已构建。2026-11-13 14:44（Asia/Shanghai）桌面release构建通过（1m34s），旧程序运行中，新程序已保存为pending更新；构建日志 `.scratch/dsh-browser-fence-desktop-build.log`。桌面操作被用户按Escape停止，未关闭或重启正在运行的Crossnode，因此当前旧Host不会热加载源码，需正常退出后通过原快捷方式重开生效。

此修复不代表所有DeepSeek故障已消失，尤其不能把历史未知结果伪成成功；它解决此次截图中已定位的共享项目阻塞路径。
