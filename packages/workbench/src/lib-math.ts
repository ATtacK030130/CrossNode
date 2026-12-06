import { Fragment, createElement, type CSSProperties, type ReactNode } from "react";

export interface TemmlOptions {
  displayMode?: boolean;
  throwOnError?: boolean;
  trust?: boolean;
  strict?: boolean;
  maxExpand?: number;
  maxSize?: [number, number];
  wrap?: "none" | "tex" | "=";
  macros?: Record<string, unknown>;
}

export interface TemmlRenderer {
  __renderToMathMLTree: (expression: string, options?: TemmlOptions) => unknown;
}

export interface TemmlAstNode {
  type?: string;
  text?: string;
  href?: string;
  src?: string;
  attributes?: Record<string, string>;
  classes?: string[];
  style?: Record<string, string | number>;
  children?: TemmlAstNode[];
}

const ALLOWED_MATHML_TAGS = new Set([
  "math",
  "mi",
  "mn",
  "mo",
  "ms",
  "mspace",
  "mtext",
  "mrow",
  "mfrac",
  "msqrt",
  "mroot",
  "mstyle",
  "merror",
  "mpadded",
  "mphantom",
  "msub",
  "msup",
  "msubsup",
  "munder",
  "mover",
  "munderover",
  "mmultiscripts",
  "mprescripts",
  "none",
  "mtable",
  "mtr",
  "mtd",
  "menclose",
  "semantics",
  "annotation",
  "mlabeledtr",
]);

const BLOCKED_ATTRS = new Set(["class", "classname", "style", "href", "src", "xmlns"]);

let cachedTemml: TemmlRenderer | null = null;
let pendingTemml: Promise<TemmlRenderer> | null = null;

export function getLoadedTemml(): TemmlRenderer | null {
  return cachedTemml;
}

export function loadTemml(): Promise<TemmlRenderer> {
  if (cachedTemml) return Promise.resolve(cachedTemml);
  if (!pendingTemml) {
    pendingTemml = import("temml").then((mod) => {
      const candidate = (mod as { default?: unknown }).default ?? mod;
      const resolved = candidate as TemmlRenderer;
      cachedTemml = resolved;
      return resolved;
    });
  }
  return pendingTemml;
}

function normalizeStyleKey(key: string): string {
  if (key.startsWith("--")) return key;
  return key.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function toReactStyle(raw?: Record<string, string | number>): CSSProperties | undefined {
  if (!raw) return undefined;
  const out: Record<string, string | number> = {};
  let hasAny = false;
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || value === "") continue;
    out[normalizeStyleKey(key)] = value;
    hasAny = true;
  }
  return hasAny ? (out as CSSProperties) : undefined;
}

function toReactProps(node: TemmlAstNode, key: number): Record<string, unknown> {
  const props: Record<string, unknown> = { key };
  const classes: string[] = [];
  if (Array.isArray(node.classes)) {
    for (const cls of node.classes) {
      if (cls) classes.push(cls);
    }
  }
  if (node.attributes) {
    for (const [attr, value] of Object.entries(node.attributes)) {
      const lower = attr.toLowerCase();
      if (lower === "class") {
        if (value) classes.push(value);
        continue;
      }
      if (lower.startsWith("on") || BLOCKED_ATTRS.has(lower)) continue;
      props[attr] = value;
    }
  }
  if (classes.length > 0) props.className = classes.join(" ");
  const style = toReactStyle(node.style);
  if (style) props.style = style;
  return props;
}

export function temmlNodeToReact(node: TemmlAstNode, key = 0): ReactNode {
  if (!node) return null;
  if (typeof node.text === "string") return node.text;
  // Never emit embedded images from TeX expressions.
  if (typeof node.src === "string") return null;

  const children = Array.isArray(node.children)
    ? node.children.map((child, index) => temmlNodeToReact(child, index))
    : [];

  // MathML element node
  if (typeof node.type === "string") {
    const tag = node.type.toLowerCase();
    if (!ALLOWED_MATHML_TAGS.has(tag)) {
      return createElement(Fragment, { key }, ...children);
    }
    return createElement(tag, toReactProps(node, key), ...children);
  }

  // AnchorNode (e.g. \ref): keep as inert <span> so math cannot hijack SPA hash routes.
  if (typeof node.href === "string") {
    return createElement("span", toReactProps(node, key), ...children);
  }

  // Span node (e.g. \cancel / equation counter)
  if (
    (Array.isArray(node.classes) && node.classes.length > 0) ||
    (node.style && Object.keys(node.style).length > 0) ||
    (node.attributes && Object.keys(node.attributes).length > 0)
  ) {
    return createElement("span", toReactProps(node, key), ...children);
  }

  // DocumentFragment
  return createElement(Fragment, { key }, ...children);
}

export type MathRenderResult =
  | { ok: true; node: ReactNode }
  | { ok: false; error: string };

export function renderMathWithTemml(
  temml: TemmlRenderer,
  tex: string,
  displayMode: boolean,
): MathRenderResult {
  try {
    const ast = temml.__renderToMathMLTree(tex, {
      displayMode,
      throwOnError: true,
      trust: false,
      strict: false,
      maxExpand: 200,
      maxSize: [20, 20],
      wrap: displayMode ? "none" : "tex",
      macros: {},
    }) as TemmlAstNode;
    return { ok: true, node: temmlNodeToReact(ast, 0) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message };
  }
}
