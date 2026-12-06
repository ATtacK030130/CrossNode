/** Native Claude accepts a terminal [1m] context selector. Preserve it verbatim;
 * arbitrary bracket expressions, whitespace and shell syntax are not model IDs.
 * Kept free of zod so the workbench can import it without bundling the schema library. */
export const modelIdentifier = /^(?=.{1,200}$)[A-Za-z0-9][A-Za-z0-9._:/@+-]*(?:\[1m\])?(?![\s\S])/;
