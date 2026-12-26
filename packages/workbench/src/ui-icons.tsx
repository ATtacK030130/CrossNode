import type { ReactNode, SVGProps } from 'react';
import type { Tone } from './lib-labels.ts';

/**
 * 20x20 optical-grid icon set inspired by Claude Code Desktop (CCD):
 * consistent stroke weight, rounded geometric corners, crisp filled optical dots,
 * and balanced visual bounding boxes across enclosed and open glyphs.
 */
const glyphs = {
  tasks: (
    <path d="M4.5 16.75V3.5M4.5 4h9.65a.75.75 0 0 1 .65 1.12L13.15 8l1.65 2.88a.75.75 0 0 1-.65 1.12H4.5" />
  ),
  records: (
    <>
      <circle cx="3.6" cy="5.5" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="3.6" cy="10" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="3.6" cy="14.5" r="1.05" fill="currentColor" stroke="none" />
      <path d="M7.25 5.5h9.5M7.25 10h9.5M7.25 14.5h9.5" />
    </>
  ),
  history: (
    <path d="M3.25 10a6.75 6.75 0 1 0 1.98-4.77L3.25 7.2M3.25 3.75V7.2h3.45M10 6.5V10l2.5 1.75" />
  ),
  usage: (
    <>
      <path d="M3.25 16.25h13.5" />
      <rect x="4.5" y="10.25" width="2.6" height="6" rx="0.9" />
      <rect x="8.7" y="4.25" width="2.6" height="12" rx="0.9" />
      <rect x="12.9" y="7.5" width="2.6" height="8.75" rx="0.9" />
    </>
  ),
  gauge: <path d="M4.6 15.25a7 7 0 1 1 10.8 0M10 11.25l2.9-3.4" />,
  rewind: (
    <path d="M3.5 10.25a6.5 6.5 0 1 0 1.9-4.6L3.5 7.5M3.5 4v3.5H7" />
  ),
  file: (
    <>
      <path d="M11.25 2.75H5.75A1.75 1.75 0 0 0 4 4.5v11a1.75 1.75 0 0 0 1.75 1.75h8.5A1.75 1.75 0 0 0 16 15.5V7.5l-4.75-4.75Z" />
      <path d="M11 2.75V6.5a1 1 0 0 0 1 1h4" />
    </>
  ),
  folder: (
    <path d="M2.75 6a1.75 1.75 0 0 1 1.75-1.75h3.05c.54 0 1.05.24 1.38.66l.74.93c.24.3.6.48.99.48h4.84a1.75 1.75 0 0 1 1.75 1.75v6.18A1.75 1.75 0 0 1 15.5 16H4.5a1.75 1.75 0 0 1-1.75-1.75V6Z" />
  ),
  folderOpen: (
    <path d="M2.75 14.5V6a1.75 1.75 0 0 1 1.75-1.75h3.05c.54 0 1.05.24 1.38.66l.74.93c.24.3.6.48.99.48h3.84a1.5 1.5 0 0 1 1.5 1.5v1.43M2.75 14.5l1.55-4.35a1.5 1.5 0 0 1 1.41-1h10.45a1 1 0 0 1 .94 1.34l-1.35 4.26a1.75 1.75 0 0 1-1.66 1.25H4.25a1.5 1.5 0 0 1-1.5-1.5Z" />
  ),
  globe: (
    <>
      <circle cx="10" cy="10" r="7" />
      <ellipse cx="10" cy="10" rx="2.9" ry="7" />
      <path d="M3 10h14" />
    </>
  ),
  sort: (
    <path d="M6.75 15.5V4.5M4 7.25 6.75 4.5 9.5 7.25M13.25 4.5v11M10.5 12.75l2.75 2.75L16 12.75" />
  ),
  external: (
    <path d="M11.75 3.75h4.5v4.5M16.25 3.75 9.5 10.5M15.25 11.75v3a1.5 1.5 0 0 1-1.5 1.5h-8.5a1.5 1.5 0 0 1-1.5-1.5v-8.5a1.5 1.5 0 0 1 1.5-1.5h3" />
  ),
  expand: (
    <path d="M12.25 3.75h4v4M16.25 3.75 11.5 8.5M7.75 16.25h-4v-4M3.75 16.25 8.5 11.5" />
  ),
  shrink: (
    <path d="M16 4l-4.5 4.5M11.5 4.75v3.75h3.75M4 16l4.5-4.5M8.5 15.25V11.5H4.75" />
  ),
  split: (
    <>
      <rect x="3" y="3.5" width="14" height="13" rx="2.5" />
      <path d="M10 3.5v13" />
    </>
  ),
  pin: (
    <path d="M12.75 3.75 16.25 7.25l-2.3 2.3.55 3.1-2.55-2.55-4.2 4.2-2-2 4.2-4.2L7.4 5.55l3.1.55 2.25-2.35ZM7.75 12.25 3.75 16.25" />
  ),
  wrap: (
    <path d="M3.25 5.25h13.5M3.25 10h10.75a2.5 2.5 0 0 1 0 5h-4.5M11.25 13.25 9.5 15l1.75 1.75M3.25 15h3.5" />
  ),
  code: <path d="M7 6.25 3.25 10 7 13.75M13 6.25 16.75 10 13 13.75" />,
  diff: (
    <>
      <rect x="3" y="3" width="14" height="14" rx="3" />
      <path d="M10 6.6v4M8 8.6h4M8 13.4h4" />
    </>
  ),
  download: (
    <path d="M10 3.5v9M6.5 9.25 10 12.75l3.5-3.5M3.75 13.75v1a1.75 1.75 0 0 0 1.75 1.75h9a1.75 1.75 0 0 0 1.75-1.75v-1" />
  ),
  upload: (
    <path d="M10 12.75v-9M6.5 7 10 3.5 13.5 7M3.75 13.75v1a1.75 1.75 0 0 0 1.75 1.75h9a1.75 1.75 0 0 0 1.75-1.75v-1" />
  ),
  share: (
    <>
      <circle cx="14.75" cy="4.75" r="2.15" />
      <circle cx="5.25" cy="10" r="2.15" />
      <circle cx="14.75" cy="15.25" r="2.15" />
      <path d="M7.15 8.95 12.85 5.8M7.15 11.05l5.7 3.15" />
    </>
  ),
  lock: (
    <>
      <rect x="4.25" y="9" width="11.5" height="7.75" rx="2" />
      <path d="M6.75 9V6.75a3.25 3.25 0 0 1 6.5 0V9M10 12.25v1.75" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="3.5" width="14" height="13" rx="2.5" />
      <path d="M3.5 13.75 7.5 9.75l3.25 3.25 2.25-2.25 3.5 3.5" />
      <circle cx="13.25" cy="7.5" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  branch: (
    <>
      <circle cx="5.75" cy="5.25" r="1.85" />
      <circle cx="14.25" cy="5.25" r="1.85" />
      <circle cx="5.75" cy="14.75" r="1.85" />
      <path d="M5.75 7.1v5.8M14.25 7.1v.9a3.5 3.5 0 0 1-3.5 3.5H5.75" />
    </>
  ),
  agents: (
    <>
      <rect x="3.25" y="5.5" width="13.5" height="10.5" rx="3" />
      <path d="M10 3v2.5" />
      <circle cx="7.5" cy="10.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="10.5" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  person: (
    <>
      <circle cx="10" cy="6.75" r="3" />
      <path d="M4.25 16.5c.65-2.9 2.75-4.5 5.75-4.5s5.1 1.6 5.75 4.5" />
    </>
  ),
  squads: (
    <>
      <circle cx="7.75" cy="6.75" r="2.6" />
      <path d="M2.75 16.25c.55-2.6 2.35-4 5-4s4.45 1.4 5 4" />
      <path d="M13.25 4.5a2.5 2.5 0 0 1 0 4.5M14.75 12.6c1.55.5 2.55 1.75 2.85 3.65" />
    </>
  ),
  nodes: (
    <>
      <circle cx="10" cy="4.75" r="1.9" />
      <circle cx="5" cy="14.75" r="1.9" />
      <circle cx="15" cy="14.75" r="1.9" />
      <path d="M9.15 6.45 5.85 13.05M10.85 6.45l3.3 6.6M6.9 14.75h6.2" />
    </>
  ),
  extensions: (
    <>
      <rect x="3.25" y="3.25" width="5.5" height="5.5" rx="1.4" />
      <rect x="3.25" y="11.25" width="5.5" height="5.5" rx="1.4" />
      <rect x="11.25" y="11.25" width="5.5" height="5.5" rx="1.4" />
      <rect x="11.5" y="3" width="5.25" height="5.25" rx="1.4" transform="rotate(12 14.125 5.625)" />
    </>
  ),
  system: (
    <>
      <circle cx="10" cy="10" r="2.5" />
      <path d="M15.85 11.25a1.25 1.25 0 0 0 .25 1.38l.05.05a1.5 1.5 0 1 1-2.12 2.12l-.05-.05a1.25 1.25 0 0 0-1.38-.25 1.25 1.25 0 0 0-.75 1.14v.11a1.5 1.5 0 0 1-3 0v-.06a1.25 1.25 0 0 0-.82-1.14 1.25 1.25 0 0 0-1.38.25l-.05.05a1.5 1.5 0 1 1-2.12-2.12l.05-.05a1.25 1.25 0 0 0 .25-1.38 1.25 1.25 0 0 0-1.14-.75h-.14a1.5 1.5 0 0 1 0-3h.06a1.25 1.25 0 0 0 1.14-.82 1.25 1.25 0 0 0-.25-1.38l-.05-.05a1.5 1.5 0 1 1 2.12-2.12l.05.05a1.25 1.25 0 0 0 1.38.25h.06a1.25 1.25 0 0 0 .75-1.14v-.14a1.5 1.5 0 0 1 3 0v.06a1.25 1.25 0 0 0 .75 1.14 1.25 1.25 0 0 0 1.38-.25l.05-.05a1.5 1.5 0 1 1 2.12 2.12l-.05.05a1.25 1.25 0 0 0-.25 1.38v.06a1.25 1.25 0 0 0 1.14.75h.14a1.5 1.5 0 0 1 0 3h-.06a1.25 1.25 0 0 0-1.14.75Z" />
    </>
  ),
  manage: (
    <>
      <path d="M3.25 6.25h6.6M13.65 6.25h3.1M3.25 13.75h3.1M10.15 13.75h6.6" />
      <circle cx="11.75" cy="6.25" r="1.9" />
      <circle cx="8.25" cy="13.75" r="1.9" />
    </>
  ),
  plus: <path d="M10 4.25v11.5M4.25 10h11.5" />,
  back: <path d="M12.25 4.75 7 10l5.25 5.25" />,
  close: <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" />,
  more: (
    <>
      <circle cx="4.5" cy="10" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="10" cy="10" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="10" r="1.15" fill="currentColor" stroke="none" />
    </>
  ),
  refresh: (
    <path d="M16.5 9.25A6.5 6.5 0 0 0 5.1 5.65L3.5 7.25M3.5 4v3.25h3.25M3.5 10.75a6.5 6.5 0 0 0 11.4 3.6l1.6-1.6M16.5 16v-3.25h-3.25" />
  ),
  sun: (
    <>
      <circle cx="10" cy="10" r="3.25" />
      <path d="M10 2.75v1.5M10 15.75v1.5M4.87 4.87l1.06 1.06M14.07 14.07l1.06 1.06M2.75 10h1.5M15.75 10h1.5M4.87 15.13l1.06-1.06M14.07 5.93l1.06-1.06" />
    </>
  ),
  moon: (
    <path d="M16.25 11.85A6.5 6.5 0 0 1 8.15 3.75a6.5 6.5 0 1 0 8.1 8.1Z" />
  ),
  auto: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 3a7 7 0 0 0 0 14V3Z" fill="currentColor" stroke="none" />
    </>
  ),
  alert: (
    <>
      <path d="M8.72 3.88 2.78 14.2a1.5 1.5 0 0 0 1.28 2.3h11.88a1.5 1.5 0 0 0 1.28-2.3L11.28 3.88a1.5 1.5 0 0 0-2.56 0Z" />
      <path d="M10 7.75v3.5" />
      <circle cx="10" cy="13.85" r="0.95" fill="currentColor" stroke="none" />
    </>
  ),
  info: (
    <>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M10 9.5v4.25" />
      <circle cx="10" cy="6.65" r="0.95" fill="currentColor" stroke="none" />
    </>
  ),
  check: <path d="M4.5 10.5 8.25 14.25 15.75 6" />,
  pause: (
    <>
      <rect x="5.5" y="4.75" width="2.75" height="10.5" rx="1" />
      <rect x="11.75" y="4.75" width="2.75" height="10.5" rx="1" />
    </>
  ),
  play: (
    <path d="M6.25 4.9c0-.76.83-1.23 1.48-.83l8.15 5.1c.6.38.6 1.28 0 1.66l-8.15 5.1c-.65.4-1.48-.07-1.48-.83V4.9Z" />
  ),
  stop: <rect x="5" y="5" width="10" height="10" rx="2.25" />,
  send: (
    <path d="M16.5 3.5 9.25 10.75M16.5 3.5l-4.5 13-2.75-5.75L3.5 8l13-4.5Z" />
  ),
  mail: (
    <>
      <rect x="2.75" y="4.5" width="14.5" height="11" rx="2.25" />
      <path d="M3.5 6.25 10 10.75l6.5-4.5" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 10c1.6-3.1 4.4-5 7.5-5s5.9 1.9 7.5 5c-1.6 3.1-4.4 5-7.5 5s-5.9-1.9-7.5-5Z" />
      <circle cx="10" cy="10" r="2.15" />
    </>
  ),
  shield: (
    <path d="M10 2.75 4 5.15v4.35c0 3.7 2.45 6.85 6 8.25 3.55-1.4 6-4.55 6-8.25V5.15L10 2.75Z" />
  ),
  terminal: <path d="M3.75 6.25 8 10l-4.25 3.75M10.25 14h6" />,
  chev: <path d="M7.75 4.75 13 10l-5.25 5.25" />,
  arrowDown: <path d="M10 4.25v11.5M5.5 11.25 10 15.75l4.5-4.5" />,
  arrowUp: <path d="M10 15.75V4.25M5.5 8.75 10 4.25l4.5 4.5" />,
  quote: <path d="M4.25 5.25h11.5M8.25 10h7.5M8.25 14.75h7.5M4.25 9.25v5.5" />,
  link: (
    <path d="M8.5 11.5a3.25 3.25 0 0 0 4.6 0l2.25-2.25a3.25 3.25 0 0 0-4.6-4.6l-1.1 1.1M11.5 8.5a3.25 3.25 0 0 0-4.6 0L4.65 10.75a3.25 3.25 0 0 0 4.6 4.6l1.1-1.1" />
  ),
  unlink: (
    <path d="M10.75 6.25l1.5-1.5a3.25 3.25 0 0 1 4.6 4.6l-1.5 1.5M9.25 13.75l-1.5 1.5a3.25 3.25 0 0 1-4.6-4.6l1.5-1.5M3.25 3.25l13.5 13.5" />
  ),
  copy: (
    <>
      <rect x="7.25" y="7.25" width="9.5" height="9.5" rx="2" />
      <path d="M12.75 7.25v-2a2 2 0 0 0-2-2h-5.5a2 2 0 0 0-2 2v5.5a2 2 0 0 0 2 2h2" />
    </>
  ),
  rename: (
    <path d="M12.75 3.85a1.85 1.85 0 0 1 2.62 2.62l-7.9 7.9-3.47.88.88-3.47 7.87-7.93ZM11.25 5.35l2.62 2.62M11.25 16.5h5.5" />
  ),
  archive: (
    <>
      <rect x="2.75" y="3.5" width="14.5" height="3.5" rx="1.25" />
      <path d="M4 7v7.5a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7M8 10.75h4" />
    </>
  ),
  trash: (
    <path d="M3.75 5.75h12.5M7.5 5.75V4.25a1.25 1.25 0 0 1 1.25-1.25h2.5a1.25 1.25 0 0 1 1.25 1.25v1.5M5.25 5.75l.85 9.65a1.75 1.75 0 0 0 1.74 1.6h4.32a1.75 1.75 0 0 0 1.74-1.6l.85-9.65M8.5 9.25v4.5M11.5 9.25v4.5" />
  ),
  flag: (
    <path d="M4.75 16.75V3.75M4.75 4.25c2.25-1 4.25 1 6.5 0 1.5-.65 2.75-.35 4 .25v7c-1.25-.6-2.5-.9-4-.25-2.25 1-4.25-1-6.5 0" />
  ),
  key: (
    <>
      <circle cx="12.75" cy="7.25" r="3.25" />
      <path d="M10.4 9.6 3.75 16.25M5.5 14.5l1.75 1.75M7.75 12.25 9.5 14" />
    </>
  ),
  scale: (
    <path d="M10 3.5v13M5.5 16.5h9M4.5 6.5h11M5.5 6.5 3.25 11.5a2.4 2.4 0 0 0 4.5 0L5.5 6.5ZM14.5 6.5l-2.25 5a2.4 2.4 0 0 0 4.5 0l-2.25-5Z" />
  ),
  undo: (
    <path d="M7.5 11.25 4 7.75l3.5-3.5M4 7.75h7.75a4.25 4.25 0 0 1 0 8.5H9.25" />
  ),
  search: (
    <>
      <circle cx="9" cy="9" r="5.5" />
      <path d="M13 13l3.75 3.75" />
    </>
  ),
  thumbUp: (
    <path d="M6.25 9v7.5M12.25 5.4l-.8 3.1h4.1a1.5 1.5 0 0 1 1.46 1.85l-1.2 5a1.5 1.5 0 0 1-1.46 1.15H4.25A1.5 1.5 0 0 1 2.75 15V10.5A1.5 1.5 0 0 1 4.25 9h1.6a1.5 1.5 0 0 0 1.35-.85l2.2-4.4a1.95 1.95 0 0 1 2.85 1.65Z" />
  ),
  sideQuestion: (
    <>
      <path d="M3.5 5.25A2.25 2.25 0 0 1 5.75 3h8.5a2.25 2.25 0 0 1 2.25 2.25v6.5A2.25 2.25 0 0 1 14.25 14H8.5l-3.75 2.75V14A2.25 2.25 0 0 1 3.5 11.75v-6.5Z" />
      <path d="M7 7.5h6M7 10.25h3.75" />
    </>
  ),
  target: (
    <>
      <path d="M3.5 7V5.25A1.75 1.75 0 0 1 5.25 3.5H7M13 3.5h1.75A1.75 1.75 0 0 1 16.5 5.25V7M3.5 13v1.75A1.75 1.75 0 0 0 5.25 16.5H7" />
      <path d="M10.5 10.5 16.5 12.6l-2.6 1.1-1.1 2.6-2.3-5.8Z" />
    </>
  ),
  laptop: (
    <>
      <rect x="3.75" y="4.5" width="12.5" height="8.75" rx="1.75" />
      <path d="M2.25 15.5h15.5" />
    </>
  ),
  panelLeft: (
    <>
      <rect x="2.75" y="3.5" width="14.5" height="13" rx="2.25" />
      <path d="M7.25 3.5v13" />
    </>
  ),
  panelRight: (
    <>
      <rect x="2.75" y="3.5" width="14.5" height="13" rx="2.25" />
      <path d="M12.75 3.5v13" />
    </>
  ),
  commit: (
    <>
      <circle cx="10" cy="10" r="2.75" />
      <path d="M2.75 10h4.5M12.75 10h4.5" />
    </>
  ),
  bolt: <path d="M11.15 2.75 4.85 11h4.65l-.65 6.25L15.15 9H10.5l.65-6.25Z" />,
  memory: (
    <>
      <path d="M5 3.5h10a1.5 1.5 0 0 1 1.5 1.5v11.5l-6.5-3.25L3.5 16.5V5A1.5 1.5 0 0 1 5 3.5Z" />
      <path d="M7.25 7.25h5.5M7.25 10h3.5" />
    </>
  ),
  plugin: (
    <path d="M8 5.25a2 2 0 1 1 4 0h2.75A1.25 1.25 0 0 1 16 6.5v2.75a2 2 0 1 0 0 4V16a1.25 1.25 0 0 1-1.25 1.25H12a2 2 0 1 0-4 0H5.25A1.25 1.25 0 0 1 4 16V6.5a1.25 1.25 0 0 1 1.25-1.25H8Z" />
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof glyphs;
export const isIconName = (name: string): name is IconName => Object.hasOwn(glyphs, name);

export function Icon({
  name,
  size = 18,
  ...rest
}: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {glyphs[name]}
    </svg>
  );
}

/** Shape carries status so colour is never the only cue. */
export function Glyph({ tone }: { tone: Tone }) {
  const common = { className: 'glyph', viewBox: '0 0 12 12', 'aria-hidden': true } as const;
  switch (tone) {
    case 'active':
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="3.4" fill="currentColor" />
        </svg>
      );
    case 'wait':
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M6 2a4 4 0 0 0 0 8Z" fill="currentColor" />
        </svg>
      );
    case 'ended':
      return (
        <svg {...common}>
          <path d="M6 1.6 10.4 6 6 10.4 1.6 6Z" fill="currentColor" />
        </svg>
      );
    case 'accepted':
      return (
        <svg {...common}>
          <path
            d="M2.4 6.3 5 8.8l4.8-5.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'bad':
      return (
        <svg {...common}>
          <path
            d="M3 3l6 6M9 3 3 9"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'unknown':
      return (
        <svg {...common}>
          <circle
            cx="6"
            cy="6"
            r="4.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeDasharray="2 1.6"
          />
          <path
            d="M4.7 4.8a1.4 1.4 0 1 1 1.9 1.3c-.4.2-.6.5-.6.9M6 8.6h.01"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'plum':
      return (
        <svg {...common}>
          <path d="M3 11V1.5M3 2h6L7.6 4 9 6H3" fill="currentColor" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
  }
}

export function Mark({ size = 26 }: { size?: number }) {
  // Two nodes handing a baton across a gap — the product's relay idea.
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="9" cy="20" r="6" fill="var(--persimmon)" />
      <circle cx="23" cy="12" r="6" fill="var(--plum)" />
      <rect
        x="11"
        y="14.2"
        width="10"
        height="3.6"
        rx="1.8"
        fill="var(--ink)"
        transform="rotate(-34 16 16)"
      />
      <circle cx="7.4" cy="19" r="1.1" fill="#2a211a" />
      <circle cx="10.6" cy="19" r="1.1" fill="#2a211a" />
    </svg>
  );
}
