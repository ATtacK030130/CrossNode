/** Shipped as docs/PLUGINS.md and as the README of every new plugin, so an Agent working in that folder has the whole API. */
export const pluginGuide = `# Crossnode 插件

插件就是跑在 Crossnode 里的代码，Crossnode 自己能做的事它都能做：加页面、加面板、加输入框按钮和命令、改样式、调任意接口、在后台跑任务、读写文件、启动进程。没有权限分级，也没有沙箱，所以只装你信得过的插件。

## 目录

\`\`\`text
my-plugin/
  plugin.json   必需
  client.js     可选，跑在界面里（ES 模块）
  client.css    可选，直接加到界面上
  host.mjs      可选，跑在 Crossnode 后台进程里（Node 24，ES 模块）
\`\`\`

\`plugin.json\`：

\`\`\`json
{ "id": "my-plugin", "name": "我的插件", "version": "1.0.0", "description": "一句话说明" }
\`\`\`

- \`id\` 只能用小写字母、数字、\`-\` 和 \`_\`。
- 文件不叫默认名字时，用 \`client\`、\`style\`、\`host\` 指定相对路径，例如 \`"client": "dist/index.js"\`。
- Crossnode 不替插件执行 \`npm install\` 或构建。用到第三方包时，把打包好的文件一起提交。

## 安装和调试

点左下角“设置”，再选“插件”：
- 在“插件市场”标签里可以直接浏览封面大图、阅读各插件的 \`PREVIEW.md\` 介绍并一键安装或更新，也支持切换自定义市场源。
- 在“已安装”标签里可以填 Git 地址、GitHub 的 \`owner/repo\`（可带子目录如 \`owner/repo/plugins/my-plugin\`、\`#分支或标签\`，或直接粘贴 GitHub 文件夹链接），或本机文件夹的完整路径。

本机文件夹是原地使用的：改完代码，在插件列表里点“重新加载”就生效，\`host.mjs\` 引用的插件文件夹里的其他文件也会重新读取。有三种情况要重启 Crossnode：改了 \`package.json\`，改了用 \`require()\` 加载的 ES 模块，或者改了插件文件夹以外的文件。

插件出错时，错误会显示在插件列表里，重新加载后清除。\`host.mjs\` 里漏掉的异常（定时器、没有 catch 的 Promise、子进程启动失败等）也一样：只中断出错的那一步，插件和 Crossnode 都继续运行。界面打不开时，用出错页面上的“停用插件并重新载入”；后台起不来时，设置环境变量 \`CROSSNODE_DISABLE_PLUGINS=1\` 再启动 Crossnode。

## client.js

默认导出一个函数，参数是 \`cn\`。返回的函数会在插件停用或重新加载时执行；用 \`cn.add…\` 和 \`cn.on…\` 加上的东西会自动撤掉。

\`\`\`js
export default function (cn) {
  const { h, React, ui } = cn;
  function Page() {
    const [count, setCount] = React.useState(0);
    return h('div', { className: 'page' }, h(ui.Button, { onClick: () => setCount(count + 1) }, '点了 ' + count + ' 次'));
  }
  cn.addPage({ id: 'main', title: '计数', icon: 'flag', render: Page });
}
\`\`\`

| 加界面 | 说明 | 组件收到的 props |
|---|---|---|
| \`cn.addPage({ id, title, icon, render })\` | 整页，入口在左侧栏 | \`projectId\` |
| \`cn.addPanel({ id, title, icon, render })\` | 会话右侧面板，入口在右上角图标条 | \`projectId, conversationId, workspaceId\` |
| \`cn.addTitlebarItem({ id, title, icon, width, render })\` | 顶栏左侧的按钮，点开是浮层。\`width\` 是浮层宽度，默认 360 | \`projectId, close()\` |
| \`cn.addComposerItem({ id, render })\` | 输入框下方的工具栏 | \`projectId, conversationId, getText(), setText(文字), insertText(文字), send()\` |
| \`cn.addCommand({ name, description, argumentHint, run })\` | 输入框的 \`/\` 命令，执行 \`run(参数, 输入框)\` | \`run\` 的第二个参数和上一行的 props 相同 |
| \`cn.addStyle(css)\` | 追加样式 | |

- \`render\` 是 React 组件。不想用 React 就改传 \`mount(element, props)\`，自己操作 DOM，返回清理函数。
- React 必须用 \`cn.React\`，不要自己再打包一份。用 JSX 时，把构建工具的 jsx 工厂设成 \`cn.h\` 对应的 \`React.createElement\`。
- \`insertText\` 接在已有文字后面，\`setText\` 整个替换。命令的 \`run\` 返回 \`false\` 或报错时，输入框保留原来的内容。
- \`icon\` 可以是 Crossnode 图标名（见 \`ui-icons.tsx\`），也可以是一个 emoji。

| 其他 | 说明 |
|---|---|
| \`cn.rpc(方法, 参数)\` | 调用任意 Crossnode 接口，例如 \`cn.rpc('projects.list')\`。全部接口见 \`packages/contracts/generated/openapi.json\` |
| \`cn.host(方法, 参数)\` | 调用自己的 \`host.mjs\` 用 \`cn.handle\` 注册的方法 |
| \`cn.on(类型, 函数)\` | 监听 Crossnode 事件，见下面的“事件” |
| \`cn.onHost(名称, 函数)\` | 接收 \`host.mjs\` 用 \`cn.emit\` 发来的消息 |
| \`cn.route()\`、\`cn.go({ project, view, item })\`、\`cn.openPage(id)\` | 读当前页面、跳转、打开自己的页面。打开会话用 \`view: 'sessions'\`，\`item\` 填会话 id；其他页面有 \`agents\`、\`nodes\`、\`connections\`、\`usage\`、\`extensions\`、\`plugins\`、\`projects\`、\`system\`、\`records\`、\`memories\` |
| \`cn.toast(文字, 'ok' \\| 'bad' \\| 'info')\` | 弹出提示 |
| \`cn.ui\`、\`cn.Icon\` | Crossnode 自己的界面组件：Button、Field、Notice、Dialog、Tabs 等 |
| \`cn.ProviderMark\` | Agent 的官方图标，用法 \`h(cn.ProviderMark, { provider: 'claude', size: 16 })\` |
| \`cn.url('图片.png')\` | 插件目录里文件的地址 |
| \`fetch(...)\` | 可以直接访问外网，但对方要允许跨域；不允许时放到 \`host.mjs\` 里请求。外网图片要先 \`fetch\` 成 blob 再显示 |
| \`cn.id\`、\`cn.locale()\`、\`cn.onDispose(函数)\` | 插件 id、界面语言、停用时执行 |

颜色请用 \`styles-theme.css\` 里的变量，例如 \`var(--ink)\`、\`var(--paper)\`、\`var(--line)\`，这样深浅主题都合适。

## host.mjs

同样默认导出一个函数，可以是异步的。

\`\`\`js
import fs from 'node:fs/promises';
import path from 'node:path';

export default function (cn) {
  const file = path.join(cn.dataDir, 'notes.txt');
  cn.handle('read', () => fs.readFile(file, 'utf8').catch(() => ''));
  cn.handle('write', (text) => fs.writeFile(file, text));
  cn.on('conversation.turn_finished', (event) => cn.emit('finished', event.payload));
}
\`\`\`

| 接口 | 说明 |
|---|---|
| \`cn.provideReplyImages()\` | 声明运行中的插件接管本地位图。回复结束时跳过这些原图的自动快照。客户端应监听冒泡的 \`crossnode:reply-image-request\`，仅在可处理的回复内调用 \`preventDefault()\`，并在启停时向 document 派发 \`crossnode:reply-image-provider-change\`。停用后新回复恢复快照。 |
| \`cn.setTurnGuidance(文本或 null)\` | 为后续可写对话轮次提供简短提示，每插件最多 600 个 UTF-16 码元，合计含封装最多 1800 个码元。新值替换旧值，传 null 或停用即撤回。关闭记忆、只读、子任务工作者和控制指令不注入。提示随请求发给模型，请勿包含隐私数据，不得覆盖用户指令与权限。旧版本使用前先检查接口是否存在。 |
| \`cn.handle(方法, 函数)\` | 给 \`client.js\` 的 \`cn.host(方法, 参数)\` 用。参数和返回值要能转成 JSON |
| \`cn.emit(名称, 数据)\` | 发给所有打开的页面。每条都会写进数据库，不要高频发送 |
| \`cn.rpc(方法, 参数)\` | 调用任意 Crossnode 接口 |
| \`cn.on(类型, 函数)\` | 监听 Crossnode 事件，见下面的“事件” |
| \`cn.dataDir\` | 存数据的目录，更新和卸载插件都不会删 |
| \`cn.dir\`、\`cn.id\`、\`cn.manifest\` | 插件目录、id、plugin.json 的内容 |
| \`cn.backend\` | 整个后台对象，内部接口，换版本时可能变 |
| \`cn.onDispose(函数)\`、\`cn.log(...)\` | 停用时执行（记得在这里清掉定时器和子进程）、写日志 |

## 事件

\`client.js\` 和 \`host.mjs\` 都用 \`cn.on(类型, 函数)\`，函数收到 \`{ source, project_id, kind, payload, created_at }\`。类型写完整名字，或用 \`'conversation.*'\`、\`'*'\` 匹配一批。

| 事件 | 什么时候 |
|---|---|
| \`conversation.turn_finished\` | 一轮回复结束，可以发下一条了。\`payload\` 是 \`{ project_id, conversation_id, session_id, status }\`，\`status\` 为 \`succeeded\`、\`failed\`、\`cancelled\` 或 \`unknown\`（中断了，结果还不确定） |
| \`conversation.updated\` | 会话信息变了，例如标题 |
| \`conversation.archived\`、\`conversation.unarchived\` | 归档、取消归档 |
| \`plugins.changed\` | 插件启停、重新加载或出错 |
| 接口的方法名，例如 \`conversations.send\` | 这个接口改动了数据 |

- 其余事件没有逐个列出，用 \`cn.on('*', (event) => console.log(event.kind, event.payload))\` 就能看到。
- 有些事件会来两次，一次 \`source\` 是 \`'system'\`，一次是 \`'project'\`，只处理其中一种就行。\`conversation.turn_finished\` 每轮只来一次。
- \`host.mjs\` 约半秒收一次事件。Crossnode 没在运行时的事件不会补发。

## 发布

有两种发布方式：
- **独立仓库**：把文件夹推到任意 Git 仓库，\`plugin.json\` 放在根目录，别人填仓库地址就能装。
- **提交到 Crossnode 插件市场**：给 \`ATtacK030130/CrossNode\` 提 PR，把插件放到 \`plugins/<id>/\` 目录，并补充专门的市场介绍文件 \`PREVIEW.md\`、封面图（在 \`plugin.json\` 里填 \`cover\` / \`screenshots\` / \`tags\` / \`icon\`），然后运行 \`npm run plugins:index\` 更新索引即可。详见仓库里的 \`plugins/README.md\`。
`;

/** A small plugin that works at once and touches each part an author is likely to start from. */
export function pluginTemplate(id: string, name: string): Record<string, string> {
  return {
    'plugin.json': JSON.stringify({ id, name, version: '0.1.0', description: '' }, null, 2) + '\n',
    'client.js': `export default function (cn) {
  const { h, React, ui } = cn;

  function Page() {
    const [text, setText] = React.useState('');
    React.useEffect(() => { cn.host('read').then(setText); }, []);
    const save = () => cn.host('write', text).then(
      () => cn.toast('已保存', 'ok'),
      (error) => cn.toast(error.message, 'bad'),
    );
    return h('div', { className: 'page' },
      h('header', { className: 'page-head' }, h('h1', { className: 'h1' }, ${JSON.stringify(name)})),
      h('div', { className: 'panel pad stack' },
        h('textarea', { className: 'textarea', rows: 8, value: text, onChange: (event) => setText(event.target.value) }),
        h('div', null, h(ui.Button, { variant: 'primary', onClick: save }, '保存')),
      ),
    );
  }

  cn.addPage({ id: 'main', title: ${JSON.stringify(name)}, icon: 'plugin', render: Page });

  cn.addCommand({
    name: ${JSON.stringify(id)},
    description: '把保存的文字放进输入框',
    run: async (argument, composer) => composer.insertText(await cn.host('read')),
  });
}
`,
    'host.mjs': `import fs from 'node:fs/promises';
import path from 'node:path';

export default function (cn) {
  const file = path.join(cn.dataDir, 'notes.txt');
  cn.handle('read', () => fs.readFile(file, 'utf8').catch(() => ''));
  cn.handle('write', (text) => fs.writeFile(file, String(text ?? '')));
}
`,
    'PREVIEW.md': `# ${name}\n\n用一两句话说明这个插件解决什么问题，以及安装后在哪里打开。\n\n## 主要功能\n\n- 功能说明\n\n## 使用方式\n\n1. 在 Crossnode 中启用插件。\n2. 打开左侧栏的「${name}」页面，或在输入框输入 \`/${id}\`。\n`,
    'README.md': pluginGuide,
  };
}
