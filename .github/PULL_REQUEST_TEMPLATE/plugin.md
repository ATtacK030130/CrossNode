---
name: Submit a Crossnode Plugin
about: Submit a new plugin or update an existing plugin in plugins/
title: 'plugin: <plugin-id> - <short summary>'
labels: ['plugin']
---

## 插件信息 / Plugin Info

- **Plugin ID**：`<plugin-id>`
- **名称 / Name**：
- **版本 / Version**：
- **一句话简介 / Summary**：

## 变更范围 / Scope

- [ ] 仅修改了 `plugins/<plugin-id>/`、自动生成的 `plugins/index.json` 与 `plugins/README.md`
- [ ] 已包含专门的市场介绍文件 `plugins/<plugin-id>/PREVIEW.md`
- [ ] 已提供卡片封面图（推荐 16:9，已在 `plugin.json` 的 `cover` 或 `screenshots` 中声明）
- [ ] 已运行 `npm run plugins:index` 和 `npm run plugins:check` 且全部通过
- [ ] 已在本地 Crossnode 实际安装并验证过（包括启用、重载、停用）

## 行为说明 / Behavior Notes

请简述插件访问了哪些本地文件、外部网络或 Crossnode 接口，方便审核：

- 访问的 Crossnode RPC / 事件：
- 访问的外部网络（如有）：
- 读写的本地文件或启动的子进程（如有）：
