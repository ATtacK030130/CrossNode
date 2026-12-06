import type { CSSProperties } from 'react';
import { fileKind, type FileGlyph } from './lib-file-refs.ts';

// Marks drawn inside the page outline (16-unit grid, lower half of the page).
const GLYPHS: Record<FileGlyph, string> = {
  code: 'M6.6 8 5 9.9l1.6 1.9M9.4 8 11 9.9l-1.6 1.9',
  markup: 'M6.4 8 4.9 9.9l1.5 1.9M9.6 8l1.5 1.9-1.5 1.9M8.6 7.6l-1.2 4.6',
  data: 'M6.9 7.6c-.9 0-.9.5-.9 1.1 0 .6-.3 1.2-.9 1.2.6 0 .9.6.9 1.2 0 .6 0 1.1.9 1.1M9.1 7.6c.9 0 .9.5.9 1.1 0 .6.3 1.2.9 1.2-.6 0-.9.6-.9 1.2 0 .6 0 1.1-.9 1.1',
  style: 'M7.1 7.6l-.6 4.6M9.5 7.6l-.6 4.6M5.4 9h5.4M5.2 10.8h5.4',
  text: 'M5.5 8h5M5.5 9.9h5M5.5 11.8h3',
  image: 'M4.9 12.2 6.9 9.8l1.4 1.3 1.1-1 1.7 2.1Z',
  media: 'M6.7 7.8v4.3l3.4-2.15Z',
  archive: 'M8 6.4v.9M8 8.2v.9M7 10h2v2H7Z',
  doc: 'M5.3 8.2h5.4v3.8H5.3Z',
  plain: '',
};
const FILLED = new Set<FileGlyph>(['image', 'media', 'doc']);

/** File-type icon for chips and tabs: a page outline tinted by type, with a type mark. */
export function FileTypeIcon({ path, size = 14 }: { path: string; size?: number }) {
  const { glyph, color } = fileKind(path);
  const style = color ? { '--file-hue': color } as CSSProperties : undefined;
  return <svg className="file-type-icon" data-glyph={glyph} width={size} height={size} viewBox="0 0 16 16"
    aria-hidden="true" style={style}>
    <path className="file-type-page" d="M4 1.75h5.25L12.5 5v8.5A.75.75 0 0 1 11.75 14.25h-7.5A.75.75 0 0 1 3.5 13.5V2.25A.5.5 0 0 1 4 1.75Z" />
    <path className="file-type-fold" d="M9.25 1.75V5h3.25" />
    {glyph === 'image' ? <circle className="file-type-mark-fill" cx="9.9" cy="7.9" r=".85" /> : null}
    {GLYPHS[glyph] ? <path className={FILLED.has(glyph) ? 'file-type-mark-fill' : 'file-type-mark'} d={GLYPHS[glyph]} /> : null}
  </svg>;
}
