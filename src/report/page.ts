/**
 * The report's page: one self-contained HTML file, a fixed template that
 * reads only the report's data, embedded in it as a JSON block
 * (`<script type="application/json" id="zita-report-data">`).
 *
 * It loads nothing from outside: no script, style, font or image by URL. Its
 * fonts are carried inside it, and its charts are drawn by its own code
 * (`page-script.ts`), from the shapes the shared functions return
 * (`REPORT_COUNTING` and `REPORT_CHARTS`), carried in its script as they
 * are. Every text from the data (flagged code, reasons, titles, file names)
 * is put on the page as text, never as markup. Its view, filters and picks
 * live in the page's address (`#view=checks&zone=TST…`), so a refresh, the
 * back button or a shared link keeps them. Its look is zita's page design
 * (`design.ts`, `docs/page-design.md`).
 */
import { ENOUGH_DECISIONS, OVERRULED_ENOUGH, REPORT_CHARTS, REPORT_COUNTING } from "../findings-counts.ts";
import { NO_CHECK } from "../findings-summary.ts";
import { STAGES } from "../turn-end/run.ts";
import { baseStyle, DESIGN_SCRIPT, SIZES } from "./design.ts";
import { REPORT_VERSION, type ReportData } from "./data.ts";
import { PAGE_SCRIPT } from "./page-script.ts";

/** The id of the block that holds the data. */
export const DATA_BLOCK_ID = "zita-report-data";

/** Past this many bytes of data, the page says it holds more than it is tested at, and suggests `--since`: twice the 3 months of a team of 6 it is tested with. */
export const LARGE_DATA_BYTES = 30_000_000;

/** The data as a JSON block's text: a `<` is escaped, so no text in it can end the block or open a tag. */
function dataBlock(data: ReportData): string {
  return JSON.stringify(data).replaceAll("<", "\\u003c");
}

/** The page, with `data` embedded. */
export function renderReport(data: ReportData): string {
  const carried = [...REPORT_COUNTING, ...REPORT_CHARTS, ...DESIGN_SCRIPT].map((fn) => fn.toString()).join("\n\n");
  // What the page's code shares with zita's: written in from their one owner.
  const constants = Object.entries({ DATA_ID: DATA_BLOCK_ID, VERSION: REPORT_VERSION, NO_CHECK, STAGES: ["edit", ...STAGES], ENOUGH: ENOUGH_DECISIONS, OFTEN: OVERRULED_ENOUGH, LARGE_BYTES: LARGE_DATA_BYTES, ROOM_MIN: SIZES.roomMin })
    .map(([name, value]) => `var ${name} = ${JSON.stringify(value)};`)
    .join("\n");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>zita report</title>",
    `<style>${baseStyle()}${style()}</style>`,
    "</head>",
    '<body><div id="app"></div>',
    `<script type="application/json" id="${DATA_BLOCK_ID}">${dataBlock(data)}</script>`,
    `<script>\n"use strict";\n${constants}\n${carried}\n${PAGE_SCRIPT}\n</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/** The report's own layout, after the base style: the header, the views' grids, the charts' marks. */
const style = () => String.raw`
.page { position: relative; min-height: 100vh; display: flex; flex-direction: column; max-width: 2480px; margin: 0 auto; }
header.top { position: sticky; top: 0; z-index: 5; background: var(--bg); padding: 12px 20px 10px; display: grid; gap: 8px; }
.wrap { flex-wrap: wrap; row-gap: 6px; }
.tabs { gap: 1ch; }
.tab { padding: 0 1ch; border-radius: 5px; color: var(--muted); cursor: pointer; background: none; border: 0; }
.tab[aria-selected="true"] { background: var(--ink); color: var(--bg); font-weight: 700; }
.tab:hover { color: var(--ink); }
.tab[aria-selected="true"]:hover { color: var(--bg); }
.fields { display: flex; flex-wrap: wrap; gap: 6px 1.2ch; justify-content: flex-end; }
.field { position: relative; padding: 1px 1.2ch; color: var(--muted); white-space: pre; cursor: pointer; }
.field .v { color: var(--ink); }
.field select { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; }
.field .frame .fo { rx: var(--r-field); }
.field:focus-within .frame rect { stroke-opacity: 1; }
main { flex: 1; padding: 14px 20px 18px; }
footer.keys { position: sticky; bottom: 0; z-index: 5; }
.cap { color: var(--muted); max-width: 100ch; }
.note { margin-top: 6px; }
/* A view is one grid that fills at least the room under the header; its rows share what is left, and each panel stretches to its cell. */
.view { display: grid; gap: 22px 18px; grid-template-columns: minmax(0, 1fr); min-height: var(--room, 0); }
.v-over { grid-template-columns: minmax(0, 2fr) minmax(360px, 1fr); grid-template-areas: "distance calibration" "debt debt" "drift drift"; }
.v-over > [data-key="panel:distance"] { grid-area: distance; } .v-over > [data-key="panel:calibration"] { grid-area: calibration; }
.v-over > [data-key="panel:debt"] { grid-area: debt; } .v-over > [data-key="panel:drift"] { grid-area: drift; }
.v-split > .p:only-child { grid-column: 1 / -1; }
@media (min-width: ${String(SIZES.wide)}px) {
  .v-over { grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); grid-template-areas: "distance calibration" "debt drift"; }
  .v-split { grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); }
}
@media (max-width: ${String(SIZES.narrow)}px) { .v-over { grid-template-columns: minmax(0, 1fr); grid-template-areas: "distance" "calibration" "debt" "drift"; } }
.headline { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 3ch; white-space: pre; margin-bottom: 6px; }
.headline .num { font-weight: 700; font-size: var(--headline); line-height: 1.05; letter-spacing: -0.01em; }
th button { all: unset; cursor: pointer; }
th button:hover, th[aria-sort] button { color: var(--ink); }
th button:focus-visible { outline: 1px dotted var(--accent); }
th[aria-sort="descending"] button::after { content: " ▾"; }
th[aria-sort="ascending"] button::after { content: " ▴"; }
tr.pick { cursor: pointer; }
tr.pick:hover > td, tr.pick:focus > td, tr.on > td { background-color: var(--sel); }
tr.on > td:first-child, tr.pick:focus > td:first-child { border-radius: 5px 0 0 5px; }
tr.on > td:last-child, tr.pick:focus > td:last-child { border-radius: 0 5px 5px 0; }
.it:focus { outline: none; }
.scroll { overflow-x: auto; }
.tall { max-height: 260px; overflow-y: auto; margin-top: 6px; }
caption.more { caption-side: bottom; text-align: left; padding-top: 4px; }
.crumbs { gap: 1ch; margin-bottom: 8px; }
.debt { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 3ch; }
.debt > :not(.sized) { align-self: start; }
@media (max-width: ${String(SIZES.narrow)}px) { .debt { grid-template-columns: minmax(0, 1fr); } }
.blk { color: var(--bar); }
.blk .rest { color: var(--faint); }
.term { text-decoration: underline dotted var(--faint); text-underline-offset: 3px; cursor: help; }
.term:focus-visible { outline: 1px dotted var(--accent); }
.line .code { margin: 1px 0 3px 4ch; }
.empty.tall-empty { min-height: 320px; }
.blk .fill { display: inline-block; height: 0.8em; vertical-align: -0.05em; background: currentColor; border-radius: 1px; }
.blk .nj { color: var(--accent); }
.blk.warm { color: var(--worse); }
.dec .a { color: var(--bar); } .dec .u { color: var(--ink); } .dec .r { color: var(--worse); } .dec .w { color: var(--worse); opacity: var(--dimmed); } .dec .o { color: var(--accent); }
.sized { min-width: 0; position: relative; }
svg.chart { display: block; width: 100%; height: auto; overflow: visible; }
.sized > svg.chart { position: absolute; inset: 0; height: 100%; }
svg text { font: var(--chart-text) var(--mono); fill: var(--muted); }
svg .halo { paint-order: stroke; stroke: var(--bg); stroke-width: 4px; stroke-linejoin: round; }
svg .t-ink { fill: var(--ink); } svg .t-b { fill: var(--ink); font-weight: 700; } svg .t-fa { fill: var(--faint); } svg .t-mu { fill: var(--muted); }
svg .t-better { fill: var(--better); } svg .t-worse { fill: var(--worse); } svg .t-ac { fill: var(--accent); }
svg .grid { stroke: var(--edge); stroke-opacity: var(--low); stroke-width: 1.5; stroke-dasharray: 0 var(--dot); stroke-linecap: round; fill: none; }
svg .axis { stroke: var(--edge); stroke-opacity: var(--low); stroke-width: 1; }
svg .lead { stroke: var(--edge); stroke-width: 1.5; stroke-dasharray: 0 var(--dot); stroke-linecap: round; fill: none; }
svg .lead.worse-lead { stroke: var(--worse); }
svg .line { fill: none; stroke: var(--ink); stroke-width: 1.5; }
svg .mark { cursor: pointer; }
svg .mark:focus { outline: none; }
svg .mark:focus .hit, svg .mark:hover .hit { stroke: var(--edge); stroke-width: 1; stroke-dasharray: 0 4; stroke-linecap: round; }
svg .hit { fill: transparent; }
svg .pt { fill: var(--muted); } svg .pt-ac { fill: var(--accent); } svg .pt-better { fill: var(--better); } svg .end { fill: var(--ink); }
svg .jump { fill: var(--neutral); }
svg .jump-re { fill: none; stroke: var(--accent); stroke-width: 1.5; stroke-dasharray: 0 4; stroke-linecap: round; }
svg .gap { fill: none; stroke: var(--worse); stroke-width: 1.5; stroke-dasharray: 0 4; stroke-linecap: round; }
svg .box { fill: var(--tint); stroke: var(--edge); stroke-opacity: var(--low); }
svg .box.file { stroke-dasharray: 0 5; stroke-linecap: round; stroke-width: 1.5; }
svg .mark:hover .box, svg .mark:focus .box { stroke-opacity: 1; fill: var(--tint-on); }
svg .dot-solid { fill: var(--muted); } svg .dot-hot { fill: var(--worse); } svg .dot-hollow { fill: var(--bg); stroke: var(--muted); stroke-width: 1.2; }
svg .corner { fill: var(--corner); }
svg .bar-new, svg .bar-acc, svg .bar-shown { fill: var(--bar); } svg .bar-rej { fill: var(--worse); } svg .bar-dis { fill: var(--accent); }
svg .bar-drift { fill: var(--bg); stroke: var(--worse); stroke-width: 1.5; }
.items { display: grid; gap: 10px; align-content: start; margin-top: 10px; }
.item { display: grid; gap: 2px; padding-bottom: 9px; background: var(--rule-lo) repeat-x left bottom; }
.item:last-child { background: none; }
.item .head { display: flex; flex-wrap: wrap; gap: 0 2ch; color: var(--muted); }
.item .head > span, .item p { overflow-wrap: anywhere; }
.item .code { color: var(--ink); white-space: pre-wrap; word-break: break-word; padding-left: 2ch; border-left: 1px solid var(--edge-lo); }
.item .reason { white-space: pre-wrap; max-width: 100ch; }
.pill { padding: 0 0.8ch; border-radius: 4px; color: var(--bg); }
.pill.accept, .pill.upheld { background: var(--bar); }
.pill.reject, .pill.waived { background: var(--worse); }
.pill.dispute { background: var(--accent); }
.cols { display: grid; gap: 22px 4ch; grid-template-columns: repeat(auto-fit, minmax(440px, 1fr)); align-items: start; margin-top: 12px; }
details > summary { cursor: pointer; color: var(--muted); list-style: none; }
details > summary::before { content: "▸ "; color: var(--accent); }
details[open] > summary::before { content: "▾ "; }
details > summary::-webkit-details-marker { display: none; }
.empty { display: grid; place-content: center; text-align: center; gap: 2px; min-height: 140px; padding: 10px; }
.empty.short { min-height: 110px; }
.empty .mu { max-width: 64ch; margin: 0 auto; }
.ghost { opacity: var(--ghost); }
.stack { position: relative; display: flex; flex-direction: column; }
.stack > .ghost { flex: 1 1 auto; display: flex; flex-direction: column; }
.stack > .ghost > .sized { flex: 1 1 auto; }
.stack > .over { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; }
.stack > .over > div { background: var(--bg); padding: 8px 14px; display: grid; gap: 2px; }
.facts { margin-top: 14px; display: grid; grid-template-columns: max-content 1fr; gap: 2px 3ch; }
dialog { background: var(--bg); color: var(--ink); border: 0; padding: 0; max-width: min(110ch, 92vw); }
dialog::backdrop { background: var(--veil); }
dl.terms { display: grid; grid-template-columns: max-content 1fr; gap: 8px 3ch; margin: 0; }
dl.terms dt { color: var(--ink); font-weight: 700; white-space: pre; }
dl.terms dd { margin: 0; color: var(--muted); max-width: 80ch; }
.print-title { display: none; }
@media print {
  header.top, footer.keys { position: static; }
  .tip, footer.keys, .fields { display: none; }
  .print-view { break-before: page; display: grid; gap: 22px; }
  .print-view:first-child { break-before: auto; }
  .print-title { display: block; margin: 0; font-size: var(--text); color: var(--muted); }
  .view { min-height: 0; align-items: start; align-content: start; }
  .p { max-height: none; }
  .p > .list { overflow: visible; }
  .p > .t .full-toggle { display: none; }
  .sized > svg.chart { position: static; height: auto; }
}
`;
