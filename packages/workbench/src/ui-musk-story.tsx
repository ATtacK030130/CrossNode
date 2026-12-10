import { useEffect, useRef } from 'react';
import { useReducedMotion } from './lib-hooks.ts';
import { t, useLocale } from './lib-i18n.ts';
import { CARD_HEAD_ROWS, STORY_ROWS, storyLayout, type StoryLayout } from './lib-musk-story.ts';
import { STORY_CHAPTERS } from './lib-musk-story-chapters.ts';
import { fitGrid, Pix } from './lib-pixel-art.ts';
import './styles-musk-story.css';

const FPS = 15;

/**
 * The strip above an empty conversation's composer that tells the story of Musk's companies in pixel art, one
 * chapter at a time. The picture is painted on a small canvas whose pixels are scaled up by a whole number of
 * device pixels, so every art pixel is the same size and stays sharp; the captions are ordinary text laid over a
 * card that the canvas draws. Clicking the strip plays the chapter again, without taking focus from the message
 * input. With reduced motion it shows the finished picture and does not move.
 */
export function MuskStory() {
  const reduced = useReducedMotion();
  useLocale();
  const chapter = STORY_CHAPTERS[0];
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLParagraphElement | null)[]>([]);
  const textRef = useRef<string[]>([]);
  const replayRef = useRef<() => void>(() => undefined);
  const repaintRef = useRef<() => void>(() => undefined);

  const lines = chapter.captions.map((caption) => t(caption.zh, caption.en));
  textRef.current = lines;
  const summary = `${chapter.year} ${chapter.name}: ${lines.join('; ')}`;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const card = cardRef.current;
    if (!host || !canvas || !card) return;
    const ctx = canvas.getContext('2d');
    const logical = document.createElement('canvas');
    const logicalCtx = logical.getContext('2d');
    if (!ctx || !logicalCtx) return;
    const pix = new Pix(logicalCtx);

    let grid = fitGrid(1, STORY_ROWS, 1);
    let layout: StoryLayout = storyLayout(grid.cols, grid.rows);
    let dpr = 0;
    let origin = -1;
    let lastPaint = -1e9;
    let shownAt = reduced ? chapter.settledAt : 0;
    let raf = 0;
    let visible = true;

    /**
     * Sizes the canvas to the width it has and gives the strip the height of exactly STORY_ROWS rows of whole
     * device pixels, then puts the DOM card exactly over the card the canvas draws.
     */
    const place = () => {
      const box = host.getBoundingClientRect();
      if (box.width < 40) return false;
      dpr = window.devicePixelRatio || 1;
      grid = fitGrid(box.width, STORY_ROWS, dpr);
      host.style.height = `${grid.height / dpr}px`;
      canvas.width = grid.width;
      canvas.height = grid.height;
      logical.width = grid.cols;
      logical.height = grid.rows;
      layout = storyLayout(grid.cols, grid.rows);
      const css = (artPixels: number) => `${(artPixels * grid.scale) / dpr}px`;
      card.style.setProperty('--card-x', `${(grid.offsetX + layout.card.x * grid.scale) / dpr}px`);
      card.style.setProperty('--card-y', `${(grid.offsetY + layout.card.y * grid.scale) / dpr}px`);
      card.style.setProperty('--card-w', css(layout.card.w));
      card.style.setProperty('--card-h', css(layout.card.h));
      card.style.setProperty('--card-head', css(CARD_HEAD_ROWS));
      card.style.setProperty('--card-pad', css(4));
      card.dataset.size = (layout.card.w * grid.scale) / dpr < 290 ? 'small' : 'normal';
      card.style.display = layout.card.w > 0 ? '' : 'none';
      return true;
    };

    const paint = (at: number) => {
      shownAt = at;
      logicalCtx.clearRect(0, 0, grid.cols, grid.rows);
      chapter.draw(pix, layout, at);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        logical,
        0,
        0,
        grid.cols,
        grid.rows,
        grid.offsetX,
        grid.offsetY,
        grid.cols * grid.scale,
        grid.rows * grid.scale,
      );
      card.dataset.veiled = chapter.veiled(at) ? '1' : '';
      chapter.captions.forEach((caption, index) => {
        const element = lineRefs.current[index];
        if (!element) return;
        const text = textRef.current[index] ?? '';
        const done = Math.min(1, Math.max(0, (at - caption.from) / (caption.to - caption.from)));
        const count = Math.floor(text.length * done);
        const shown = text.slice(0, count);
        if (element.textContent !== shown) element.textContent = shown;
        element.dataset.typing = count > 0 && count < text.length ? '1' : '';
      });
    };

    repaintRef.current = () => {
      if (place()) paint(reduced ? chapter.settledAt : shownAt);
    };
    replayRef.current = () => {
      origin = -1;
      lastPaint = -1e9;
    };
    repaintRef.current();

    const resize = new ResizeObserver(() => repaintRef.current());
    resize.observe(host);

    let seen: IntersectionObserver | undefined;
    if (!reduced) {
      seen = new IntersectionObserver((entries) => {
        visible = entries[entries.length - 1]?.isIntersecting ?? true;
      });
      seen.observe(host);
      const frame = (now: number) => {
        raf = requestAnimationFrame(frame);
        if (!visible || document.hidden) return;
        if (origin < 0) origin = now;
        if (now - lastPaint < 1000 / FPS) return;
        lastPaint = now;
        if ((window.devicePixelRatio || 1) !== dpr && !place()) return;
        paint((now - origin) % chapter.loopMs);
      };
      raf = requestAnimationFrame(frame);
    }

    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      seen?.disconnect();
      repaintRef.current = () => undefined;
      replayRef.current = () => undefined;
    };
  }, [chapter, reduced]);

  // A new language changes the caption text: repaint at once (a running loop would pick it up anyway).
  const captionKey = lines.join('\n');
  useEffect(() => {
    repaintRef.current();
  }, [captionKey]);

  return (
    <div className="musk-story-slot">
      <div
        ref={hostRef}
        className="musk-story"
        role="img"
        aria-label={summary}
        title={t('点击重播', 'Click to replay')}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => replayRef.current()}
      >
        <canvas ref={canvasRef} className="musk-story-canvas" aria-hidden />
        <div ref={cardRef} className="musk-story-card" aria-hidden>
          {chapter.captions.map((caption, index) => (
            <p
              key={caption.zh}
              className="musk-story-line"
              data-tone={caption.tone}
              ref={(element) => {
                lineRefs.current[index] = element;
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
