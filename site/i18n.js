// Same signature as the desktop's t() for the shared card components.
export function t(zh, en, values) {
  const text = document.documentElement.lang === 'en' ? en : zh;
  return values ? text.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match) : text;
}

// The page owns language changes and re-renders the demo with the new locale.
export function useLocale() {
  return document.documentElement.lang;
}
export function resolveEnglishSpinnerLabel(activity) {
  return activity?.label ?? null;
}
export function englishPendingLabel(activity, fallback = 'Responding') {
  return resolveEnglishSpinnerLabel(activity) ?? fallback;
}

export function remember(kind, value) {
  try {
    localStorage.setItem('crossnode-site-' + kind, value);
  } catch {}
}

export const repo = 'https://github.com/ATtacK030130/CrossNode';
export const download = repo + '/releases/latest';
export const docs = () => repo + '/blob/main/' + t('docs/README.zh-CN.md', 'README.md');

export const crossNodeDemo = () => ({
  title: t('两台机器，一个项目', 'Two machines, one project'),
  description: t(
    'Agent 跑在哪台机器，和代码在哪台机器，从此无关。',
    'Where an agent runs no longer decides where your code lives.',
  ),
  tour: t(
    '交互示意：两台机器上的两个 Agent，一起做一页旅行手记',
    'Interactive example: two agents on two machines build one travel journal',
  ),
});

// One pair of nodes across the page: persimmon is this PC, plum is the SSH host.
export const nodes = {
  'win-local': { side: 'local', os: 'Windows' },
  'linux-us': { side: 'remote', os: 'Ubuntu (SSH)' },
};
const homes = {
  claude: 'linux-us',
  codex: 'win-local',
  dsh: 'linux-us',
  antigravity: 'win-local',
  minimax: 'linux-us',
  grok: 'win-local',
  zcode: 'win-local',
  pi: 'linux-us',
};
export const nodeOf = (id) => homes[id] ?? 'win-local';

export const members = [
  {
    id: 'claude',
    name: 'Claude Code',
    label: 'Claude',
    model: 'Opus',
    maker: 'Anthropic',
    motif: ['银杏', 'Ginkgo'],
  },
  {
    id: 'codex',
    name: 'Codex',
    label: 'Codex',
    model: 'Astra',
    maker: 'OpenAI',
    motif: ['星盘', 'Celestial'],
  },
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    label: 'DeepSeek',
    model: 'Max',
    maker: 'DeepSeek',
    motif: ['声呐', 'Sonar'],
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    label: 'Antigravity',
    model: 'Gemini',
    maker: 'Google',
    motif: ['元素', 'Elements'],
  },
  {
    id: 'minimax',
    name: 'MiniMax Code',
    label: 'MiniMax',
    model: 'MiniMax',
    maker: 'MiniMax',
    motif: ['声纹', 'Waveform'],
  },
  {
    id: 'grok',
    name: 'Grok',
    label: 'Grok',
    model: 'Grok',
    maker: 'xAI',
    motif: ['轨道', 'Orbit'],
  },
  { id: 'zcode', name: 'ZCode', label: 'ZCode', model: 'GLM', maker: 'Z.ai' },
  { id: 'pi', name: 'Pi', label: 'Pi', model: 'Pi' },
];
export const cast = members.slice(0, 6);
export const media = (id) => 'assets/' + (id === 'dsh' ? 'deepseek' : id);

export function questions() {
  return [
    [
      t('需要再买一份模型订阅吗？', 'Do I need a new model subscription?'),
      t(
        'Crossnode 本身免费开源。你可以沿用已登录的 Agent CLI。模型访问和费用取决于你在对应服务商的账号、订阅或 API 配置。',
        'Crossnode is free and open source. Reuse your signed-in CLI. Access and billing depend on your provider account, plan or API configuration.',
      ),
    ],
    [
      t('Agent 还在运行时能补充要求吗？', 'Can I add a request while an agent is running?'),
      t(
        '直接输入后按 Enter。Agent 支持中途接收时，消息会进入当前回合，不打断正在进行的工作；暂时接收不了就自动排队，等这一轮结束再发。排队期间，在空输入框按 ↑ 可以取回修改，按 Ctrl+Enter 全部立即发出，按 Esc 会打断当前回复并发出。',
        'Yes. Type it and press Enter. If the agent can take messages mid-turn, yours joins the running turn without interrupting it. Otherwise it queues until the turn ends. While messages are queued, press ↑ in an empty input to take them back for editing, Ctrl+Enter to send them all now, or Esc to interrupt the reply and send them.',
      ),
    ],
    [
      t('项目和对话保存在哪里？', 'Where do my files and conversations live?'),
      t(
        '项目留在你选择的本地目录或 SSH 节点。工作台把会话与操作记录保存在本机。调用模型时，相关上下文会按所选 Agent 的配置发送给服务商。',
        'Project files stay in the folder you choose, locally or over SSH. The workbench stores conversations and operation records locally. Your configured agent sends relevant context to its model provider.',
      ),
    ],
    [
      t('怎样连接远端项目？', 'How do I connect a remote project?'),
      t(
        '在「节点」中添加 SSH 主机，核对主机指纹，再选择远端项目目录。可让本机的 Agent 操作远端项目，也可以在远端运行 Agent。',
        'Add an SSH host in Nodes, verify its fingerprint and select a remote project folder. You can work with a local agent or run the agent remotely.',
      ),
    ],
    [
      t('跨节点需要准备什么环境？', 'What do I need for cross-node work?'),
      t(
        '一台能用 SSH 登录的主机就够了。在「设置 → 节点」里填写连接信息、核对主机指纹，确认后 Crossnode 会自动初始化或复用远端组件 CNS，不用登录服务器手动安装。想让 Agent 直接跑在那台主机上，再为它登记一份档案即可。',
        'An SSH host you can sign in to. Add it in Settings → Nodes and verify its fingerprint. Crossnode then sets up or reuses its remote component, CNS, so you never install anything by hand. To run an agent on that host, register a profile for it there.',
      ),
    ],
    [
      t('多个 Agent 会改到同一份代码吗？', 'Can agents work on separate copies?'),
      t(
        '可以共享工作区，也可以为 Swarm 成员分配单独的 Git 工作树。分开工作时，你可以先看各自的改动和测试结果，再决定合入哪些分支。',
        'Share a workspace or give Swarm members separate Git worktrees. With separate copies you can review changes and test results before choosing which branches to merge.',
      ),
    ],
    [
      t('新会话能记住项目约定吗？', 'Can I keep project conventions across chats?'),
      t(
        '可以把约定写进项目记忆，或者给项目挂载 Skills 和 MCP 服务。长期记忆可以按项目、成员档案或全局保存，也能查看版本和撤销。',
        'Save conventions as project memories, or attach Skills and MCP services to the project. You can review and revert versions of project, profile and global memories.',
      ),
    ],
    [
      t('可以给 Crossnode 加功能吗？', 'Can I add features to Crossnode?'),
      t(
        '可以装插件，或者自己写一个。插件能加页面、会话面板、输入框工具和 / 命令，也能在后台运行。插件没有沙箱，和 Crossnode 本身的权限相同，只装你信得过的。',
        'Yes, install a plugin or write your own. Plugins can add pages, conversation panels, composer tools and slash commands, or run in the background. They are not sandboxed and have the same access as Crossnode, so only install ones you trust.',
      ),
    ],
    [
      t('界面里的角色可以换吗？', 'Can I change the characters?'),
      t(
        '可以在设置中调整角色与动画。这里的插画、动画和档案卡来自 Crossnode 项目，采用 MIT 协议发布，品牌标识归各自所有者所有。',
        'Yes. Customize characters and animations in Settings. The original art, animations and cards shown here are part of the MIT-licensed Crossnode project. Brand marks belong to their respective owners.',
      ),
    ],
  ];
}
