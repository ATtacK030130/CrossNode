import { useEffect, useRef, useState } from 'react';
import { Terminal as Xterm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import '../packages/workbench/src/styles-terminal.css';
import { Icon } from '../packages/workbench/src/ui-icons.tsx';
import { type } from './tour-renderer.js';
import { t } from './i18n.js';

const url = 'http://localhost:5173/';
const reset = '\x1b[0m',
  dim = '\x1b[90m',
  green = '\x1b[92m',
  cyan = '\x1b[36m',
  gold = '\x1b[93m';
const prompt = (remote) =>
  remote
    ? dim + 'dev@linux-us ' + cyan + '~/field-notes ' + gold + '$ ' + reset
    : 'PS ' + cyan + 'D:\\field-notes' + reset + '> ';

// ANSI output is a deterministic fixture. xterm never receives an input handler,
// a transport or a live shell. Seeking can rebuild a frame in either direction.
function output({ remote, at, blank }) {
  const s = at ?? 42;
  const user = prompt(remote);
  if (blank) return user;
  if (s < 30.25) return 'PowerShell 7\r\n\r\n' + user;
  const lines = [
    remote ? dim + 'Connected to linux-us · Ubuntu · bash' + reset : 'PowerShell 7 · win-local',
    '',
    user + 'npm test',
    '',
    dim + '> field-notes@1.0.0 test' + reset,
    dim + '> vitest run' + reset,
    '',
    cyan + ' RUN  ' + reset + dim + (remote ? '~/field-notes' : 'D:\\field-notes') + reset,
    '',
    green + ' ✓ ' + reset + 'src/Cover.test.tsx ' + dim + '(6 tests)' + reset,
    green + ' ✓ ' + reset + 'src/sunset.test.ts ' + dim + '(12 tests)' + reset,
    green + ' ✓ ' + reset + 'src/layout.test.ts ' + dim + '(9 tests)' + reset,
    '',
    ' Test Files  ' + green + '3 passed' + reset + ' (3)',
    '      Tests  ' + green + '27 passed' + reset + ' (27)',
    '   Duration  ' + dim + '618ms' + reset,
    '',
    user + type('npm run dev', s, 31.05, 32.5),
  ];
  if (s >= 32.58) lines.push('', dim + '> field-notes@1.0.0 dev' + reset);
  if (s >= 33.06) lines.push(dim + '> vite' + reset);
  if (s >= 34.24)
    lines.push(
      '',
      green + '  VITE' + reset + '  ready in ' + gold + '218 ms' + reset,
      '',
      green + '  ➜  ' + reset + 'Local: ' + cyan + '\x1b[4m' + url + reset,
    );
  return lines.join('\r\n');
}

function Surface({ text, preview, onSelect, ready }) {
  const host = useRef(null),
    screen = useRef(null);
  const [cursor, position] = useState(null);
  useEffect(() => {
    const el = host.current;
    const css = getComputedStyle(el);
    const terminal = new Xterm({
      disableStdin: true,
      cursorBlink: false,
      fontSize: 13,
      minimumContrastRatio: 4.5,
      scrollback: 10000,
      fontFamily:
        "'Geist Mono Variable', 'JetBrains Mono', 'Cascadia Mono', Consolas, Menlo, monospace",
      theme: {
        background: css.getPropertyValue('--terminal-bg').trim(),
        foreground: css.getPropertyValue('--terminal-ink').trim(),
        selectionBackground: '#b17d5144',
      },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(el);
    const sub = terminal.onSelectionChange(() => onSelect(terminal.getSelection()));
    let disposed = false;
    let last;
    function paint(next) {
      if (disposed || !el.clientWidth || !el.clientHeight) return;
      if (last === next) return;
      last = next;
      const content = terminal.cols < 37 ? next.replace('  ➜  ', '').replace('Local: ', '') : next;
      terminal.write('\x1b[?25l\x1b[2J\x1b[H' + content, () => {
        if (disposed || next !== last) return;
        const buffer = terminal.buffer.active,
          grid = el.querySelector('.xterm-screen');
        const line = grid.offsetHeight / terminal.rows,
          width = grid.offsetWidth / terminal.cols;
        position({ top: buffer.cursorY * line, left: buffer.cursorX * width, width, line });
      });
    }
    let current = text;
    screen.current = (value) => {
      current = value;
      paint(value);
    };
    function fitSize() {
      if (disposed || !el.clientWidth || !el.clientHeight) return;
      fit.fit();
      last = null;
      paint(current);
    }
    const observer = new ResizeObserver(fitSize);
    observer.observe(el);
    document.fonts.ready.then(fitSize);
    return () => {
      disposed = true;
      screen.current = null;
      observer.disconnect();
      sub.dispose();
      terminal.dispose();
    };
  }, [onSelect]);
  useEffect(() => {
    screen.current?.(text);
  }, [text]);
  return (
    <div className="tty-wrap console">
      <div className="terminal-canvas tty-surface" ref={host} />
      <div className="tty-targets">
        {cursor &&
          (ready ? (
            <button
              className="tty-link"
              style={{
                top: cursor.top,
                left: Math.max(0, cursor.left - url.length * cursor.width),
                width: url.length * cursor.width,
                height: cursor.line,
              }}
              aria-label={t('在任务浏览器打开 {0}', 'Open {0} in task browser', [url])}
              title={url}
              onClick={preview}
            />
          ) : (
            <i
              className="beam"
              aria-hidden="true"
              style={{
                top: cursor.top,
                left: cursor.left,
                width: cursor.width,
                height: cursor.line,
              }}
            />
          ))}
      </div>
    </div>
  );
}

function Sessions({ remote, at, preview, attach }) {
  const [tabs, setTabs] = useState([1]);
  const [current, setCurrent] = useState(1);
  const [selection, select] = useState('');
  const sequence = useRef(1);
  function choose(n) {
    setCurrent(n);
    select('');
  }
  function add() {
    const n = ++sequence.current;
    setTabs((old) => [...old, n]);
    choose(n);
  }
  function close(n) {
    const next = tabs.filter((tab) => tab !== n);
    setTabs(next);
    if (n === current) choose(next.at(-1));
  }
  return (
    <>
      <div className="shell-actions">
        <button
          onClick={add}
          title={t('新建终端', 'New terminal')}
          aria-label={t('新建终端', 'New terminal')}
        >
          <Icon name="plus" size={16} />
        </button>
        <button
          disabled={!selection}
          onClick={() => {
            attach(selection);
            select('');
          }}
        >
          {t('附加到对话', 'Attach to chat')}
        </button>
      </div>
      {tabs.length ? (
        <>
          <div className="terminal-tabs" role="tablist">
            {tabs.map((n) => (
              <div key={n} data-selected={n === current}>
                <button role="tab" aria-selected={n === current} onClick={() => choose(n)}>
                  Terminal {n}
                </button>
                <button
                  title={t('结束终端', 'Close terminal')}
                  aria-label={t('结束终端', 'Close terminal')}
                  onClick={() => close(n)}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
          </div>
          <div className="terminal-session">
            <Surface
              text={output({ remote, at, blank: current !== 1 })}
              key={current}
              preview={preview}
              ready={current === 1 && (at === null || at >= 34.24)}
              onSelect={select}
            />
            <div className="terminal-status">
              <span>{t('已连接', 'Connected')}</span>
              <span>{t('演示终端', 'Demo terminal')}</span>
            </div>
          </div>
        </>
      ) : (
        <div className="terminal-empty">
          <Icon name="terminal" size={28} />
          <button
            onClick={() => {
              setTabs([1]);
              choose(1);
            }}
          >
            {t('打开终端', 'Open terminal')}
          </button>
        </div>
      )}
    </>
  );
}

export function Terminal({ remote, toggle, preview, at, attach }) {
  return (
    <section
      className="pane terminal terminal-pane"
      aria-label={t('会话终端', 'Conversation terminal')}
    >
      <header className="terminal-toolbar">
        <div className="seg" role="group" aria-label={t('终端运行位置', 'Terminal machine')}>
          <button aria-pressed={!remote} data-node="win-local" onClick={() => toggle(false)}>
            <span className="node-dot" />
            win-local
          </button>
          <button aria-pressed={remote} data-node="linux-us" onClick={() => toggle(true)}>
            <span className="node-dot" />
            SSH · linux-us
          </button>
        </div>
        <span className="terminal-machine-detail">
          {remote ? 'dev@linux-us · bash' : 'win-local · PowerShell'}
        </span>
      </header>
      <Sessions key={String(remote)} {...{ remote, at, preview, attach }} />
    </section>
  );
}
