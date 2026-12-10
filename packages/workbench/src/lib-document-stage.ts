import { diffLines, structuredPatch } from 'diff';
import { createStore, useStore } from './lib-store.ts';

export type StageFileKind = 'markdown' | 'code' | 'image' | 'video' | 'audio' | 'unsupported';

const MARKDOWN_EXT = new Set(['.md', '.mdx', '.markdown']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif']);
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac']);
const CODE_EXT = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.jsonc',
  '.css', '.scss', '.less', '.html', '.htm', '.xml', '.svg',
  '.py', '.rs', '.go', '.java', '.kt', '.swift', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs',
  '.rb', '.php', '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd',
  '.yml', '.yaml', '.toml', '.ini', '.conf', '.sql', '.graphql', '.txt', '.log', '.csv',
]);

function extOf(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}

export function classifyStageFile(filePath: string, previewKind?: string): StageFileKind {
  const ext = extOf(filePath);
  if (MARKDOWN_EXT.has(ext)) return 'markdown';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (CODE_EXT.has(ext) || previewKind === 'text') return 'code';
  return 'unsupported';
}

export function isEditableStageKind(kind: StageFileKind): boolean {
  return kind === 'markdown' || kind === 'code';
}

export function isAnnotatableStageKind(kind: StageFileKind): boolean {
  return kind === 'image' || kind === 'video';
}

export function projectMediaUrl(
  projectId: string,
  filePath: string,
  workspaceId?: string | null,
): string {
  const params = new URLSearchParams({
    project_id: projectId,
    path: filePath,
  });
  if (workspaceId) params.set('workspace_id', workspaceId);
  return `/api/v1/project-media?${params.toString()}`;
}

/**
 * The parts of a Markdown file the WYSIWYG editor cannot round-trip: a UTF-8 BOM, a YAML/TOML
 * front matter block (CommonMark would turn `---` into a rule plus a setext heading), the
 * original line ending style and whether the file ends with a newline. The editor only ever
 * sees `body` (LF line endings); `joinMarkdownEnvelope` restores everything else byte for byte.
 */
export interface MarkdownEnvelope {
  bom: string;
  /** Raw front matter including its delimiters and the blank lines after it, or ''. */
  frontMatter: string;
  eol: '\n' | '\r\n';
  finalNewline: boolean;
  /** LF-normalized Markdown body handed to the editor. */
  body: string;
}

const FRONT_MATTER_PATTERN =
  /^(?:---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)|\+\+\+[ \t]*\r?\n(?:[\s\S]*?\r?\n)?\+\+\+)[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/;

export function splitMarkdownEnvelope(source: string): MarkdownEnvelope {
  const bom = source.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = bom ? source.slice(1) : source;
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  const eol: MarkdownEnvelope['eol'] = crlf > 0 && crlf >= lf ? '\r\n' : '\n';
  const match = FRONT_MATTER_PATTERN.exec(text);
  const frontMatter = match ? match[0] : '';
  const rest = text.slice(frontMatter.length);
  return {
    bom,
    frontMatter,
    eol,
    finalNewline: /\r?\n$/.test(text),
    body: rest.replace(/\r\n?/g, '\n'),
  };
}

/** Rebuild the full file from an edited body, keeping the original envelope intact. */
export function joinMarkdownEnvelope(envelope: MarkdownEnvelope, body: string): string {
  let next = body.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (next && envelope.finalNewline) next += '\n';
  if (envelope.eol === '\r\n') next = next.replace(/\n/g, '\r\n');
  // A front matter block that ended the file without a line break still needs one before a body.
  const separator =
    envelope.frontMatter && next && !/\r?\n$/.test(envelope.frontMatter) ? envelope.eol : '';
  return envelope.bom + envelope.frontMatter + separator + next;
}

export function hasMeaningfulDocumentEdit(baseContent: string, draftContent: string): boolean {
  return baseContent !== draftContent;
}

function splitLinesPreservingOrder(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts;
}

interface LineEdit {
  baseStart: number;
  baseEnd: number;
  replacement: string[];
}

function extractLineEdits(baseLines: readonly string[], targetLines: readonly string[]): LineEdit[] {
  const baseStr = baseLines.length ? baseLines.join('\n') + '\n' : '';
  const targetStr = targetLines.length ? targetLines.join('\n') + '\n' : '';
  const changes = diffLines(baseStr, targetStr);
  const edits: LineEdit[] = [];
  let baseCursor = 0;
  let i = 0;
  while (i < changes.length) {
    const part = changes[i]!;
    if (!part.added && !part.removed) {
      baseCursor += splitLinesPreservingOrder(part.value).length;
      i += 1;
      continue;
    }
    const start = baseCursor;
    let end = baseCursor;
    const replacement: string[] = [];
    while (i < changes.length && (changes[i]!.added || changes[i]!.removed)) {
      const curr = changes[i]!;
      const lines = splitLinesPreservingOrder(curr.value);
      if (curr.removed) {
        end += lines.length;
      } else if (curr.added) {
        replacement.push(...lines);
      }
      i += 1;
    }
    edits.push({ baseStart: start, baseEnd: end, replacement });
    baseCursor = end;
  }
  return edits;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function editsOverlap(a: LineEdit, b: LineEdit): boolean {
  if (a.baseStart === a.baseEnd && b.baseStart === b.baseEnd) {
    return a.baseStart === b.baseStart;
  }
  if (a.baseStart === a.baseEnd) {
    return a.baseStart >= b.baseStart && a.baseStart <= b.baseEnd;
  }
  if (b.baseStart === b.baseEnd) {
    return b.baseStart >= a.baseStart && b.baseStart <= a.baseEnd;
  }
  return a.baseStart < b.baseEnd && b.baseStart < a.baseEnd;
}

export interface ThreeWayMergeResult {
  text: string;
  hasConflicts: boolean;
  conflictCount: number;
  autoMergedHunks: number;
}

/**
 * Deterministic line-based 3-way merge for concurrent user + AI file edits.
 * Non-overlapping edits auto-merge cleanly; overlapping divergent edits emit standard conflict blocks.
 */
export function threeWayMerge(base: string, mine: string, theirs: string): ThreeWayMergeResult {
  const eol = mine.includes('\r\n') || (!mine.includes('\n') && base.includes('\r\n')) ? '\r\n' : '\n';
  const trailingNewline = mine.endsWith('\n') || theirs.endsWith('\n') || base.endsWith('\n');
  if (mine === theirs) {
    return { text: mine, hasConflicts: false, conflictCount: 0, autoMergedHunks: 0 };
  }
  if (base === mine) {
    return { text: theirs, hasConflicts: false, conflictCount: 0, autoMergedHunks: 1 };
  }
  if (base === theirs) {
    return { text: mine, hasConflicts: false, conflictCount: 0, autoMergedHunks: 1 };
  }

  const baseLines = splitLinesPreservingOrder(base);
  const mineLines = splitLinesPreservingOrder(mine);
  const theirsLines = splitLinesPreservingOrder(theirs);

  const mineEdits = extractLineEdits(baseLines, mineLines);
  const theirsEdits = extractLineEdits(baseLines, theirsLines);

  const out: string[] = [];
  let basePos = 0;
  let mi = 0;
  let ti = 0;
  let conflictCount = 0;
  let autoMergedHunks = 0;

  while (mi < mineEdits.length || ti < theirsEdits.length) {
    const m = mineEdits[mi];
    const t = theirsEdits[ti];

    if (m && (!t || (m.baseEnd <= t.baseStart && !editsOverlap(m, t)))) {
      while (basePos < m.baseStart) out.push(baseLines[basePos++]!);
      out.push(...m.replacement);
      basePos = m.baseEnd;
      mi += 1;
      autoMergedHunks += 1;
      continue;
    }

    if (t && (!m || (t.baseEnd <= m.baseStart && !editsOverlap(m, t)))) {
      while (basePos < t.baseStart) out.push(baseLines[basePos++]!);
      out.push(...t.replacement);
      basePos = t.baseEnd;
      ti += 1;
      autoMergedHunks += 1;
      continue;
    }

    // Collect maximal overlapping cluster from both sides.
    let clusterStart = Math.min(m!.baseStart, t!.baseStart);
    let clusterEnd = Math.max(m!.baseEnd, t!.baseEnd);
    const mGroup: LineEdit[] = [];
    const tGroup: LineEdit[] = [];
    let grew = true;
    while (grew) {
      grew = false;
      while (mi < mineEdits.length) {
        const next = mineEdits[mi]!;
        if (next.baseStart <= clusterEnd && (next.baseStart < clusterEnd || next.baseEnd === clusterEnd || next.baseStart === clusterStart)) {
          mGroup.push(next);
          clusterStart = Math.min(clusterStart, next.baseStart);
          clusterEnd = Math.max(clusterEnd, next.baseEnd);
          mi += 1;
          grew = true;
        } else {
          break;
        }
      }
      while (ti < theirsEdits.length) {
        const next = theirsEdits[ti]!;
        if (next.baseStart <= clusterEnd && (next.baseStart < clusterEnd || next.baseEnd === clusterEnd || next.baseStart === clusterStart)) {
          tGroup.push(next);
          clusterStart = Math.min(clusterStart, next.baseStart);
          clusterEnd = Math.max(clusterEnd, next.baseEnd);
          ti += 1;
          grew = true;
        } else {
          break;
        }
      }
    }

    while (basePos < clusterStart) out.push(baseLines[basePos++]!);

    const reconstruct = (group: readonly LineEdit[]) => {
      const seg: string[] = [];
      let pos = clusterStart;
      for (const edit of group) {
        while (pos < edit.baseStart) seg.push(baseLines[pos++]!);
        seg.push(...edit.replacement);
        pos = edit.baseEnd;
      }
      while (pos < clusterEnd) seg.push(baseLines[pos++]!);
      return seg;
    };

    const mineSeg = reconstruct(mGroup);
    const theirsSeg = reconstruct(tGroup);
    if (arraysEqual(mineSeg, theirsSeg)) {
      out.push(...mineSeg);
      autoMergedHunks += 1;
    } else {
      conflictCount += 1;
      out.push('<<<<<<< 我的修改');
      out.push(...mineSeg);
      out.push('=======');
      out.push(...theirsSeg);
      out.push('>>>>>>> AI 修改');
    }
    basePos = clusterEnd;
  }

  while (basePos < baseLines.length) out.push(baseLines[basePos++]!);

  const joined = out.join(eol);
  const text = out.length > 0 && trailingNewline ? joined + eol : joined;
  return {
    text,
    hasConflicts: conflictCount > 0,
    conflictCount,
    autoMergedHunks,
  };
}

export interface DocumentEditSummary {
  path: string;
  additions: number;
  deletions: number;
  excerpt: string;
  promptBlock: string;
}

export function buildDocumentEditSummary(
  filePath: string,
  before: string,
  after: string,
  maxExcerptChars = 1400,
): DocumentEditSummary | null {
  if (before === after) return null;
  const patch = structuredPatch(filePath, filePath, before, after, 'before', 'after', { context: 2 });
  let additions = 0;
  let deletions = 0;
  const lines: string[] = [];
  for (const hunk of patch.hunks) {
    lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
      else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
      lines.push(line);
    }
  }
  const rawExcerpt = lines.join('\n');
  const excerpt =
    rawExcerpt.length > maxExcerptChars
      ? rawExcerpt.slice(0, maxExcerptChars).trimEnd() + '\n…(diff truncated)'
      : rawExcerpt;
  const header = `用户在编辑器中修改了 ${filePath}（+${additions} −${deletions}）`;
  const promptBlock = excerpt ? `${header}\n\`\`\`diff\n${excerpt}\n\`\`\`` : header;
  return { path: filePath, additions, deletions, excerpt, promptBlock };
}

export type AnnotationTool = 'rect' | 'arrow' | 'pen' | 'pin';

interface AnnotationBase {
  id: string;
  number: number;
  note: string;
  timeSeconds?: number;
}

export interface RectAnnotation extends AnnotationBase {
  kind: 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ArrowAnnotation extends AnnotationBase {
  kind: 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PenAnnotation extends AnnotationBase {
  kind: 'pen';
  points: Array<{ x: number; y: number }>;
}

export interface PinAnnotation extends AnnotationBase {
  kind: 'pin';
  x: number;
  y: number;
}

export type MediaAnnotation =
  | RectAnnotation
  | ArrowAnnotation
  | PenAnnotation
  | PinAnnotation;

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(0, Math.min(1, value));
  return Math.round(clamped * 10000) / 10000;
}

export function formatTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const totalTenths = Math.round(safe * 10);
  const tenths = totalTenths % 10;
  const totalSecs = Math.floor(totalTenths / 10);
  const secs = totalSecs % 60;
  const totalMins = Math.floor(totalSecs / 60);
  const mins = totalMins % 60;
  const hours = Math.floor(totalMins / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}.${tenths}`;
}

function fmtCoord(n: number): string {
  return clampUnit(n).toFixed(2);
}

export function serializeAnnotationsBlock(
  filePath: string,
  annotations: readonly MediaAnnotation[],
): string {
  if (!annotations.length) return '';
  const escapedPath = filePath.replaceAll('"', '&quot;');
  const lines = annotations.map((item, idx) => {
    const num = item.number || idx + 1;
    const note = item.note.trim() || '（无文字说明）';
    const timeTag =
      typeof item.timeSeconds === 'number' && Number.isFinite(item.timeSeconds)
        ? `[${formatTimecode(item.timeSeconds)}] `
        : '';
    if (item.kind === 'rect') {
      return `${num}. ${timeTag}[框选 x=${fmtCoord(item.x)} y=${fmtCoord(item.y)} w=${fmtCoord(item.w)} h=${fmtCoord(item.h)}] ${note}`;
    }
    if (item.kind === 'arrow') {
      return `${num}. ${timeTag}[箭头 x1=${fmtCoord(item.x1)} y1=${fmtCoord(item.y1)} → x2=${fmtCoord(item.x2)} y2=${fmtCoord(item.y2)}] ${note}`;
    }
    if (item.kind === 'pen') {
      const xs = item.points.map((p) => p.x);
      const ys = item.points.map((p) => p.y);
      const minX = xs.length ? Math.min(...xs) : 0;
      const minY = ys.length ? Math.min(...ys) : 0;
      const maxX = xs.length ? Math.max(...xs) : 0;
      const maxY = ys.length ? Math.max(...ys) : 0;
      return `${num}. ${timeTag}[画笔 x=${fmtCoord(minX)} y=${fmtCoord(minY)} w=${fmtCoord(maxX - minX)} h=${fmtCoord(maxY - minY)}] ${note}`;
    }
    return `${num}. ${timeTag}[标注点 x=${fmtCoord(item.x)} y=${fmtCoord(item.y)}] ${note}`;
  });
  return `<crossnode_annotations file="${escapedPath}">\n${lines.join('\n')}\n</crossnode_annotations>`;
}

/**
 * Renders normalized 0-1 annotations onto a PNG Blob of the source image or paused video frame.
 */
export async function renderAnnotatedMediaToBlob(
  source: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement,
  annotations: readonly MediaAnnotation[],
): Promise<Blob> {
  const width =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth || source.width
        : source.width;
  const height =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight || source.height
        : source.height;
  if (!width || !height) {
    throw new Error('Media dimensions are unavailable for snapshot export.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');
  ctx.drawImage(source, 0, 0, width, height);

  const scale = Math.max(1, Math.min(width, height) / 640);
  const strokeColor = '#d95f3b';
  const strokeWidth = Math.max(2, Math.round(2.5 * scale));
  const pinRadius = Math.max(9, Math.round(10 * scale));

  const drawPin = (px: number, py: number, num: number) => {
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, pinRadius, 0, Math.PI * 2);
    ctx.fillStyle = strokeColor;
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, scale * 1.5);
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(11 * scale)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(num), px, py + 0.5);
    ctx.restore();
  };

  for (let i = 0; i < annotations.length; i += 1) {
    const item = annotations[i]!;
    const num = item.number || i + 1;
    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.fillStyle = 'rgba(217, 95, 59, 0.14)';
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (item.kind === 'rect') {
      const rx = item.x * width;
      const ry = item.y * height;
      const rw = item.w * width;
      const rh = item.h * height;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      drawPin(rx, ry, num);
    } else if (item.kind === 'arrow') {
      const x1 = item.x1 * width;
      const y1 = item.y1 * height;
      const x2 = item.x2 * width;
      const y2 = item.y2 * height;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(10, 12 * scale);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
      ctx.stroke();
      drawPin(x1, y1, num);
    } else if (item.kind === 'pen' && item.points.length > 0) {
      ctx.beginPath();
      const first = item.points[0]!;
      ctx.moveTo(first.x * width, first.y * height);
      for (let p = 1; p < item.points.length; p += 1) {
        const pt = item.points[p]!;
        ctx.lineTo(pt.x * width, pt.y * height);
      }
      ctx.stroke();
      drawPin(first.x * width, first.y * height, num);
    } else if (item.kind === 'pin') {
      drawPin(item.x * width, item.y * height, num);
    }
    ctx.restore();
  }

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode annotated snapshot as PNG.'));
      },
      'image/png',
    );
  });
}

const DRAFT_STORAGE_PREFIX = 'crossnode.stage.annotations.v1:';

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadStageAnnotationDraft(
  conversationId: string,
  filePath: string,
): MediaAnnotation[] {
  const store = storage();
  if (!store || !conversationId) return [];
  try {
    const raw = store.getItem(DRAFT_STORAGE_PREFIX + conversationId);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Record<string, MediaAnnotation[]>;
    const list = parsed?.[filePath];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveStageAnnotationDraft(
  conversationId: string,
  filePath: string,
  annotations: readonly MediaAnnotation[],
): void {
  const store = storage();
  if (!store || !conversationId) return;
  try {
    const raw = store.getItem(DRAFT_STORAGE_PREFIX + conversationId);
    const parsed: Record<string, MediaAnnotation[]> = raw ? JSON.parse(raw) : {};
    if (annotations.length === 0) {
      delete parsed[filePath];
    } else {
      parsed[filePath] = [...annotations];
    }
    if (Object.keys(parsed).length === 0) {
      store.removeItem(DRAFT_STORAGE_PREFIX + conversationId);
    } else {
      store.setItem(DRAFT_STORAGE_PREFIX + conversationId, JSON.stringify(parsed));
    }
  } catch {
    // Ignore storage quota or serialization errors.
  }
}

export function clearStageAnnotationDraft(conversationId: string, filePath?: string): void {
  const store = storage();
  if (!store || !conversationId) return;
  if (!filePath) {
    try {
      store.removeItem(DRAFT_STORAGE_PREFIX + conversationId);
    } catch {}
    return;
  }
  saveStageAnnotationDraft(conversationId, filePath, []);
}

export interface DocumentStageState {
  open: boolean;
  conversationId: string | null;
  filePath: string | null;
  kind: StageFileKind | null;
  dirty: boolean;
}

const INITIAL_STAGE_STATE: DocumentStageState = {
  open: false,
  conversationId: null,
  filePath: null,
  kind: null,
  dirty: false,
};

export const documentStageStore = createStore<DocumentStageState>(INITIAL_STAGE_STATE);

export function useDocumentStageState(): DocumentStageState {
  return useStore(documentStageStore);
}

export function setDocumentStageState(patch: Partial<DocumentStageState>): void {
  documentStageStore.set({ ...documentStageStore.get(), ...patch });
}

export function resetDocumentStageState(): void {
  documentStageStore.set(INITIAL_STAGE_STATE);
}

export const STAGE_HANDOFF_EVENT = 'crossnode:stage-handoff';

export interface StageHandoffPayload {
  conversationId: string;
  filePath: string;
  promptText: string;
  attachmentFile?: File;
}

export function dispatchStageHandoff(payload: StageHandoffPayload): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<StageHandoffPayload>(STAGE_HANDOFF_EVENT, { detail: payload }));
}
