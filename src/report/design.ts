/**
 * zita's page design, in code: the values `docs/page-design.md` names, the
 * base style every page starts from, the embedded fonts, and the helper that
 * draws a frame. A new page imports this module instead of copying numbers.
 *
 * The look: a terminal UI on pure black. One mono face (JetBrains Mono, with
 * IBM Plex Mono's digits) on a character grid; rounded frames drawn as
 * shapes, with the title set into the top edge; no gradients; colour only for
 * meaning. Every font is carried inside the page, so it loads nothing.
 */
import { readFileSync } from "node:fs";

/** The colours. Neutrals are tinted greys; the three colours each mean one thing, and never alone: a shape or a word says it too. */
export const COLORS = {
  /** The ground: pure black. */
  bg: "#000000",
  /** Text and lines that matter. A soft off-white, not white, so long reading does not glare. */
  ink: "#d6d9de",
  muted: "#878d98",
  faint: "#4d525c",
  /** Frames and rules, at full or low opacity. */
  edge: "#c3c8d0",
  /** Bars and marks that are counts, with no good or bad in them. */
  bar: "#a4aab4",
  /** Picked, focused, or a link. */
  accent: "#82aaf0",
  /** Closer to the target: fixed, clean. */
  better: "#7fc490",
  /** Further from it, overruled, drift, to calibrate. */
  worse: "#ee8a6f",
} as const;

/** How faint a low frame or rule is, against a full one. */
export const LOW_OPACITY = 0.3;

/** How much quieter a part is drawn: `dimmed`, a second shade of one colour (waived beside rejected); `ghost`, the faint frame of an empty chart. */
export const QUIET = { dimmed: 0.6, ghost: 0.45 } as const;

/** Sizes, in CSS pixels. The unit of layout is the character cell (`ch`) and the row. */
export const SIZES = {
  text: 13,
  row: 20,
  /** On a wide screen (2,000 px and over). */
  textWide: 14,
  rowWide: 22,
  /** The one big number a view leads with. */
  headline: 36,
  /** Labels and ticks inside a chart. */
  chartText: 11.5,
  /** Rounded corners: panels, fields, tooltips. */
  radiusPanel: 10,
  radiusField: 6,
  radiusTooltip: 7,
  /** Dotted lines: round dots this far apart. */
  dotGap: 7,
  /** Double lines: this far apart. */
  doubleGap: 6,
  /** Below this width a page stacks into one column. */
  narrow: 1100,
  /** From this width a page is laid out wide. */
  wide: 2000,
  /** The least room under the header a view fills, on a window too short to hold more. */
  roomMin: 320,
} as const;

/** The four line styles. */
export type BorderKind = "single solid" | "double solid" | "single dotted" | "double dotted";
/** Full: what is picked, focused or narrowed now. Low: at rest. */
export type BorderLevel = "full" | "low";

/** The one job of each border style: every frame and rule on a page takes the style of its job. */
export const BORDERS: readonly { kind: BorderKind; level: BorderLevel; job: string }[] = [
  { kind: "single solid", level: "full", job: "the focused panel" },
  { kind: "single solid", level: "low", job: "a panel or a field at rest" },
  { kind: "double solid", level: "full", job: "an opened detail (a check, a branch)" },
  { kind: "double solid", level: "low", job: "a dialog or the page's frame" },
  { kind: "single dotted", level: "full", job: "a tooltip and its leader, a filter that is set" },
  { kind: "single dotted", level: "low", job: "rules inside a panel: rows, gridlines, the key line" },
  { kind: "double dotted", level: "full", job: "a panel narrowed by a filter" },
  { kind: "double dotted", level: "low", job: "an empty or partial state" },
];

/** The faces, each cut down to the characters a page uses (`scripts/subset-fonts.sh`), under the SIL Open Font License 1.1. */
const FONT_FILES = [
  { family: "zita mono", weight: 400, file: "jetbrains-mono-regular.woff2", range: null },
  { family: "zita mono", weight: 700, file: "jetbrains-mono-bold.woff2", range: null },
  { family: "zita digits", weight: 400, file: "plex-mono-digits-regular.woff2", range: "U+0030-0039" },
  { family: "zita digits", weight: 700, file: "plex-mono-digits-bold.woff2", range: "U+0030-0039" },
] as const;

/** The font stack: Plex's digits first (they cover 0 to 9 only), then JetBrains Mono, then the system's mono. Both are 0.6 em wide, so the grid holds. */
export const MONO = `"zita digits", "zita mono", ui-monospace, Menlo, Consolas, monospace`;

const FONTS_DIR = new URL("../../fonts/", import.meta.url);

let fontFaces: string | null = null;
/** The fonts as `@font-face` rules carrying the files themselves, read once. */
export function fontStyle(): string {
  fontFaces ??= FONT_FILES.map((font) => {
    const data = readFileSync(new URL(font.file, FONTS_DIR)).toString("base64");
    const range = font.range === null ? "" : ` unicode-range: ${font.range};`;
    return `@font-face { font-family: "${font.family}"; font-weight: ${String(font.weight)}; font-style: normal; font-display: block; src: url(data:font/woff2;base64,${data}) format("woff2");${range} }`;
  }).join("\n");
  return fontFaces;
}

/** A colour of `COLORS` at an opacity, as `rgba(…)`. */
export function tint(hex: string, opacity: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgba(${String((value >> 16) & 255)}, ${String((value >> 8) & 255)}, ${String(value & 255)}, ${String(opacity)})`;
}

/** How opaque the dots of a low rule inside a panel are: a little more than a low frame, as dots are thinner than a line. */
const RULE_OPACITY = 0.38;

/** A dotted rule as a repeated image: a CSS border cannot space its dots. */
const dottedRule = (opacity: number) =>
  `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='${String(SIZES.dotGap)}' height='2'><circle cx='1' cy='1' r='0.8' fill='${tint(COLORS.edge, opacity)}'/></svg>")`;

/**
 * The base style of a page: the tokens as CSS variables, the type, panels
 * with their frames, tables, the tooltip and the key line. A page adds its
 * own layout after it.
 */
export function baseStyle(): string {
  const c = COLORS;
  return String.raw`
${fontStyle()}
:root {
  --bg: ${c.bg}; --ink: ${c.ink}; --muted: ${c.muted}; --faint: ${c.faint}; --edge: ${c.edge}; --accent: ${c.accent}; --better: ${c.better}; --worse: ${c.worse};
  --low: ${String(LOW_OPACITY)}; --dimmed: ${String(QUIET.dimmed)}; --ghost: ${String(QUIET.ghost)}; --chart-text: ${String(SIZES.chartText)}px; --sel: ${tint(c.ink, 0.11)}; --neutral: ${tint(c.accent, 0.22)}; --tint: ${tint(c.ink, 0.06)}; --tint-on: ${tint(c.ink, 0.12)}; --corner: ${tint(c.worse, 0.07)};
  --bar: ${c.bar}; --edge-lo: ${tint(c.edge, LOW_OPACITY)}; --veil: ${tint(c.bg, 0.72)};
  --text: ${String(SIZES.text)}px; --row: ${String(SIZES.row)}px; --headline: ${String(SIZES.headline)}px;
  --r-panel: ${String(SIZES.radiusPanel)}px; --r-field: ${String(SIZES.radiusField)}px; --r-tip: ${String(SIZES.radiusTooltip)}px;
  --dot: ${String(SIZES.dotGap)}px; --double: ${String(SIZES.doubleGap)}px;
  --mono: ${MONO};
  --rule-lo: ${dottedRule(RULE_OPACITY)};
  color-scheme: dark;
}
@media (min-width: ${String(SIZES.wide)}px) { :root { --text: ${String(SIZES.textWide)}px; --row: ${String(SIZES.rowWide)}px; } }
* { box-sizing: border-box; }
html, body { background: var(--bg); }
body { margin: 0; color: var(--ink); font: var(--text)/var(--row) var(--mono); font-variant-ligatures: none; font-variant-numeric: tabular-nums; }
button, select, input { font: inherit; color: inherit; }
:focus { outline: none; }
:focus-visible { outline: 1px dotted var(--accent); outline-offset: 2px; }
b, strong { font-weight: 700; }
p { margin: 0; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.mu { color: var(--muted); } .fa { color: var(--faint); } .ac { color: var(--accent); } .ink { color: var(--ink); }
.better { color: var(--better); } .worse { color: var(--worse); }
.pre { white-space: pre; }
.row { display: flex; align-items: center; gap: 2ch; white-space: pre; min-width: 0; }
.row .right { margin-left: auto; }

/* Panels: the frame is a drawn shape (frame()), the title is set into its top edge. A panel fills its grid cell and is never taller than the room under the header (--room): a chart or an empty state grows into the room left (.grow), a list shrinks and scrolls inside, its header row in view (.list). */
.p { position: relative; border-radius: var(--r-panel); padding: 18px 20px 14px; min-width: 0; display: flex; flex-direction: column; max-height: var(--room, none); }
.p > * { flex: none; }
.p > .grow, .p > .empty { flex: 1 1 auto; }
.p > .list { flex: 0 1 auto; min-height: calc(2 * var(--row)); overflow: auto; }
.list thead th { position: sticky; top: 0; z-index: 1; background: var(--bg); }
.p.two { padding: 24px 26px 20px; }
.p > .t { position: absolute; z-index: 1; top: -10px; left: 14px; padding: 0 7px; background: var(--bg); color: var(--muted); white-space: pre; max-width: calc(100% - 28px); display: flex; }
/* Short of room, the question gives way first, then the title; the full-screen control never does. */
.p > .t > b, .p > .t > .q { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.p > .t > .q { flex-shrink: 1000; }
.p > .t b { color: var(--ink); }
.p:focus-within > .t b::before { content: "▸ "; color: var(--accent); }
/* The full-screen control, set into the top edge after the title: its key in the accent colour, then what it does. */
.p > .t .full-toggle { flex: none; background: none; border: 0; padding: 0; margin: 0; color: var(--muted); white-space: pre; cursor: pointer; }
.p > .t .full-toggle:hover { color: var(--ink); }
.p > .t .full-toggle:focus-visible { outline: 1px dotted var(--accent); outline-offset: 0; }
.frame { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
.frame rect { fill: none; stroke: var(--edge); stroke-width: 1; }
.frame.lo rect { stroke-opacity: var(--low); }
.frame .fo { x: 0.5px; y: 0.5px; width: calc(100% - 1px); height: calc(100% - 1px); rx: var(--r-panel); }
.frame .fi { x: calc(0.5px + var(--double)); y: calc(0.5px + var(--double)); width: calc(100% - 1px - 2 * var(--double)); height: calc(100% - 1px - 2 * var(--double)); rx: calc(var(--r-panel) - var(--double) + 1px); }
.frame.dot rect { stroke-width: 1.7; stroke-dasharray: 0 var(--dot); stroke-linecap: round; }
.p.s:focus-within > .frame.lo rect { stroke-opacity: 1; }

/* Tables on the grid: rows ruled with dots. */
table { border-collapse: separate; border-spacing: 0; width: 100%; }
th { text-align: left; font-weight: 400; color: var(--faint); padding: 0 2ch 3px 0; white-space: pre; vertical-align: bottom; }
td { padding: 1px 2ch 2px 0; white-space: pre; background: var(--rule-lo) repeat-x left bottom; vertical-align: top; }
tr:last-child > td { background-image: none; }
th:last-child, td:last-child { padding-right: 0.5ch; }
.n { text-align: right; }

/* The tooltip: exact values on hover or focus. */
.tip { position: fixed; z-index: 20; pointer-events: none; background: var(--bg); padding: 8px 12px; border-radius: var(--r-tip); white-space: pre; max-width: 64ch; display: none; }
.tip.on { display: block; }
.tip .frame .fo { rx: var(--r-tip); }

/* The key line. */
.keys { background: var(--bg) var(--rule-lo) repeat-x left top; padding: 6px 20px 5px; color: var(--muted); white-space: pre; display: flex; flex-wrap: wrap; gap: 0 3ch; }
.keys b { color: var(--accent); font-weight: 400; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; scroll-behavior: auto !important; } }
`;
}

/**
 * Draws a frame: single or double, solid or dotted, full or low. A page's
 * script carries it (`DESIGN_SCRIPT`) and puts it first in the element it
 * frames, which takes the class `p` (and `two` when double) for its padding.
 */
export function frame(kind: BorderKind, level: BorderLevel): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "frame" + (kind.endsWith("dotted") ? " dot" : "") + (level === "low" ? " lo" : ""));
  svg.setAttribute("aria-hidden", "true");
  const outer = document.createElementNS(NS, "rect");
  outer.setAttribute("class", "fo");
  svg.appendChild(outer);
  if (kind.startsWith("double")) {
    const inner = document.createElementNS(NS, "rect");
    inner.setAttribute("class", "fi");
    svg.appendChild(inner);
  }
  return svg;
}

/** The functions a page's script carries from here. */
export const DESIGN_SCRIPT = [frame] as const;
