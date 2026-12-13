import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { Icon, Mark } from '../packages/workbench/src/ui-icons.tsx';
import { ProviderMark } from '../packages/workbench/src/ui-provider-mark.tsx';
import { Collection, CardDialog, Portrait } from './cards-3d.js';
import { FanHero } from './fan-hero.js';
import { Workbench } from './workbench-demo.js';
import { docs, download, members, questions, remember, repo, t } from './i18n.js';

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
    ['cards', t('成员档案', 'Members')],
    ['safety', t('改动回滚', 'Rollback')],
    ['capabilities', t('执行节点', 'Nodes')],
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
  return (
    <div className="opening">
      <FanHero open={open}>
        <div className="headline">
          <h1>Crossnode</h1>
          <p className="tagline">
            {t(
              '让本地与远端的编程 Agent 在同一张工作台协作。',
              'One workbench for your coding agents, local or remote.',
            )}
          </p>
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

function Network() {
  const choices = [
    [
      t('本机', 'Local'),
      t('本地项目', 'Local project'),
      t(
        '在电脑上运行 Agent、终端和预览，直接编辑选中的目录。',
        'Run agents, the terminal and previews on your computer, in the folder you choose.',
      ),
    ],
    [
      'SSH',
      t('远端项目', 'Remote project'),
      t(
        '让本机 Agent 连接远端项目。文件、依赖和开发服务都可以留在服务器上。',
        'Connect your local agent to a remote project. Keep files, dependencies and development services on the server.',
      ),
    ],
    [
      'Swarm',
      t('并行开发', 'Parallel work'),
      t(
        '让不同成员分别处理主题、布局与测试。可以为它们分配独立工作树，再一起审阅改动。',
        'Assign theme, layout and tests to different agents. Give them separate worktrees and review their changes together.',
      ),
    ],
  ];
  const [active, choose] = useState(1);
  const data = [
    [
      t('工作目录', 'Folder'),
      t('本地目录', 'Local folder'),
      t('远端目录', 'Remote folder'),
      t('共享目录或独立工作树', 'Shared or separate worktrees'),
    ],
    [
      t('执行工具', 'Tools'),
      t('本机终端', 'Local terminal'),
      t('远端终端与端口转发', 'Remote terminal and forwarding'),
      t('成员各自的工具', 'Per-member tools'),
    ],
    [
      t('查看结果', 'Review'),
      t('对话与差异', 'Chat and diff'),
      t('浏览器预览与日志', 'Previews and logs'),
      t('讨论板、测试和分支', 'Board, tests and branches'),
    ],
  ];
  return (
    <section className="network" id="capabilities">
      <div className="wrap prose">
        <h2>{t('代码在哪，就在哪运行', 'Run code where it lives')}</h2>
        <p>
          {t(
            '工作台通过 MCP 连接执行节点。选择一种方式，看看项目和工具在哪里运行。',
            'Crossnode connects to execution nodes through MCP. Pick a setup to see where the tools run.',
          )}
        </p>
        <div className="seg">
          {choices.map(([label], i) => (
            <button key={i} aria-pressed={active === i} onClick={() => choose(i)}>
              {label}
            </button>
          ))}
        </div>
        <div className="routes" key={active}>
          <div>
            <Mark size={40} />
            <b>Crossnode</b>
          </div>
          <span>MCP</span>
          <div>
            {active === 2 ? (
              <div className="crew">
                {members.slice(0, 3).map((m) => (
                  <ProviderMark key={m.id} provider={m.id} size={28} />
                ))}
              </div>
            ) : (
              <Icon name={active ? 'nodes' : 'laptop'} size={38} />
            )}
            <b>{choices[active][0]}</b>
          </div>
          <span>{active === 2 ? 'Git' : 'PTY'}</span>
          <div>
            <Icon name={active === 2 ? 'branch' : 'folderOpen'} size={38} />
            <b>{choices[active][1]}</b>
          </div>
        </div>
        <p className="explain" aria-live="polite">
          {choices[active][2]}
        </p>
        <details className="compare" id="compare">
          <summary>
            {t('对比三种工作方式', 'Compare setups')}
            <Icon name="chev" />
          </summary>
          <table>
            <thead>
              <tr>
                <th>{t('对比', 'Compare')}</th>
                {choices.map(([v]) => (
                  <th key={v}>{v}</th>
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
        <Collection open={open} />
        <Safety />
        <Network />
        <GettingStarted />
      </main>
      <Footer open={open} />
      {card !== null && <CardDialog index={card} select={open} />}
    </>
  );
}
createRoot(document.getElementById('site')).render(<Site />);
