---
name: Crossnode Workstation
description: Calm, high-clarity graphite workstation aesthetic for dispatching AI coding agents, auditing operations, and managing squads.
colors:
  primary: "#c96442"
  primary-ink: "#a24e30"
  saffron: "#c98a1c"
  moss: "#2f8a57"
  plum: "#7c5cc4"
  brick: "#d0393e"
  surface-bg: "#f0eee6"
  surface-paper: "#faf9f5"
  surface-subtle: "#f5f3ec"
  surface-selected: "#e8e6dc"
  ink: "#141413"
  ink-secondary: "#4d4c48"
  ink-muted: "#696862"
  line: "#e2dfd5"
  line-strong: "#d2cec3"
  on-ink: "#faf9f5"
typography:
  headline:
    fontFamily: "Inter, Segoe UI Variable Text, -apple-system, SF Pro Text, PingFang SC, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Inter, Segoe UI Variable Text, -apple-system, SF Pro Text, PingFang SC, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Inter, Segoe UI Variable Text, -apple-system, SF Pro Text, PingFang SC, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "-0.003em"
  label:
    fontFamily: "Inter, Segoe UI Variable Text, -apple-system, SF Pro Text, PingFang SC, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "0.02em"
  mono:
    fontFamily: "JetBrains Mono, Cascadia Code, Cascadia Mono, SF Mono, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
rounded:
  sm: "6px"
  md: "8px"
  lg: "12px"
  pill: "999px"
spacing:
  xs: "6px"
  sm: "10px"
  md: "18px"
  lg: "24px"
  xl: "36px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    height: "32px"
    padding: "0 14px"
  button-secondary:
    backgroundColor: "{colors.surface-paper}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    height: "32px"
    padding: "0 14px"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.ink-secondary}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    height: "32px"
    padding: "0 14px"
  control-input:
    backgroundColor: "{colors.surface-paper}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    height: "34px"
    padding: "0 10px"
  surface-card:
    backgroundColor: "{colors.surface-paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "16px 18px"
---

# Design System: Crossnode Workstation

## Overview

**Creative North Star: "The Graphite Dispatch Desk"**

Crossnode Workstation follows an Operate-first editorial aesthetic inspired by Claude Code: calm neutral paper surfaces paired with crisp hairline structural dividers, high-contrast ink typography, and deliberate whitespace so operational state stands out without chrome competing for attention. Light mode offers two palettes selected via `<html data-light-palette>`: the default **Warm ivory** ladder (`#f0eee6` pampas canvas, `#faf9f5` ivory panels, warm hairlines and slate ink; the token values in the front matter) and **Classic white** (`#f7f7f5` graphite canvas, `#ffffff` panels, neutral hairlines, `#0d0d0d` ink). The palette only applies while the page is light (explicit light, or auto with a light OS); Dark mode mirrors the exact structure on low-glare obsidian surfaces (`#0a0a0a` canvas, `#111111` panels).

Because developers monitor live sessions, inspect diffs, and reconcile uncertain operations here, the interface avoids decorative theater. Status colors never appear as ornament — they mark active work, waiting states, verified success, supervision, and failure alongside clear geometric glyphs.

**Key Characteristics:**
- Neutral graphite surfaces with 1px structural hairlines instead of drop shadows.
- Ink-filled pill primary actions (`--ink` on light/dark inversion) and uniform `34px` rounded-rectangle form controls.
- Flat borderless navigation rails paired with bordered detail surfaces and flush underlined tabs.
- Restrained state transitions using smooth exponential deceleration with full `prefers-reduced-motion` support.

## Colors

A restrained monochromatic surface ladder keeps focus on transcripts, code, and status indicators while five functional semantic accents encode system state. Dark-mode equivalents live in `.impeccable/design.json`.

### Primary
- **Warm Persimmon** (`primary`): Focus outlines, live activity indicators, active streaming cursors, and primary interactive highlights.
- **Deep Persimmon Ink** (`primary-ink`): High-contrast text accent for inline links, warnings tied to active attention, and active validation hints.

### Secondary
- **Saffron Amber** (`saffron`): Pending/waiting states and non-blocking configuration warnings.
- **Studio Moss** (`moss`): Verified completion, healthy nodes/services, and accepted tasks.
- **Supervisory Plum** (`plum`): Squad supervisors, review states, and evaluation roles.
- **Brick Red** (`brick`): Execution failures, rejected actions, and destructive confirmations.

### Neutral
- **Graphite Canvas** (`surface-bg`): Outer page and navigation rail backdrop (`#f0eee6` pampas in light).
- **Card Paper** (`surface-paper`): Elevated panel, input, dialog, and active detail card surface.
- **Tonal Wash** (`surface-subtle`): Nested info blocks, preformatted code wells, and segmented control tracks.
- **Selection Field** (`surface-selected`): Selected rail item fill (`--paper-3`) with crisp text weight contrast instead of left stripe bars.
- **Primary / Secondary / Muted Ink** (`ink`, `ink-secondary`, `ink-muted`): Stepped ink hierarchy tuned so even muted metadata maintains `>= 4.5:1` WCAG AA contrast against subtle surfaces.
- **Hairline Borders** (`line`, `line-strong`): `1px` dividers and input/button outlines.

### Named Rules
**The Earned Accent Rule.** Chromatic accents denote state or active focus only — never use gradient text, rainbow chips, or decorative colored card strips.

**The Agent Progress Rule.** Progress inside an agent's own work (running step dots, task checklist rings and ticks) wears that agent's colour (`--agent-dot`; Antigravity's checklist blends blue into violet). Failure, interruption, and skipped states keep the shared semantic colours for every agent, and Warm Persimmon there belongs to Claude.

**The Single Selection Cue Rule.** Highlight active rail rows via tonal fill (`surface-selected`) and semibold text weight rather than colored `border-left` tabs.

## Typography

**Body Font:** System UI & CJK grotesque sans stack (`Inter`, `Segoe UI Variable Text`, `SF Pro Text`, `PingFang SC`, `Microsoft YaHei UI`).
**Mono Font:** Developer monospace stack (`JetBrains Mono`, `Cascadia Code`, `SF Mono`, `Consolas`) with `tnum` tabular numerals for timestamps, IDs, counts, and exit codes.

**Character:** Compact, pragmatic hierarchy designed for bilingual Chinese/English technical UI at desktop DPI with tight scale steps and readable line spacing.

### Hierarchy
- **Headline** (`600`, `24px`, `1.25`, `-0.03em`): Top-of-page view titles in `.page-head`.
- **Title** (`600`, `14px`, `1.4`, `-0.01em`): Section headers, detail panel headings, dialog titles.
- **Body** (`400`, `13.5px`, `1.55`, `-0.003em`): Default prose, form inputs (`14px`), list titles.
- **Transcript** (`400`, `15px`, `1.65`): Conversation messages; operation and thinking lines are `14px` in `ink-3` on the same left edge. A running turn has a single live row at the bottom (the agent's own glyph, current operation, time and tokens) that stays one element for the whole turn while summaries and text slide in above it; it is the same for every agent, only the glyph and the brand colour of its status words differ. Compacting the context is a state of its own; once done it leaves a hairline across the transcript with the sizes before and after.
- **Label** (`600`, `12px`, `1.35`, `+0.02em`): Table headers, metadata keys, badge labels, muted subtitles.
- **Mono** (`400`, `12px / 0.88em`, `1.5`): File paths, commit hashes, operation/agent IDs, node hosts, diffs.

### Named Rules
**The Fixed Desktop Scale Rule.** Use deliberate pixel tokens over viewport fluid clamping so headings stay predictable inside split panes and fixed sidebars.

## Layout

Crossnode opens with a fixed `232px` left navigation rail paired with a scrollable main pane constrained to `1360px` max width (`28px 36px 72px` desktop padding). Every management view opens with `.page-head` (title + concise 1-line `.lede` left, aligned action buttons right) over a `1px` bottom divider.

Two-column views pair a borderless `256px–300px` left selection rail (`--paper-3` active fill, `8px` radius) separated by a `1px` vertical hairline or grid gap from a `surface-paper` detail card (`12px` radius, `24px` inner padding). Below `1080px` and `780px`, split panes stack cleanly into single-column layouts with horizontal scrollable tabs or compact member strips.

## Elevation & Depth

Surfaces are flat by default (`box-shadow: none`) and separate depth strictly through tonal surface shifts (`surface-bg` -> `surface-paper` -> `surface-subtle`) bounded by `1px` borders. Ambient lift shadows (`--shadow-lift`) are reserved exclusively for transient overlays: native `<dialog>` modals, floating `<Select>` popovers (`position: fixed`), context menus, and fixed toast/intent trays.

### Named Rules
**The Flat-by-Default Rule.** Cards, list rows, and panels rest flush on the page with `1px` borders; shadows appear only on transient floating overlays.

## Shapes

- **Tight Chips & Badges (`6px`)**: `.tag`, compact `.btn.sm` actions inside cards, monospace kbd pills.
- **Interactive Controls (`8px`)**: All inputs, textareas, custom `<Select>` triggers, segmented switches, and rail rows (`34px` uniform form-control height).
- **Structural Cards & Dialogs (`10px–12px`)**: Panels, split detail cards, modal dialogs (`12px–14px`), option popovers.
- **Pill Actions & Status (`999px`)**: Standard header buttons (`32px`) and status `<Pill>`s (`22px`, always pairing shape glyph + label).

## Components

### Buttons
- **Shape:** Full pill (`999px`) at `32px` standard height (`26px` for inline `.sm`), centered `17px` icon + `13px` semibold label.
- **Primary (`variant="primary"`):** High-contrast ink fill (`--ink` / `--on-ink`), reserved for the single main creation or commit action per screen.
- **Secondary & Pressed Toggle:** Transparent/paper fill with `1px` `--line-strong` outline; toggle buttons use `aria-pressed="true"` tinted with `--paper-3`.
- **Quiet (`variant="quiet"`):** Borderless action for secondary header utilities (`刷新`, `历史`), revealing `--hover` wash only on pointer/focus.

### Inputs / Fields
- **Style:** Unified `--control-h` (`34px`) height, `--control-px` (`10px`) horizontal padding, `14px` text size, and `8px` radius shared identically across native `<input>` and custom floating `<Select>`.
- **Focus & Disabled:** `2px` persimmon outline with `2px` offset on `:focus-visible`; distinct low-contrast muted background, subtle border, and `not-allowed` cursor on `:disabled` in both light and dark themes.

### Cards / Containers
- **Style:** `surface-paper` fill, `1px` `--line` border, `10px–12px` radius, clean hairline headers (`.panel-head`). Never nest bordered cards inside other bordered cards unless functionally scoped (e.g., collapsible sub-sections inside a detail workspace).

### Navigation
- **Tabs:** Transparent background flush on a `1px` `--line` rule (`padding: 0`, `gap: 18px`), active tab highlighted with a crisp `2px solid var(--ink)` bottom underline (zero negative-margin clipping inside scrollable containers).
- **Rail Selection:** Borderless `8px`-radius rows inside split views using `--hover` and `--paper-3` selected state.

### Chips
- **Status Pills:** `22px` height pill with a semantic shape `<Glyph>` and `12%` tinted tone background. Unknown outcomes use calm muted fill + hairline border rather than repeating stripe hatches.

## Do's and Don'ts

### Do:
- **Do** keep `<Select>` and `<input>` sizing locked to the shared `--control-*` CSS variables (`34px` height, `8px` radius, `14px` font).
- **Do** end every list-selection highlight with tonal contrast (`--paper-3` + semibold weight) instead of colored edge bars.
- **Do** verify every visual change across both Light (`data-theme="light"`) and Dark (`data-theme="dark"`) themes at `1360x900` desktop and `<960px` stacked widths.

### Don't:
- **Don't** place eyebrows, kickers, or uppercase breadcrumbs above view headings (`.page-head` leads straight with `h1`).
- **Don't** wrap `<Tabs>` inside a bordered `.panel` box, add `border-left` accent tabs (`>= 2px`) to cards/notices, or use bounce (`cubic-bezier(..., >1, ...)`) / repeating diagonal hatch patterns.
- **Don't** duplicate raw enum identifiers visibly next to localized Chinese labels — expose technical keys via tooltips (`title`) or collapsible detail blocks.
- **Don't** modify, re-encode, or remove character animations, portraits, or provider badge assets under `packages/workbench/src/assets/`.
