import type { Data } from './lib-api.ts';

type TaskBrowserTab = Data<'task_browsers.list'>['tabs'][number];

/** Matches `webKinds` in packages/coordinator/src/file-preview-read.ts (active HTML only; PDF/media/SVG/DOCX preview inline in Files). */
export const WEB_PREVIEW_EXTENSIONS = new Set([
  '.html',
  '.htm',
]);

export function pathExtension(filePath: string): string {
  const cleaned = filePath.trim().replace(/[?#].*$/, '').replace(/[\\/]+$/, '');
  const name = cleaned.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/** Whether plain-clicking this project file should route directly to the Browser panel. */
export function isBrowserPreviewFilePath(filePath: string): boolean {
  return WEB_PREVIEW_EXTENSIONS.has(pathExtension(filePath));
}

function isWindowsFileUrlPath(pathname: string): boolean {
  return /^\/[A-Za-z](?::|%3[Aa])\//.test(pathname);
}

function isWindowsAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value);
}

function normalizeRelativeSlashes(value: string): string {
  return value.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
}

function normalizeEncodedPathname(pathname: string, caseless: boolean): string | null {
  const segments = pathname.split('/');
  const normalized: string[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segments[index]);
    } catch {
      return null;
    }
    if (caseless && index === 1 && /^[A-Za-z]:$/.test(decoded)) {
      normalized.push(decoded.toLowerCase());
    } else {
      normalized.push(encodeURIComponent(caseless ? decoded.toLowerCase() : decoded));
    }
  }
  return normalized.join('/');
}

/**
 * Canonical identity key for a local `file:///` URL (ignoring query/hash).
 * Windows drive paths are matched case-insensitively; POSIX paths stay case-sensitive.
 */
export function canonicalFileUrlKey(fileUrl: string | undefined): string | null {
  if (!fileUrl) return null;
  let url: URL;
  try {
    url = new URL(fileUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'file:' || url.hostname) return null;
  const caseless = isWindowsFileUrlPath(url.pathname);
  const normalizedPath = normalizeEncodedPathname(url.pathname, caseless);
  if (!normalizedPath) return null;
  return 'file://' + normalizedPath;
}

/** Extracts a readable basename from a `file:///` URL for fallback tab labels. */
export function fileNameFromFileUrl(fileUrl: string | undefined): string {
  if (!fileUrl) return '';
  try {
    const url = new URL(fileUrl);
    if (url.protocol !== 'file:') return '';
    const last = url.pathname.replace(/\/+$/, '').split('/').pop() ?? '';
    return last ? decodeURIComponent(last) : '';
  } catch {
    return '';
  }
}

/** Decodes a managed project-file preview pathname (e.g. `/demo/pelican-bike.html`) to a relative path. */
export function previewPathnameToRelativePath(pathname: string): string | null {
  if (!pathname.startsWith('/')) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname.slice(1));
  } catch {
    return null;
  }
  if (!decoded || decoded.endsWith('/')) decoded += 'index.html';
  return normalizeRelativeSlashes(decoded);
}

function localPathToFileUrlKey(absPath: string): string | null {
  const normalized = absPath.replaceAll('\\', '/');
  if (isWindowsAbsolutePath(absPath)) {
    const parts = normalized.split('/').filter((segment, index) => index === 0 || segment.length > 0);
    const resolved: string[] = [];
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (index === 0) {
        resolved.push(part.toLowerCase());
      } else if (part === '.') {
        continue;
      } else if (part === '..') {
        if (resolved.length > 1) resolved.pop();
      } else {
        resolved.push(part.toLowerCase());
      }
    }
    return (
      'file:///' +
      resolved.map((segment, index) => (index === 0 ? segment : encodeURIComponent(segment))).join('/')
    );
  }
  if (normalized.startsWith('/')) {
    const parts = normalized.split('/').filter(Boolean);
    const resolved: string[] = [];
    for (const part of parts) {
      if (part === '.') continue;
      if (part === '..') {
        resolved.pop();
      } else {
        resolved.push(part);
      }
    }
    return 'file:///' + resolved.map((segment) => encodeURIComponent(segment)).join('/');
  }
  return null;
}

/**
 * Produces a preliminary key from a raw chat reference for coalescing rapid duplicate clicks
 * and zero-flicker matching while Host `files.preview` resolves the canonical identity.
 */
export function normalizeProjectFileInput(
  rawPath: string,
  projectRoot?: string,
): { relativePath?: string; fileUrlKey?: string; rawKey: string } {
  let value = rawPath.trim();
  const rootTrimmed = (projectRoot ?? '').trim();
  const rootCaseless = isWindowsAbsolutePath(rootTrimmed);

  if (/^file:\/\//i.test(value)) {
    const fileKey = canonicalFileUrlKey(value);
    let relative: string | undefined;
    if (fileKey && rootTrimmed) {
      const rootKey = localPathToFileUrlKey(rootTrimmed);
      if (rootKey) {
        const prefix = rootKey.endsWith('/') ? rootKey : rootKey + '/';
        if (fileKey.startsWith(prefix)) {
          try {
            relative = normalizeRelativeSlashes(decodeURIComponent(fileKey.slice(prefix.length)));
          } catch {
            /* ignore malformed encoding */
          }
        }
      }
    }
    return {
      ...(relative ? { relativePath: relative } : {}),
      ...(fileKey ? { fileUrlKey: fileKey } : {}),
      rawKey: relative
        ? `rel:${rootCaseless ? relative.toLowerCase() : relative}`
        : (fileKey ?? value),
    };
  }

  // Some tools spell Windows paths with a leading slash, e.g. `/D:/repo/demo/a.html`.
  value = value.replace(/^\/(?=[A-Za-z]:[\\/])/, '');

  if (isWindowsAbsolutePath(value) || value.startsWith('/')) {
    const fileKey = localPathToFileUrlKey(value);
    let relative: string | undefined;
    if (rootTrimmed) {
      const normRoot = rootTrimmed.replaceAll('\\', '/').replace(/\/+$/, '');
      const normVal = value.replaceAll('\\', '/');
      const rootCmp = rootCaseless ? normRoot.toLowerCase() : normRoot;
      const valCmp = rootCaseless ? normVal.toLowerCase() : normVal;
      if (valCmp.startsWith(rootCmp + '/')) {
        relative = normalizeRelativeSlashes(normVal.slice(normRoot.length + 1));
      }
    }
    return {
      ...(relative ? { relativePath: relative } : {}),
      ...(fileKey ? { fileUrlKey: fileKey } : {}),
      rawKey: relative
        ? `rel:${rootCaseless ? relative.toLowerCase() : relative}`
        : (fileKey ?? value.replaceAll('\\', '/')),
    };
  }

  const relative = normalizeRelativeSlashes(value);
  let fileKey: string | undefined;
  if (rootTrimmed && relative && !relative.split('/').some((part) => part === '..')) {
    const sep = rootTrimmed.includes('\\') && !rootTrimmed.startsWith('/') ? '\\' : '/';
    const base = rootTrimmed.replace(/[\\/]+$/, '');
    fileKey = localPathToFileUrlKey(base + sep + relative.replaceAll('/', sep)) ?? undefined;
  }
  return {
    relativePath: relative,
    ...(fileKey ? { fileUrlKey: fileKey } : {}),
    rawKey: `rel:${rootCaseless ? relative.toLowerCase() : relative}`,
  };
}

export interface ProjectFileIdentity {
  fileUrl?: string;
  relativePath?: string;
  projectRoot?: string;
}

export type MatchableProjectFileTab = Pick<
  TaskBrowserTab,
  'browser_id' | 'active' | 'url' | 'state' | 'local_preview'
> & {
  project_id?: string;
  target?: { kind: string; id: string };
};

/**
 * Checks whether an active task browser tab in the current project & task is currently
 * displaying the target project file. Never matches by ephemeral port, tab title, or bare
 * file name; checks the tab's live document URL so navigating away inside the tab prevents
 * falsely reusing it for the original file.
 */
export function matchesActiveProjectFileTab(
  tab: MatchableProjectFileTab,
  scope: { projectId: string; target: { kind: string; id: string } },
  targetFile: ProjectFileIdentity,
): boolean {
  if (!tab.active) return false;
  if (tab.project_id && tab.project_id !== scope.projectId) return false;
  if (tab.target && (tab.target.kind !== scope.target.kind || tab.target.id !== scope.target.id)) {
    return false;
  }

  const localPreview = tab.local_preview;
  if (!localPreview || localPreview.authorization !== 'project_file' || !localPreview.file_url) {
    return false;
  }

  const targetFileKey = canonicalFileUrlKey(targetFile.fileUrl);
  const tabOriginFileKey = canonicalFileUrlKey(localPreview.file_url);
  const caseless = Boolean(
    (tabOriginFileKey && /^file:\/\/\/[a-z]:\//.test(tabOriginFileKey)) ||
      (targetFileKey && /^file:\/\/\/[a-z]:\//.test(targetFileKey)) ||
      (targetFile.projectRoot && isWindowsAbsolutePath(targetFile.projectRoot)),
  );
  const normRel = (p: string) => {
    const clean = normalizeRelativeSlashes(p);
    return caseless ? clean.toLowerCase() : clean;
  };

  const currentRawUrl = tab.state?.url || tab.state?.display_url || tab.url || '';

  if (currentRawUrl) {
    let currentUrl: URL;
    try {
      currentUrl = new URL(currentRawUrl);
    } catch {
      return false;
    }

    if (currentUrl.protocol === 'file:') {
      const currentFileKey = canonicalFileUrlKey(currentRawUrl);
      return Boolean(targetFileKey && currentFileKey && currentFileKey === targetFileKey);
    }

    if (!localPreview.origin || currentUrl.origin !== localPreview.origin) {
      return false;
    }

    const currentRel = previewPathnameToRelativePath(currentUrl.pathname);
    if (!currentRel) return false;

    if (targetFile.relativePath) {
      return normRel(currentRel) === normRel(targetFile.relativePath);
    }

    if (targetFileKey && tabOriginFileKey) {
      const encodedSuffix =
        '/' +
        currentRel
          .split('/')
          .map((segment) => encodeURIComponent(caseless ? segment.toLowerCase() : segment))
          .join('/');
      if (!tabOriginFileKey.endsWith(encodedSuffix)) {
        if (targetFile.projectRoot) {
          const derived = normalizeProjectFileInput(currentRel, targetFile.projectRoot).fileUrlKey;
          return Boolean(derived && derived === targetFileKey);
        }
        return false;
      }
      return tabOriginFileKey === targetFileKey;
    }

    return false;
  }

  return Boolean(targetFileKey && tabOriginFileKey && tabOriginFileKey === targetFileKey);
}

export interface PendingFilePreviewIdentity {
  rawFileKey?: string;
  canonicalFileKey?: string;
  canonicalFilePath?: string;
  url?: string;
}

/** Matches an in-flight or errored pending open for the same project file. */
export function matchesPendingProjectFileOpen(
  pending: PendingFilePreviewIdentity,
  rawKey: string,
  target: ProjectFileIdentity,
): boolean {
  if (rawKey && pending.rawFileKey && pending.rawFileKey === rawKey) return true;
  const targetFileKey = canonicalFileUrlKey(target.fileUrl);
  const pendingFileKey = pending.canonicalFileKey ?? canonicalFileUrlKey(pending.url);
  if (targetFileKey && pendingFileKey && targetFileKey === pendingFileKey) return true;
  if (target.relativePath && pending.canonicalFilePath) {
    const caseless = Boolean(
      (pendingFileKey && /^file:\/\/\/[a-z]:\//.test(pendingFileKey)) ||
        (targetFileKey && /^file:\/\/\/[a-z]:\//.test(targetFileKey)) ||
        (target.projectRoot && isWindowsAbsolutePath(target.projectRoot)),
    );
    const a = normalizeRelativeSlashes(target.relativePath);
    const b = normalizeRelativeSlashes(pending.canonicalFilePath);
    return caseless ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
  return false;
}
