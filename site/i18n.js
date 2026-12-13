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

export function remember(kind, value) {
  try {
    localStorage.setItem('crossnode-site-' + kind, value);
  } catch {}
}

export const repo = 'https://github.com/ATtacK030130/CrossNode';
export const download = repo + '/releases/latest';
export const docs = () => repo + '/blob/main/' + t('docs/README.zh-CN.md', 'README.md');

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
      t('排队和插话有什么区别？', 'How do queueing and steering differ?'),
      t(
        'Agent 运行时按 Enter 把要求排到下一轮，清空输入框后按 ↑ 可以修改末条待发消息。按 Alt+Enter 让 Agent 尝试在当前轮处理补充要求。如果当前轮无法接收，消息会排到队首。',
        'Press Enter during a run to queue the next turn. With an empty input, press ↑ to edit the last queued message. Alt+Enter steers the current turn when supported, or puts the message at the front of the queue.',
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
      t('界面里的角色可以换吗？', 'Can I change the characters?'),
      t(
        '可以在设置中调整角色与动画。这里的插画、动画和档案卡来自 Crossnode 项目，采用 MIT 协议发布，品牌标识归各自所有者所有。',
        'Yes. Customize characters and animations in Settings. The original art, animations and cards shown here are part of the MIT-licensed Crossnode project. Brand marks belong to their respective owners.',
      ),
    ],
  ];
}
