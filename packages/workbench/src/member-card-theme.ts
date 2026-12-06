import type { CSSProperties, ReactNode } from 'react';
import type { MemberCardArt } from './lib-member-card.ts';

/**
 * What a member's card puts into the shared reveal (ui-member-card.tsx). The reveal owns the
 * overlay, tilt physics, the start button's behaviour and the caption; a theme only supplies
 * its printed pieces. Styles are scoped by `.mcard-overlay[data-member=<theme>]`.
 */
export type MemberCardSlots = {
  /** Seeded foil-flake painting (data URL) for the illustration's sparkle layer. */
  sparkle: string;
  /** Brand mark beside the house name in the card's top corner. */
  mark: ReactNode;
  /** Text in the card's top-right corner. */
  corner: string;
  tagline: ReactNode;
  /** Extra rows between the tagline and the start button. */
  details?: ReactNode;
  /** Glyph at the start of the start button. */
  startLead?: ReactNode;
  sendIcon: ReactNode;
  /** Floating piece above the panel on the face. */
  emblem: ReactNode;
  /** Back face content, between its background and the shared light layers. */
  back: ReactNode;
  /** Floating piece on the back. */
  backEmblem: ReactNode;
  /** Shown under the card, above the blurb. */
  caption?: ReactNode;
  /** Custom properties set on the card box. */
  style?: CSSProperties;
};

export type MemberCardSlotContext = { art: MemberCardArt; number3: string };
