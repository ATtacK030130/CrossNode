import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { Icon, Mark } from '../packages/workbench/src/ui-icons.tsx';
import { ProviderMark } from '../packages/workbench/src/ui-provider-mark.tsx';
import { Collection, CardDialog, Portrait } from './cards-3d.js';
import { FanHero } from './fan-hero.js';
import { Workbench } from './workbench-demo.js';
import {
  crossNodeDemo,
  docs,
  download,
  members,
  nodes,
  questions,
  remember,
  repo,
  t,
} from './i18n.js';

import { version as releaseVersion } from '../release.json';

const version = 'v' + releaseVersion;
const Github = () => (
  <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-2.1c-3.2.7-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.06 11.06 0 0 1 5.79 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.4-5.26 5.68.41.36.78 1.07.78 2.16v3.2c0 .31.21.66.79.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
  </svg>
);
const brand = (
  <>
    <Mark size={30} />
    Crossnode
  </>
);

function Header({ lang, language, dark, theme }) {
  const [show, toggle] = useState(false);
  const [floating, float] = useState(false);
  useEffect(() => {
    const scroll = () => float(scrollY > 10);
    scroll();
    window.addEventListener('scroll', scroll, { passive: true });
    return () => window.removeEventListener('scroll', scroll);
  }, []);
  const links = [
    ['tour', t('工作台', 'Workbench')],
    ['capabilities', t('跨节点', 'Cross-node')],
    ['safety', t('改动回滚', 'Rollback')],
    ['plugins', t('插件', 'Plugins')],
    ['cards', t('成员', 'Members')],
    ['install', t('安装', 'Install')],
    ['faq', t('常见问题', 'FAQ')],
  ];
  return (
    <header
      className={'top' + (floating || show ? ' elevated' : '')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') toggle(false);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) toggle(false);
      }}
    >
      <div className="mast">
        <a className="brand" href="#hero" onClick={() => toggle(false)}>
          {brand}
        </a>
        <nav
          id="nav"
          className={show ? 'expanded' : ''}
          aria-label={t('主导航', 'Main navigation')}
        >
          {links.map(([hash, title]) => (
            <a key={hash} href={'#' + hash} onClick={() => toggle(false)}>
              {title}
            </a>
          ))}
        </nav>
        <div className="controls">
          <button
            className="lang"
            aria-label={t('Switch to English', '切换到中文')}
            onClick={() => language(lang === 'en' ? 'zh' : 'en')}
          >
            <span>中</span>
            <span>EN</span>
          </button>
          <button
            className="icon"
            aria-label={t('切换深浅主题', 'Toggle color theme')}
            onClick={() => theme(!dark)}
          >
            <Icon name={dark ? 'sun' : 'moon'} size={20} />
          </button>
          <a className="button primary small" href="#install">
            <Icon name="download" size={16} />
            {t('下载', 'Download')}
          </a>
          <button
            className="menu icon"
            aria-expanded={show}
            aria-controls="nav"
            aria-label={t('菜单', 'Menu')}
            onClick={() => toggle(!show)}
          >
            {show ? (
              <Icon name="close" size={22} />
            ) : (
              <svg
                width="20"
                height="20"
                viewBox="0 0 20 20"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              >
                <path d="M2 6.5h16M2 13.5h16" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </header>
  );
}

function Orbit() {
  return (
    <svg className="orbits" viewBox="0 0 1440 550" aria-hidden="true">
      <g fill="none" strokeWidth="1" className="paths">
        <path stroke="var(--persimmon)" d="M-90 390Q24 49 382 59T960 565" />
        <path stroke="var(--plum)" d="M1560 422Q1300 -38 986 94T518 631" />
        <path
          stroke="var(--persimmon)"
          strokeDasharray="3 6"
          d="M-130 475Q264 -190 570 130T947 601"
        />
        <path stroke="var(--plum)" strokeDasharray="3 6" d="M1656 488Q1099 -217 861 143T497 592" />
      </g>
      <g fill="var(--persimmon)">
        <circle cx="382" cy="59" r="4" />
        <circle cx="443" cy="333" r="2.5" />
        <path d="M425 95q2 13 13 14-11 2-13 14-1-12-13-14 12-1 13-14Z" />
      </g>
      <g fill="var(--plum)">
        <circle cx="986" cy="94" r="4" />
        <circle cx="1085" cy="397" r="3" />
        <path d="M969 299q2 13 13 14-11 2-13 14-1-12-13-14 12-1 13-14Z" />
      </g>
    </svg>
  );
}

function Hero({ open, covered, settings }) {
  const copy = crossNodeDemo();
  return (
    <div className="opening">
      <FanHero open={open} label="hero-title">
        <div className="headline">
          <h1 id="hero-title">{copy.title}</h1>
          <p>{copy.description}</p>
        </div>
        <div className="download-cluster">
          <div className="actions">
            <a className="button primary" href={download}>
              <Icon name="download" size={20} />
              {t('下载 Crossnode', 'Get Crossnode')}
            </a>
            <a className="button" href={repo}>
              <Github />
              GitHub
              <Icon name="external" size={14} />
            </a>
          </div>
          <div className="platform">
            <a href={repo + '/releases'}>{version}</a>
            <span>Windows x64</span>
            <a href="#install">{t('macOS 预览版', 'macOS preview')}</a>
          </div>
        </div>
      </FanHero>
      <h2 className="tour-title">{copy.tour}</h2>
      <Workbench open={open} covered={covered} settings={settings} />
      <div className="providers wrap">
        {members.map((m, i) => (
          <span key={m.id} style={{ '--order': i }}>
            <ProviderMark provider={m.id} size={23} />
            {m.name}
          </span>
        ))}
      </div>
    </div>
  );
}

function Safety() {
  const [state, change] = useState(0);
  const [mode, setMode] = useState(1);
  const applied = state === 1;
  const before = '  return "day";';
  const after = '  return hour >= 18 ? "night" : "day";';
  const labels = [
    t('预览改动', 'Preview'),
    t('改动已应用', 'Change applied'),
    t('已恢复原文件', 'Original restored'),
  ];
  const actions = [
    t('应用示例改动', 'Apply change'),
    t('撤销改动', 'Undo change'),
    t('重新演示', 'Replay'),
  ];
  const access = [
    t('只读', 'Read only'),
    t('项目访问', 'Project access'),
    t('自动模式', 'Auto'),
    t('完全访问', 'Full access'),
  ];
  return (
    <section id="safety" className="wrap prose duo">
      <div>
        <h2>{t('看清每一行改动', 'Review every line')}</h2>
        <p>
          {t(
            '把日落时间改到傍晚六点，需要动哪几行？在同一处看差异、应用修改，再试着撤销它。这里的操作只影响网页示例。',
            'What changes when sunset moves to 6 pm? Inspect the diff, apply it, then undo it. This demo only changes the example on this page.',
          )}
        </p>
        <dl className="facts">
          <dt>
            <Icon name="records" />
            {t('操作记录', 'Receipts')}
          </dt>
          <dd>
            {t(
              '按操作编号追溯相关文件、执行时间和命令退出码。',
              'Look up affected files, execution times and command exit codes by operation ID.',
            )}
          </dd>
          <dt>
            <Icon name="rewind" />
            {t('文件回滚', 'File restore')}
          </dt>
          <dd>
            {t(
              '回滚前会比对文件哈希，避免覆盖你之后手动编辑的内容。',
              'Before restoring a file, Crossnode compares its hash to protect your later edits.',
            )}
          </dd>
        </dl>
      </div>
      <div className="receipt">
        <div className="seg">
          {access.map((a, i) => (
            <button key={i} aria-pressed={mode === i} onClick={() => setMode(i)}>
              {a}
            </button>
          ))}
        </div>
        <div className="receipt-title">
          <Icon name="file" size={16} />
          src/useSunset.ts<em>+1</em>
          <b>−1</b>
        </div>
        <pre key={state}>
          <code>
            <span> function theme(hour) {'{'}</span>
            <del>−{applied ? after : before}</del>
            <ins>+{applied ? before : after}</ins>
            <span> {'}'}</span>
          </code>
        </pre>
        <div className="receipt-id">
          <span aria-live="polite">
            {mode === 0 ? t('只读预览', 'Read-only preview') : labels[state]}
          </span>
          <code>
            {['changes_preview', 'changes_apply · op_1ba1', 'changes_restore · op_1ba2'][state]}
          </code>
        </div>
        <button
          className="button primary"
          onClick={() => (mode === 0 ? setMode(1) : change((state + 1) % 3))}
        >
          <Icon name={applied && mode ? 'rewind' : 'check'} />
          {mode === 0 ? t('切回项目访问', 'Switch to project access') : actions[state]}
        </button>
      </div>
    </section>
  );
}

const addon = (label, phrase) =>
  `export default (cn) => {
  const { h, ui } = cn;
  const text = '${phrase}';
  cn.addComposerItem({
    id: 'tests-first',
    render: (box) => h(ui.Button, {
      onClick: () => box.insertText(text),
    }, '${label}'),
  });
};`;

function Plugins() {
  const [on, toggle] = useState(true);
  const [text, write] = useState('');
  const name = t('先写测试', 'Tests first');
  const phrase = t('先补测试，再改代码。', 'Write the test first.');
  return (
    <section id="plugins" className="wrap prose duo">
      <div>
        <h2>{t('缺什么功能，写个插件加上', 'Missing something? Add it with a plugin')}</h2>
        <p>
          {t(
            '一个文件夹，一份 plugin.json，加上几行 JavaScript 就是插件。填 Git 仓库地址就能装，也可以指向本机文件夹，边改边重新加载。',
            'A plugin is a folder with a plugin.json and a little JavaScript. Install one from a Git repository, or point to a local folder and reload it as you edit.',
          )}
        </p>
        <dl className="facts">
          <dt>
            <Icon name="plugin" />
            {t('改界面', 'In the window')}
          </dt>
          <dd>
            {t(
              '加整页、会话面板、输入框按钮和 / 命令，也可以只改样式。',
              'Add pages, conversation panels, composer buttons and slash commands, or just restyle things.',
            )}
          </dd>
          <dt>
            <Icon name="terminal" />
            {t('跑后台', 'In the background')}
          </dt>
          <dd>
            {t(
              '在一轮回复结束时收到通知，读写文件、启动进程，或调用 Crossnode 的任意接口。',
              'React when a turn finishes, read and write files, start processes, or call any Crossnode API.',
            )}
          </dd>
        </dl>
        <p className="caution">
          {t(
            '插件没有沙箱，权限和 Crossnode 相同，请只装你信得过的。',
            'Plugins are not sandboxed and have the same access as Crossnode. Only install ones you trust.',
          )}
        </p>
        <a className="textlink" href={repo + '/blob/main/docs/PLUGINS.md'}>
          {t('阅读插件文档', 'Read the plugin guide (in Chinese)')}
          <Icon name="external" size={15} />
        </a>
      </div>
      <div className="receipt">
        <div className="addon">
          <Icon name="plugin" size={18} />
          <div>
            <b>{name}</b>
            <small>1.0.0</small>
            <p>{t('在输入框下加一个常用语按钮', 'Adds a phrase button below the composer')}</p>
          </div>
          <button
            className="toggle"
            role="switch"
            aria-checked={on}
            aria-label={t('启用插件', 'Enable plugin')}
            onClick={() => toggle(!on)}
          >
            <i />
          </button>
        </div>
        <div className="receipt-title">
          <Icon name="file" size={16} />
          client.js
        </div>
        <pre>
          <code>{addon(name, phrase)}</code>
        </pre>
        <div className="try-addon">
          <input
            value={text}
            onChange={(e) => write(e.target.value)}
            placeholder={t('点下面的按钮试试', 'Try the button below')}
            aria-label={t('插件演示输入框', 'Plugin demo message')}
          />
          <div>
            {t('项目访问', 'Project access')}
            {on && <button onClick={() => write(text + phrase)}>{name}</button>}
          </div>
        </div>
      </div>
    </section>
  );
}

function Machine({ node, stack, children }) {
  return (
    <div className="machine" data-node={node} data-stack={stack || undefined}>
      <div className="machine-head">
        <span className="node-dot" />
        <b>{node}</b>
        <small>{nodes[node].os}</small>
      </div>
      <div className="machine-body">{children}</div>
    </div>
  );
}

function Part({ icon, mark, name, note }) {
  return (
    <span className="part">
      {mark ? <ProviderMark provider={mark} size={18} /> : <Icon name={icon} size={17} />}
      <b>{name}</b>
      {note && <small>{note}</small>}
    </span>
  );
}

const desk = () => (
  <Part key="desk" icon="laptop" name={t('Crossnode 工作台', 'Crossnode workbench')} />
);
const project = (note) => <Part key="project" icon="folderOpen" name="field-notes" note={note} />;

// Three cross-node setups, drawn with the page's node colours.
function topologies() {
  return [
    {
      tab: t('本机 → 远端', 'Local → remote'),
      title: t('本机 Agent → 远端项目', 'Local agent → remote project'),
      text: t(
        '代码、依赖和开发服务都留在 linux-us。本机的 Agent 通过 MCP 跨节点读写文件、运行命令，远端端口转发回本机任务浏览器预览。',
        'Code, dependencies and dev servers stay on linux-us. Your local agent reads, edits and runs commands there through MCP, and the remote port is forwarded to the local task browser.',
      ),
      dir: 'out',
      wire: ['MCP · SSH', t('5173 端口转发回本机', 'port 5173 forwarded back')],
      local: [desk(), <Part key="a" mark="codex" name="Codex" note="Agent" />],
      remote: [
        project(t('代码与依赖', 'code and deps')),
        <Part key="t" icon="terminal" name="npm run dev" note=":5173" />,
      ],
    },
    {
      tab: t('远端 → 本机', 'Remote → local'),
      title: t('远端 Agent → 本机项目', 'Remote agent → local project'),
      text: t(
        '项目留在你的电脑上。linux-us 上的 Claude 或 Codex 通过 MCP 反向编辑本机文件、运行本机命令，每处改动仍在本机审阅和回滚。',
        'The project stays on your PC. Claude or Codex on linux-us edits local files and runs local commands through MCP, and you still review and roll back every change here.',
      ),
      dir: 'in',
      wire: ['MCP', t('反向编辑本机项目', 'edits the local project')],
      local: [desk(), project(t('本机目录', 'local folder'))],
      remote: [
        <Part key="c" mark="claude" name="Claude" note="Agent" />,
        <Part key="x" mark="codex" name="Codex" note="Agent" />,
      ],
    },
    {
      tab: t('跨节点 Swarm', 'Cross-node Swarm'),
      title: t('跨节点 Swarm 并行', 'Parallel Swarm across nodes'),
      text: t(
        '本机和多台远端节点上的不同 Agent 编进同一个 Swarm。它们可以共享一个目录，也可以各用一个 Git 工作树，最后在讨论板上一起审阅。',
        'Mix agents from this PC and several SSH hosts in one Swarm. Share a folder or give each one a Git worktree, then review the results together on the board.',
      ),
      dir: 'both',
      wire: ['MCP ⇄ Swarm', t('共享目录或独立工作树', 'shared folder or worktrees')],
      local: [
        desk(),
        <Part key="x" mark="codex" name="Codex" note="wt/sunset" />,
        <Part key="g" mark="antigravity" name="Antigravity" note="main" />,
      ],
      remote: [
        <Part key="c" mark="claude" name="Claude" note={t('协调', 'lead')} />,
        <Part key="d" mark="dsh" name="DeepSeek" note="wt/layout" />,
      ],
      stack: true,
    },
  ];
}

function Network() {
  const choices = topologies();
  const [active, choose] = useState(0);
  const view = choices[active];
  const data = [
    [
      t('Agent 运行在', 'Agent runs on'),
      'win-local',
      'linux-us',
      t('win-local + 多台远端', 'win-local + SSH hosts'),
    ],
    [
      t('项目文件', 'Project files'),
      t('linux-us 远端目录', 'Folder on linux-us'),
      t('win-local 本地目录', 'Folder on win-local'),
      t('共享目录或独立工作树', 'Shared folder or worktrees'),
    ],
    [
      t('工具调用', 'Tool calls'),
      t('跨节点 MCP 与远端终端', 'Cross-node MCP and remote terminal'),
      t('跨节点 MCP 访问本机', 'Cross-node MCP into this PC'),
      t('各成员经 MCP 访问对应节点', 'Each member reaches its node via MCP'),
    ],
    [
      t('查看结果', 'Review'),
      t('端口转发到本机任务浏览器', 'Forwarded to the local task browser'),
      t('本机对话、差异与回滚', 'Local chat, diff and rollback'),
      t('讨论板、测试和分支', 'Board, tests and branches'),
    ],
  ];
  return (
    <section className="network" id="capabilities">
      <div className="wrap prose">
        <h2>{t('Agent 在哪台机器，代码在哪台机器，你来定', 'You choose where agents run and where code lives')}</h2>
        <p>
          {t(
            '工作台通过 MCP 连接各个执行节点。Agent 可以跑在本机或 SSH 主机上，项目也是，三种组合都在同一个窗口里。',
            'The workbench reaches every execution node through MCP. Agents can run on this PC or an SSH host, and so can projects. Mix them in one window.',
          )}
        </p>
        <div className="seg" role="group" aria-label={t('跨节点拓扑', 'Cross-node setups')}>
          {choices.map(({ tab }, i) => (
            <button key={i} aria-pressed={active === i} onClick={() => choose(i)}>
              {tab}
            </button>
          ))}
        </div>
        <figure className="topology" key={active} data-dir={view.dir}>
          <Machine node="win-local">{view.local}</Machine>
          <div className="topo-wire" data-dir={view.dir}>
            <span className="topo-line">
              <i />
              <i />
            </span>
            <code>{view.wire[0]}</code>
            <small>{view.wire[1]}</small>
          </div>
          <Machine node="linux-us" stack={view.stack}>
            {view.remote}
          </Machine>
        </figure>
        <p className="explain" aria-live="polite">
          <b>{view.title}</b>
          {view.text}
        </p>
        <details className="compare" id="compare">
          <summary>
            {t('对比三种跨节点方式', 'Compare the three setups')}
            <Icon name="chev" />
          </summary>
          <table>
            <thead>
              <tr>
                <th>{t('对比', 'Compare')}</th>
                {choices.map(({ tab }) => (
                  <th key={tab}>{tab}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row[0]}>
                  {row.map((v, i) => (
                    <td key={i}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>
    </section>
  );
}

const build = [
  'git clone ' + repo + '.git',
  'cd CrossNode',
  'npm ci --ignore-scripts',
  'npm run check',
  'npm run build:native',
  'npm run build:remote',
  'npm run build:workbench',
  'npm run build:desktop',
  '.\\Start-Crossnode.vbs',
].join('\n');

function GettingStarted() {
  const [copied, update] = useState(0);
  async function copy() {
    try {
      await navigator.clipboard.writeText(build);
      update(1);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('clone-cmd'));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      update(document.execCommand('copy') ? 1 : 2);
    }
    setTimeout(() => update(0), 2000);
  }
  return (
    <section className="wrap prose duo" id="install">
      <div>
        <h2>{t('打开第一个项目', 'Open your first project')}</h2>
        <p>
          {t(
            '安装 Crossnode，选择本地文件夹或 SSH 节点，再选一个已登录的编程 Agent。',
            'Install Crossnode. Pick a local folder or SSH node, then choose a signed-in coding agent.',
          )}
        </p>
        <div className="downloads">
          <a href={download} className="button primary">
            <Icon name="download" />
            Windows x64
          </a>
          <a className="button" href={repo + '/blob/main/docs/MACOS.md'}>
            {t('macOS 预览版', 'macOS preview')}
            <Icon name="external" size={15} />
          </a>
        </div>
        <a className="textlink" href={docs()}>
          {t('阅读安装与配置指南', 'Read the setup guide')}
          <Icon name="external" size={15} />
        </a>
        <a className="textlink" href={repo + '/blob/main/docs/LINUX.md'}>
          {t('在 Linux 上从源码构建（预览）', 'Build from source on Linux (preview)')}
          <Icon name="external" size={15} />
        </a>
      </div>
      <div className="source">
        <div>
          <Icon name="terminal" />
          {t('从源码构建 · Windows', 'Build from source · Windows')}
          <button onClick={copy} aria-live="polite">
            <Icon name={copied === 1 ? 'check' : 'copy'} size={15} />
            {[t('复制', 'Copy'), t('已复制', 'Copied'), t('已选中', 'Selected')][copied]}
          </button>
        </div>
        <pre>
          <code id="clone-cmd">{build}</code>
        </pre>
        <small>Node.js 24　/　Rust　/　PowerShell</small>
      </div>
    </section>
  );
}

function Signoff({ open }) {
  const [active, hover] = useState(null);
  return (
    <section id="closing" className="signoff">
      <Orbit />
      <div className="faces">
        {[5, 4, 0, 1, 3, 2].map((index, i) => (
          <button
            key={index}
            aria-label={t('打开 {0} 档案卡', 'Open {0} card', [members[index].label])}
            style={{ '--step': Math.abs(2.5 - i) - 0.5, '--angle': (i - 2.5) * 5 + 'deg' }}
            onPointerEnter={() => hover(index)}
            onPointerLeave={() => hover(null)}
            onFocus={() => hover(index)}
            onBlur={() => hover(null)}
            onClick={() => open(index)}
          >
            <Portrait member={members[index]} state="milestone-a" play={active === index} />
          </button>
        ))}
      </div>
      <h2>{t('下个项目，和谁一起写？', 'Who’s on your next project?')}</h2>
      <div className="actions">
        <a className="button primary" href={download}>
          <Icon name="download" />
          {t('下载 Crossnode', 'Get Crossnode')}
        </a>
        <a className="button" href={repo}>
          <Github />
          GitHub
        </a>
      </div>
    </section>
  );
}

function Footer({ open }) {
  return (
    <>
      <section className="faq wrap prose" id="faq">
        <h2>{t('常见问题', 'FAQ')}</h2>
        <div>
          {questions().map(([q, a], i) => (
            <details key={i}>
              <summary>
                {q}
                <Icon name="plus" />
              </summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>
      <Signoff open={open} />
      <footer className="end">
        <div className="wrap">
          <a className="brand" href="#hero">
            {brand}
          </a>
          <a href={repo}>GitHub</a>
          <a href={repo + '/releases'}>Releases</a>
          <a href={repo + '/blob/main/LICENSE'}>{t('MIT 开源协议', 'MIT License')}</a>
          <a href="#hero" className="icon" aria-label={t('回到顶部', 'Back to top')}>
            <Icon name="arrowUp" />
          </a>
        </div>
      </footer>
    </>
  );
}

function Site() {
  const root = document.documentElement;
  const [lang, setLang] = useState(root.lang === 'en' ? 'en' : 'zh');
  const [dark, setDark] = useState(root.dataset.theme === 'dark');
  const [card, open] = useState(null);
  function language(next) {
    root.lang = next === 'en' ? 'en' : 'zh-CN';
    remember('lang', next);
    const url = new URL(location.href);
    if (url.searchParams.has('lang')) {
      url.searchParams.set('lang', next);
      history.replaceState(history.state, '', url);
    }
    setLang(next);
  }
  function theme(value) {
    root.dataset.theme = value ? 'dark' : 'light';
    remember('theme', root.dataset.theme);
    setDark(value);
  }
  useEffect(() => {
    document.title = 'Crossnode · ' + t('多 Agent 编程工作台', 'Multi-agent coding workbench');
    document.querySelector('meta[name=theme-color]').content = dark ? '#111111' : '#faf9f5';
  }, [dark, lang]);
  useEffect(() => {
    function section() {
      const node = document.getElementById(location.hash.slice(1));
      if (node?.id === 'compare') node.open = true;
      if (node) node.scrollIntoView({ behavior: 'instant' });
    }
    section();
    function showComparison() {
      if (location.hash === '#compare') document.getElementById('compare').open = true;
    }
    window.addEventListener('hashchange', showComparison);
    return () => window.removeEventListener('hashchange', showComparison);
  }, []);
  return (
    <>
      <a className="skip" href="#tour">
        {t('跳到工作台', 'Skip to demo')}
      </a>
      <Header {...{ lang, language, dark, theme }} />
      <main>
        <Hero open={open} covered={card !== null} settings={{ dark, theme, lang, language }} />
        <Network />
        <Safety />
        <Plugins />
        <Collection open={open} />
        <GettingStarted />
      </main>
      <Footer open={open} />
      {card !== null && <CardDialog index={card} select={open} />}
    </>
  );
}
createRoot(document.getElementById('site')).render(<Site />);
