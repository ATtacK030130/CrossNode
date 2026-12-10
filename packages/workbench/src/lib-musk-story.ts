import type { Pix } from './lib-pixel-art.ts';

/** The strip is this many art rows tall: about 96 CSS px, twice the height of an empty composer. */
export const STORY_ROWS = 32;

/** Art rows at the top of the caption card kept for the year and the name, drawn on the canvas. */
export const CARD_HEAD_ROWS = 11;

export interface StoryLayout {
  cols: number;
  rows: number;
  /** First row of the floor; things stand on the row above it. */
  ground: number;
  /** The caption card, in art pixels. */
  card: { x: number; y: number; w: number; h: number };
  /** The horizontal room left for the scene, in art pixels. */
  stage: { x: number; w: number };
}

/** A strip narrower than this many art columns (about 450 CSS px) has no room for a caption card. */
export const NARROW_COLS = 150;

/**
 * Lays the banner out on a grid of `cols` x `rows` art pixels; the scenes are drawn for `STORY_ROWS` rows. When the
 * strip is too narrow for a card (`card.w` is 0) the picture gets all of it.
 */
export function storyLayout(cols: number, rows: number): StoryLayout {
  if (cols < NARROW_COLS) {
    return { cols, rows, ground: rows - 3, card: { x: cols, y: 3, w: 0, h: rows - 6 }, stage: { x: 3, w: cols - 6 } };
  }
  const cardW = Math.min(Math.round(cols * 0.42), cols >= 230 ? 104 : cols >= 190 ? 92 : 78);
  const card = { x: cols - cardW - 5, y: 3, w: cardW, h: rows - 6 };
  return { cols, rows, ground: rows - 3, card, stage: { x: 3, w: card.x - 6 } };
}

export interface StoryCaption {
  zh: string;
  en: string;
  /** The line types itself out between these moments (ms into the loop). */
  from: number;
  to: number;
  tone: 'body' | 'result' | 'note';
}

/** One episode of the story: a year, a company and the scene that plays for it. */
export interface StoryChapter {
  id: string;
  year: string;
  name: string;
  loopMs: number;
  /** A moment on the timeline where the scene has settled and every caption is complete. */
  settledAt: number;
  captions: readonly StoryCaption[];
  /** Paints the whole banner at `t` ms into the loop; it keeps no state of its own. */
  draw(g: Pix, layout: StoryLayout, t: number): void;
  /** True while the picture is covered (between two loops), so the text over it is hidden too. */
  veiled(t: number): boolean;
}
