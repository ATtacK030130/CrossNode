import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t, useLocale } from './lib-i18n.ts';
import { mutate, newId, read, toApiError, type ApiError, type Data } from './lib-api.ts';
import { lazyView } from './ui-lazy-view.tsx';
import { Button, ErrorNote } from './ui-kit.tsx';
import {
  buildDocumentEditSummary,
  classifyStageFile,
  dispatchStageHandoff,
  hasMeaningfulDocumentEdit,
  isAnnotatableStageKind,
  isEditableStageKind,
  projectMediaUrl,
  resetDocumentStageState,
  setDocumentStageState,
  threeWayMerge,
  type StageFileKind,
} from './lib-document-stage.ts';
import type { Cm6EditorProps } from './ui-cm6-editor.tsx';
import type { MdEditorBridge, MdEditorProps } from './ui-md-editor.tsx';
import type { MediaAnnotatorBridge, MediaAnnotatorProps } from './ui-media-annotator.tsx';
import './styles-document-stage.css';

/**
 * Document stage: a co-editing surface that sits beside the conversation.
 *
 * The Markdown / code source string is the only truth. Nothing is written unless the
 * draft really differs from what is on disk, so opening a file can never rewrite it.
 * Every editor, the annotator and the stage itself live in their own on-demand chunk:
 * nothing here statically imports Milkdown or CodeMirror.
 */

export interface DocumentStageProps {
  projectId: string;
  workspaceId?: string | null;
  conversationId: string;
  filePath: string;
  onClose: () => void;
}

type Preview = Data<'files.preview'>;
type SaveStatus = 'saved' | 'saving' | 'unsaved' | 'conflict';

const loadMd = () => import('./ui-md-editor.tsx').then((module) => ({ default: module.MdEditor }));
const loadCm6 = () => import('./ui-cm6-editor.tsx').then((module) => ({ default: module.Cm6Editor }));
const loadMedia = () => import('./ui-media-annotator.tsx').then((module) => ({ default: module.MediaAnnotator }));

const MdEditorView = lazyView<MdEditorProps>(loadMd);
const Cm6EditorView = lazyView<Cm6EditorProps>(loadCm6);
const MediaAnnotatorView = lazyView<MediaAnnotatorProps>(loadMedia);

// One memoized request per chunk. The stage keeps its own skeleton on screen until the
// chunk resolves, so a long download never shows the boot fallback.
let mdChunk: Promise<unknown> | null = null;
let cm6Chunk: Promise<unknown> | null = null;
let mediaChunk: Promise<unknown> | null = null;

function preloadMd() {
  if (!mdChunk) {
    mdChunk = loadMd().catch((error: unknown) => {
      mdChunk = null;
      throw error;
    });
  }
  return mdChunk;
}

function preloadCm6() {
  if (!cm6Chunk) {
    cm6Chunk = loadCm6().catch((error: unknown) => {
      cm6Chunk = null;
      throw error;
    });
  }
  return cm6Chunk;
}

function preloadMedia() {
  if (!mediaChunk) {
    mediaChunk = loadMedia().catch((error: unknown) => {
      mediaChunk = null;
      throw error;
    });
  }
  return mediaChunk;
}

function useModuleReady(load: () => Promise<unknown>, enabled: boolean) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void load().then(
      () => {
        if (!cancelled) setReady(true);
      },
      () => {
        if (!cancelled) setReady(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load, enabled]);
  return ready;
}

function hasConflictMarkers(text: string): boolean {
  return /^<<<<<<< /m.test(text);
}

function StageSkeleton() {
  return (
    <div className='doc-stage-skeleton' aria-hidden='true'>
      <span className='doc-stage-skeleton-bar' data-wide='true' />
      <span className='doc-stage-skeleton-bar' data-wide='false' />
      <span className='doc-stage-skeleton-bar' data-wide='true' />
      <span className='doc-stage-skeleton-bar' data-wide='false' />
      <span className='doc-stage-skeleton-bar' data-wide='true' />
    </div>
  );
}

/** CodeMirror language id for a path. Kept pure so it can be reasoned about on its own. */
export function stageEditorLanguage(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1) : '';
  switch (ext) {
    case 'md':
    case 'mdx':
    case 'markdown':
      return 'markdown';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'ts':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'jsx':
      return 'jsx';
    case 'tsx':
      return 'tsx';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'css':
    case 'scss':
    case 'less':
      return 'css';
    case 'html':
    case 'htm':
    case 'vue':
    case 'svelte':
    case 'xml':
    case 'svg':
      return 'html';
    case 'py':
      return 'python';
    default:
      return 'plain';
  }
}

export function DocumentStage({
  projectId,
  workspaceId,
  conversationId,
  filePath,
  onClose,
}: DocumentStageProps) {
  useLocale();

  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [sourceText, setSourceText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [mode, setMode] = useState<'rich' | 'source'>('rich');
  const [editorKey, setEditorKey] = useState(0);
  const [aiContent, setAiContent] = useState<string | null>(null);
  const [aiSha, setAiSha] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const draftRef = useRef('');
  const savedRef = useRef('');
  const initialRef = useRef('');
  const baseRef = useRef('');
  const shaRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  /** The write currently in flight, so a second caller can await it instead of guessing the outcome. */
  const savingPromiseRef = useRef<Promise<boolean> | null>(null);
  const mdBridge = useRef<MdEditorBridge | null>(null);
  const mediaBridge = useRef<MediaAnnotatorBridge | null>(null);

  const previewParams = useMemo(
    () => ({
      project_id: projectId,
      ...(workspaceId ? { workspace_id: workspaceId } : {}),
      path: filePath,
    }),
    [projectId, workspaceId, filePath],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(null);
    setPreview(null);
    setAiContent(null);
    setAiSha(null);
    setShowDiff(false);
    setNote(null);
    read('files.preview', previewParams, controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return;
        setPreview(value);
        if (value.kind !== 'text') return;
        draftRef.current = value.content;
        savedRef.current = value.content;
        initialRef.current = value.content;
        baseRef.current = value.content;
        shaRef.current = value.sha256;
        setSourceText(value.content);
        setDirty(false);
        setStatus('saved');
        setEditorKey((key) => key + 1);
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(toApiError(failure));
      },
    );
    return () => controller.abort();
  }, [previewParams]);

  const kind: StageFileKind = useMemo(
    () => classifyStageFile(filePath, preview?.kind),
    [filePath, preview?.kind],
  );
  const externalFile = preview?.external === true;
  const canEdit = isEditableStageKind(kind) && !externalFile && preview?.kind === 'text';
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const canAnnotate = isAnnotatableStageKind(kind);

  // Only download the sub-editor chunk that the active file actually needs.
  const mdReady = useModuleReady(preloadMd, kind === 'markdown' && mode === 'rich');
  const cm6Ready = useModuleReady(
    preloadCm6,
    (kind === 'markdown' && mode === 'source') || kind === 'code',
  );
  const mediaReady = useModuleReady(preloadMedia, canAnnotate);

  useEffect(() => {
    setDocumentStageState({ open: true, conversationId, filePath, kind, dirty });
  }, [conversationId, filePath, kind, dirty]);

  useEffect(
    () => () => {
      resetDocumentStageState();
    },
    [],
  );

  const loadAiVersion = useCallback(async () => {
    try {
      const next = await read('files.preview', previewParams);
      if (next.kind !== 'text') return;
      setAiContent(next.content);
      setAiSha(next.sha256);
    } catch {
      // Keep the banner: the user can still keep their own version.
    }
  }, [previewParams]);

  const save = useCallback(
    async (options?: { expectedSha?: string | null; force?: boolean }): Promise<boolean> => {
      // A write already in flight owns the outcome: await it instead of reporting a false success.
      if (savingRef.current) return savingPromiseRef.current ? await savingPromiseRef.current : false;
      const draft = draftRef.current;
      if (!options?.force && hasConflictMarkers(draft)) return false;
      // Nothing meaningful to write: not a failure.
      if (!options?.force && !hasMeaningfulDocumentEdit(savedRef.current, draft)) return true;
      savingRef.current = true;
      setStatus('saving');
      setSaveError(null);
      const run = (async (): Promise<boolean> => {
        try {
          const result = await mutate(
            'files.write',
            {
              ...previewParams,
              content: draft,
              expected_sha256: options?.expectedSha !== undefined ? options.expectedSha : shaRef.current,
              idempotency_key: newId('stage-write'),
            },
            t('保存文档', 'Save document'),
            { project_id: projectId },
          );
          savedRef.current = draft;
          baseRef.current = draft;
          shaRef.current = result.sha256;
          // Typing while the write ran must stay dirty instead of being marked as saved.
          const stillDirty = draftRef.current !== draft;
          setDirty(stillDirty);
          setStatus(hasConflictMarkers(draftRef.current) ? 'conflict' : stillDirty ? 'unsaved' : 'saved');
          setAiContent(null);
          setAiSha(null);
          setShowDiff(false);
          return true;
        } catch (failure) {
          const apiError = toApiError(failure);
          if (apiError.code === 'VERSION_CONFLICT') {
            setStatus('conflict');
            await loadAiVersion();
          } else {
            setStatus('unsaved');
            setSaveError(apiError);
          }
          return false;
        } finally {
          savingRef.current = false;
          savingPromiseRef.current = null;
        }
      })();
      savingPromiseRef.current = run;
      return run;
    },
    [previewParams, projectId, loadAiVersion],
  );

  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    if (!dirty || !canEdit || status === 'conflict') return;
    if (hasConflictMarkers(draftRef.current)) return;
    if (!hasMeaningfulDocumentEdit(savedRef.current, draftRef.current)) return;
    const timer = window.setTimeout(() => {
      void saveRef.current();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [dirty, canEdit, status, sourceText]);

  // Unmounting (narrow window, conversation switch) must not silently drop the debounced draft,
  // even when a previous write was still in flight while the user kept typing.
  useEffect(
    () => () => {
      if (!canEditRef.current) return;
      const draft = draftRef.current;
      if (hasConflictMarkers(draft)) return;
      if (!hasMeaningfulDocumentEdit(savedRef.current, draft)) return;
      void (async () => {
        const ok = await saveRef.current();
        if (
          ok &&
          !hasConflictMarkers(draftRef.current) &&
          hasMeaningfulDocumentEdit(savedRef.current, draftRef.current)
        ) {
          await saveRef.current();
        }
      })();
    },
    [],
  );

  const onEditorChange = useCallback((next: string) => {
    if (next === draftRef.current) return;
    draftRef.current = next;
    setSourceText(next);
    const changed = hasMeaningfulDocumentEdit(savedRef.current, next);
    setDirty(changed);
    setStatus(hasConflictMarkers(next) ? 'conflict' : changed ? 'unsaved' : 'saved');
  }, []);

  const saveNow = useCallback(() => {
    mdBridge.current?.flush();
    void saveRef.current();
  }, []);

  // A conversation changes event means the agent may have rewritten this file.
  useEffect(() => {
    if (!canEdit) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string }>).detail;
      if (!detail || detail.conversationId !== conversationId) return;
      void read('files.preview', previewParams)
        .then((next) => {
          if (next.kind !== 'text') return;
          if (next.sha256 === shaRef.current) return;
          if (next.content === draftRef.current) return;
          // If the user has not edited this file, sync the AI update silently instead of
          // raising a conflict banner.
          if (!savingRef.current && !hasMeaningfulDocumentEdit(savedRef.current, draftRef.current)) {
            draftRef.current = next.content;
            savedRef.current = next.content;
            baseRef.current = next.content;
            shaRef.current = next.sha256;
            setSourceText(next.content);
            setDirty(false);
            setStatus('saved');
            setEditorKey((key) => key + 1);
            setNote(t('已同步 AI 最新修改。', 'Synced latest AI update.'));
            return;
          }
          setAiContent(next.content);
          setAiSha(next.sha256);
          setStatus('conflict');
        })
        .catch(() => {
          // The next write surfaces the conflict anyway.
        });
    };
    window.addEventListener('crossnode:conversation-changes-changed', handler);
    return () => window.removeEventListener('crossnode:conversation-changes-changed', handler);
  }, [canEdit, conversationId, previewParams]);

  const applyMerge = () => {
    const ai = aiContent;
    if (ai === null) return;
    const merged = threeWayMerge(baseRef.current, draftRef.current, ai);
    baseRef.current = ai;
    savedRef.current = ai;
    shaRef.current = aiSha;
    draftRef.current = merged.text;
    setSourceText(merged.text);
    const mergedDirty = hasMeaningfulDocumentEdit(savedRef.current, merged.text);
    setDirty(mergedDirty);
    setStatus(merged.hasConflicts ? 'conflict' : mergedDirty ? 'unsaved' : 'saved');
    setAiContent(null);
    setAiSha(null);
    setShowDiff(false);
    setEditorKey((key) => key + 1);
    if (merged.hasConflicts) setMode('source');
    setNote(
      merged.hasConflicts
        ? t('已插入 {n} 处冲突标记，请在源码中手工解决。', '{n} conflict markers were inserted. Resolve them in the source.', {
            n: merged.conflictCount,
          })
        : t('已自动合并 {n} 处改动。', 'Merged {n} changes automatically.', { n: merged.autoMergedHunks }),
    );
  };

  const useAiVersion = () => {
    const ai = aiContent;
    if (ai === null) return;
    draftRef.current = ai;
    savedRef.current = ai;
    baseRef.current = ai;
    shaRef.current = aiSha;
    setSourceText(ai);
    setDirty(false);
    setStatus('saved');
    setAiContent(null);
    setAiSha(null);
    setShowDiff(false);
    setEditorKey((key) => key + 1);
  };

  const keepMine = () => {
    const sha = aiSha;
    setAiContent(null);
    setAiSha(null);
    setShowDiff(false);
    shaRef.current = sha;
    void saveRef.current({ expectedSha: sha, force: true });
  };

  const attachSummary = () => {
    const summary = buildDocumentEditSummary(filePath, initialRef.current, savedRef.current);
    if (!summary) {
      setNote(t('还没有已保存的改动。', 'There are no saved changes yet.'));
      return;
    }
    dispatchStageHandoff({ conversationId, filePath, promptText: summary.promptBlock });
    setNote(t('改动摘要已放入输入框。', 'The change summary is in the composer.'));
  };

  const finish = useCallback(async () => {
    if (canAnnotate) {
      await mediaBridge.current?.attachIfPending();
      resetDocumentStageState();
      onClose();
      return;
    }
    mdBridge.current?.flush();
    if (hasConflictMarkers(draftRef.current)) {
      setStatus('conflict');
      setNote(
        t(
          '文件中仍有未解决的冲突标记，请先解决后再完成保存。',
          'Conflict markers remain in this file. Resolve them before saving.',
        ),
      );
      return;
    }
    // Wait for a write already in flight, then flush anything typed while it ran.
    let saved = await saveRef.current();
    if (saved && hasMeaningfulDocumentEdit(savedRef.current, draftRef.current)) {
      saved = await saveRef.current();
    }
    // A failed save keeps the stage open: closing it would throw the edits away.
    if (!saved && hasMeaningfulDocumentEdit(savedRef.current, draftRef.current)) {
      setNote(
        t(
          '保存失败，文档仍留在舞台上；请重试，或先复制内容再关闭。',
          'Saving failed, so the document stays open. Retry, or copy your text before closing.',
        ),
      );
      return;
    }
    const summary = buildDocumentEditSummary(filePath, initialRef.current, savedRef.current);
    if (summary) {
      dispatchStageHandoff({ conversationId, filePath, promptText: summary.promptBlock });
    }
    resetDocumentStageState();
    onClose();
  }, [canAnnotate, conversationId, filePath, onClose]);

  const diffText = useMemo(() => {
    if (aiContent === null) return '';
    const summary = buildDocumentEditSummary(filePath, sourceText, aiContent, 4000);
    return summary ? summary.excerpt : t('两个版本内容一致。', 'Both versions are identical.');
  }, [aiContent, filePath, sourceText]);

  const subtitle = useMemo(() => {
    const parts: string[] = [];
    if (kind === 'markdown') parts.push(t('Markdown 文档', 'Markdown document'));
    else if (kind === 'code') parts.push(t('代码文件', 'Code file'));
    else if (kind === 'image') parts.push(t('图片批注', 'Image annotation'));
    else if (kind === 'video') parts.push(t('视频批注', 'Video annotation'));
    else if (kind === 'audio') parts.push(t('音频', 'Audio'));
    else parts.push(t('暂不支持', 'Unsupported'));
    if (externalFile) parts.push(t('项目外 · 只读', 'Outside project · read only'));
    if (note) parts.push(note);
    return parts.join(' · ');
  }, [kind, externalFile, note]);

  const statusLabel =
    status === 'saved'
      ? t('已保存 ✓', 'Saved ✓')
      : status === 'saving'
        ? t('保存中…', 'Saving…')
        : status === 'conflict'
          ? t('冲突', 'Conflict')
          : t('未保存', 'Unsaved');

  const mediaSource =
    preview?.kind === 'image' ? preview.data_url : projectMediaUrl(projectId, filePath, workspaceId);

  return (
    <section className='doc-stage' aria-label={t('文档舞台', 'Document stage')}>
      <header className='doc-stage-head'>
        <div className='doc-stage-title'>
          <span className='doc-stage-path' title={filePath}>
            {filePath}
          </span>
          <span className='doc-stage-sub'>{subtitle}</span>
        </div>
        {canEdit ? (
          <span className='doc-stage-status' data-state={status}>
            {statusLabel}
          </span>
        ) : null}
        <div className='doc-stage-actions'>
          {kind === 'markdown' && canEdit ? (
            <div className='doc-stage-switch' role='group' aria-label={t('编辑方式', 'Editing mode')}>
              <button type='button' aria-pressed={mode === 'rich'} onClick={() => setMode('rich')}>
                {t('阅读编辑', 'Rich')}
              </button>
              <button
                type='button'
                aria-pressed={mode === 'source'}
                onClick={() => {
                  mdBridge.current?.flush();
                  setMode('source');
                }}
              >
                {t('源码', 'Source')}
              </button>
            </div>
          ) : null}
          {canAnnotate ? (
            <Button small variant='quiet' icon='send' onClick={() => mediaBridge.current?.attach()}>
              {t('附到下一轮', 'Attach to next turn')}
            </Button>
          ) : null}
          {canEdit ? (
            <Button small variant='quiet' icon='diff' onClick={attachSummary}>
              {t('附改动摘要给下一轮', 'Attach change summary')}
            </Button>
          ) : null}
          <Button small variant='primary' onClick={() => void finish()}>
            {t('完成', 'Done')}
          </Button>
        </div>
      </header>
      {aiContent !== null ? (
        <div className='doc-stage-banner' role='alert'>
          <div className='doc-stage-banner-head'>
            {t('AI 修改了此文件', 'AI changed this file')}
            <span className='doc-stage-banner-note'>
              {t('你的改动尚未丢失，请选择如何处理。', 'Your edits are safe. Choose how to proceed.')}
            </span>
          </div>
          <div className='doc-stage-banner-actions'>
            <Button small variant='quiet' icon='diff' onClick={() => setShowDiff((value) => !value)}>
              {showDiff ? t('收起差异', 'Hide diff') : t('查看差异', 'Show diff')}
            </Button>
            <Button small variant='quiet' onClick={applyMerge}>
              {t('智能合并', 'Smart merge')}
            </Button>
            <Button small variant='quiet' onClick={useAiVersion}>
              {t('用 AI 版本', 'Use AI version')}
            </Button>
            <Button small variant='quiet' onClick={keepMine}>
              {t('保留我的', 'Keep mine')}
            </Button>
          </div>
          {showDiff ? <pre className='doc-stage-diff'>{diffText}</pre> : null}
        </div>
      ) : null}
      {saveError ? (
        <div className='doc-stage-banner' data-tone='error' role='alert'>
          <div className='doc-stage-banner-head'>
            {t('保存失败', 'Save failed')}
            <span className='doc-stage-banner-note'>{saveError.message}</span>
          </div>
        </div>
      ) : null}
      <div className='doc-stage-body'>
        {loadError ? (
          <div className='doc-stage-empty'>
            <ErrorNote error={loadError} />
          </div>
        ) : !preview ? (
          <StageSkeleton />
        ) : kind === 'audio' ? (
          <div className='doc-stage-audio'>
            <audio controls src={projectMediaUrl(projectId, filePath, workspaceId)} />
          </div>
        ) : canAnnotate ? (
          mediaReady ? (
            <Suspense fallback={<StageSkeleton />}>
              <MediaAnnotatorView
                conversationId={conversationId}
                filePath={filePath}
                kind={kind === 'video' ? 'video' : 'image'}
                sourceUrl={mediaSource}
                bridge={mediaBridge}
              />
            </Suspense>
          ) : (
            <StageSkeleton />
          )
        ) : isEditableStageKind(kind) ? (
          preview.kind !== 'text' ? (
            <div className='doc-stage-empty'>
              {t('此文件无法作为文本读取。', 'This file cannot be read as text.')}
            </div>
          ) : (
            <div className='doc-stage-editor' data-mode={kind === 'markdown' ? mode : 'source'}>
              {kind === 'markdown' && mode === 'rich' ? (
                mdReady ? (
                  <Suspense fallback={<StageSkeleton />}>
                    <MdEditorView
                      key={'md-' + editorKey}
                      value={sourceText}
                      readOnly={!canEdit}
                      onChange={onEditorChange}
                      onSave={saveNow}
                      bridge={mdBridge}
                    />
                  </Suspense>
                ) : (
                  <StageSkeleton />
                )
              ) : cm6Ready ? (
                <Suspense fallback={<StageSkeleton />}>
                  <Cm6EditorView
                    value={sourceText}
                    language={stageEditorLanguage(filePath)}
                    readOnly={!canEdit}
                    onChange={onEditorChange}
                    onSave={saveNow}
                    resetKey={editorKey}
                  />
                </Suspense>
              ) : (
                <StageSkeleton />
              )}
            </div>
          )
        ) : (
          <div className='doc-stage-empty'>
            {t('此文件类型暂不支持在舞台中打开。', 'This file type cannot be opened in the stage yet.')}
          </div>
        )}
      </div>
    </section>
  );
}
