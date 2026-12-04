/**
 * The report's page: one self-contained HTML file, a fixed template that
 * reads only the report's data, embedded in it as a JSON block
 * (`<script type="application/json" id="zita-report-data">`).
 *
 * It loads nothing from outside: no script, style, font or image by URL. Its
 * charts are drawn by its own code. It counts with the same functions as the
 * data builder (`REPORT_COUNTING`), carried in its script as they are. Every
 * text from the data (flagged code, reasons, titles, file names) is put on
 * the page as text, never as markup. Its filters, sort and picked check live
 * in the page's address (`#repo=…&zone=…`), so a refresh or a shared link
 * keeps them.
 */
import { REPORT_COUNTING } from "../findings-counts.ts";
import { NO_CHECK } from "../findings-summary.ts";
import { STAGES } from "../turn-end/run.ts";
import { REPORT_VERSION, type ReportData } from "./data.ts";

/** The id of the block that holds the data. */
export const DATA_BLOCK_ID = "zita-report-data";

/** The data as a JSON block's text: a `<` is escaped, so no text in it can end the block or open a tag. */
function dataBlock(data: ReportData): string {
  return JSON.stringify(data).replaceAll("<", "\\u003c");
}

/** The page, with `data` embedded. */
export function renderReport(data: ReportData): string {
  const counting = REPORT_COUNTING.map((fn) => fn.toString()).join("\n\n");
  // What the page's code shares with zita's: written in from their one owner.
  const constants = Object.entries({ DATA_ID: DATA_BLOCK_ID, VERSION: REPORT_VERSION, NO_CHECK, STAGES: ["edit", ...STAGES] })
    .map(([name, value]) => `var ${name} = ${JSON.stringify(value)};`)
    .join("\n");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>zita report</title>",
    `<style>${STYLE}</style>`,
    "</head>",
    `<body>${BODY}`,
    `<script type="application/json" id="${DATA_BLOCK_ID}">${dataBlock(data)}</script>`,
    `<script>\n"use strict";\n${constants}\n${counting}\n${SCRIPT}\n</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/** The dark theme's tokens: used when the system is dark and the page is not set light, and when the page is set dark. */
const DARK = String.raw`
  --bg: #10141a; --surface: #171c23; --sunken: #1d232c; --ink: #e2e7ed; --muted: #9aa5b3; --faint: #6c7785;
  --line: #2b333e; --accent: #82b2de; --accent-soft: #223447;
  --bad: #ee7b62; --warn: #e0b250; --good: #6cc08d; --old: #8893a1;
  color-scheme: dark;
`;

const STYLE = String.raw`
:root {
  --bg: #f4f6f8; --surface: #ffffff; --sunken: #eef1f4; --ink: #18212b; --muted: #5a6573; --faint: #8a94a1;
  --line: #d8dde3; --accent: #2a5f8f; --accent-soft: #dce8f3;
  --bad: #b23a22; --warn: #9a6400; --good: #2d7a4c; --old: #7d8794;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {${DARK}}
}
:root[data-theme="dark"] {${DARK}}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 13px/1.45 var(--sans); }
h1, h2, h3 { margin: 0; text-wrap: balance; }
h1 { font-size: 17px; font-weight: 650; }
h2 { font-size: 13px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
h3 { font-size: 13px; font-weight: 650; }
.mono, code, pre { font-family: var(--mono); font-size: 12px; }
.top { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 16px; padding: 14px 20px 10px; }
.top .meta { color: var(--muted); }
.filters { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: end; gap: 8px 14px;
  padding: 10px 20px; background: var(--surface); border-block: 1px solid var(--line); }
.filters label { display: grid; gap: 2px; font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
.filters select, .filters input { font: 13px var(--sans); color: var(--ink); background: var(--bg); border: 1px solid var(--line);
  border-radius: 4px; padding: 3px 6px; min-width: 7em; max-width: 16em; }
.filters .note { font-size: 11px; color: var(--faint); max-width: 22em; align-self: center; }
button { font: inherit; color: inherit; }
.filters button { border: 1px solid var(--line); background: var(--bg); border-radius: 4px; padding: 3px 10px; cursor: pointer; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
main { display: grid; gap: 14px; padding: 14px 20px 40px; max-width: 1500px; }
section { display: grid; gap: 8px; align-content: start; min-width: 0; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; padding: 12px 14px; }
.row { display: grid; gap: 14px; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); }
.tiles { display: flex; flex-wrap: wrap; gap: 8px 28px; }
.tile { display: grid; }
.tile b { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.tile span { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { padding: 3px 8px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; white-space: nowrap; }
th { font-size: 11px; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
td.n, th.n { text-align: right; }
td.zero { color: var(--faint); }
td.wrap { white-space: normal; min-width: 14em; }
th button { all: unset; cursor: pointer; }
th button:focus-visible { outline: 2px solid var(--accent); }
th[aria-sort] button::after { content: " ▾"; }
th[aria-sort="ascending"] button::after { content: " ▴"; }
tbody tr.pick { cursor: pointer; }
tbody tr.pick:hover { background: var(--sunken); }
tbody tr.on { background: var(--accent-soft); }
.bar { display: inline-block; width: 46px; height: 6px; border-radius: 3px; background: var(--sunken); vertical-align: middle; margin-right: 6px; overflow: hidden; }
.bar i { display: block; height: 100%; background: var(--warn); }
.muted { color: var(--muted); }
.faint { color: var(--faint); }
.empty { color: var(--muted); font-style: italic; }
.pill { display: inline-block; padding: 0 6px; border-radius: 9px; font-size: 11px; font-weight: 600; border: 1px solid currentColor; }
.pill.accept, .pill.waived { color: var(--good); }
.pill.reject { color: var(--warn); }
.pill.dispute { color: var(--accent); }
.pill.upheld { color: var(--bad); }
.chips { display: flex; flex-wrap: wrap; gap: 4px 6px; }
.chips .zone { width: 100%; font-size: 11px; color: var(--muted); margin-top: 4px; }
.short { max-height: 300px; overflow-y: auto; }
details summary { cursor: pointer; color: var(--muted); }
details[open] { display: grid; gap: 6px; }
.chip { font: 12px var(--mono); padding: 1px 6px; border-radius: 4px; background: var(--sunken); }
.chart svg { width: 100%; height: auto; display: block; color: var(--muted); }
.chart .axis { stroke: var(--line); }
.chart .tick { fill: var(--muted); font: 11px var(--sans); }
.chart .line { fill: none; stroke: var(--accent); stroke-width: 2; }
.chart .dot { fill: var(--surface); stroke: var(--accent); stroke-width: 2; }
.chart .gap { fill: var(--bad); }
.controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.controls select { font: 13px var(--sans); color: var(--ink); background: var(--bg); border: 1px solid var(--line); border-radius: 4px; padding: 2px 6px; }
.legend { display: flex; gap: 14px; font-size: 11px; color: var(--muted); }
.legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 4px; vertical-align: -1px; }
.c-old { color: var(--old); } .c-new { color: var(--bad); } .c-drift { color: var(--warn); }
.k-old { background: var(--old); } .k-new { background: var(--bad); } .k-drift { background: var(--warn); }
.items { display: grid; gap: 8px; align-content: start; }
.item { display: grid; gap: 3px; padding: 6px 0; border-bottom: 1px solid var(--line); }
.item:last-child { border-bottom: 0; }
.item .head { display: flex; flex-wrap: wrap; gap: 4px 10px; color: var(--muted); font-size: 12px; }
.item pre { margin: 0; padding: 4px 8px; background: var(--sunken); border-radius: 4px; white-space: pre-wrap; word-break: break-word; }
.item p { margin: 0; max-width: 90ch; }
.detail-cols { display: grid; gap: 14px; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`;

const BODY = String.raw`
<header class="top"><h1>zita report</h1><span class="meta" id="meta"></span></header>
<nav class="filters" id="filters" aria-label="Filters"></nav>
<main>
  <section id="summary" aria-label="Summary"></section>
  <div class="row">
    <section id="trend"><h2>Baseline trend</h2><div id="trend-body"></div></section>
    <section id="gates"><h2>At the gates: old, new, drift</h2><div id="gates-body"></div></section>
  </div>
  <section id="checks"><h2>Checks</h2><div id="checks-body" class="scroll"></div></section>
  <div class="row">
    <section id="overruled"><h2>Most overruled</h2><div id="overruled-body"></div></section>
    <section id="never"><h2>Ran, never fired</h2><div id="never-body"></div></section>
  </div>
  <section id="detail"><h2>Check detail</h2><div id="detail-body"></div></section>
  <section id="repos"><h2>Repos</h2><div id="repos-body" class="scroll"></div></section>
</main>
`;

/**
 * The page's own code: reads the data block, keeps its filters in the
 * address, and draws each part with the counting functions above it. Text
 * from the data only ever goes in as text (`textContent`, text nodes).
 */
const SCRIPT = String.raw`
var DATA = JSON.parse(document.getElementById(DATA_ID).textContent);

function el(tag, props, children) {
  var node = document.createElement(tag);
  if (props) for (var key in props) {
    if (key === "class") node.className = props[key];
    else if (key === "text") node.textContent = props[key];
    else if (key.indexOf("on") === 0) node.addEventListener(key.slice(2), props[key]);
    else node.setAttribute(key, props[key]);
  }
  (children || []).forEach(function (child) {
    if (child === null || child === undefined) return;
    node.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
  });
  return node;
}
function svg(tag, attrs, text) {
  var node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (var key in attrs) node.setAttribute(key, String(attrs[key]));
  if (text !== undefined) node.textContent = text;
  return node;
}
/* A line of facts: each its own item, so the layout puts space between them. */
function facts(items) {
  return el("div", { class: "head" }, items.filter(function (item) { return item !== null && item !== ""; }).map(function (item) {
    return typeof item === "string" ? el("span", { text: item }) : item;
  }));
}
/* A check's ID and name, as every table shows it. */
function checkCell(check) {
  return el("td", null, [el("span", { class: "mono", text: checkLabel(check) }), " ", el("span", { class: "muted", text: checkName(check) })]);
}
/* A share as a bar and a percent; a dash for none. */
function shareCell(share) {
  return el("td", { class: "n" }, [el("span", { class: "bar" }, [el("i", { style: "width:" + Math.round((share || 0) * 100) + "%" })]), pct(share)]);
}
/* A row that picks something when clicked or on Enter: it writes the patch to the address. */
function pickRow(on, title, patch, cells) {
  var pick = function () { writeState(patch); };
  return el("tr", { class: "pick" + (on ? " on" : ""), tabindex: "0", title: title, onclick: pick,
    onkeydown: function (event) { if (event.key === "Enter") pick(); } }, cells);
}
function fill(id, nodes) {
  var target = document.getElementById(id);
  target.replaceChildren.apply(target, nodes);
}
function day(time) { return time.slice(0, 10); }
function when(time) { return time.slice(0, 16).replace("T", " "); }
function pct(share) { return share === null ? "–" : Math.round(share * 100) + "%"; }
function checkName(id) {
  var found = DATA.checks.find(function (check) { return check.id === id; });
  return found ? found.name : "";
}
function checkLabel(id) { return id === null ? NO_CHECK : id; }
function repoName(key) {
  var found = DATA.repos.find(function (repo) { return repo.key === key; });
  return found ? found.name : key;
}

/* The address holds the filters, the sort, the picked check and the trend's pick. */
var STATE_KEYS = ["repo", "from", "to", "zone", "stage", "branch", "developer", "sort", "dir", "check", "pick", "never"];
function readState() {
  var params = new URLSearchParams(location.hash.slice(1));
  var state = {};
  STATE_KEYS.forEach(function (key) { state[key] = params.has(key) ? params.get(key) : null; });
  return state;
}
function writeState(patch) {
  var state = Object.assign(readState(), patch);
  var params = new URLSearchParams();
  STATE_KEYS.forEach(function (key) { if (state[key] !== null && state[key] !== "") params.set(key, state[key]); });
  location.hash = params.toString();
}
function filterOf(state) {
  var filter = noFilter();
  ["repo", "from", "to", "zone", "stage", "branch", "developer"].forEach(function (key) { filter[key] = state[key]; });
  return filter;
}

function optionsOf(field) {
  var values = new Set();
  DATA.repos.forEach(function (repo) {
    ["runs", "findings", "decisions", "settlements"].forEach(function (kind) {
      repo[kind].forEach(function (line) { if (field in line) values.add(line[field] === null ? notKnown() : line[field]); });
    });
  });
  return Array.from(values).sort();
}

function select(name, label, options, value) {
  var input = el("select", { name: name, onchange: function (event) { var patch = {}; patch[name] = event.target.value || null; writeState(patch); } }, [
    el("option", { value: "", text: "all" }),
  ].concat(options.map(function (option) { return el("option", { value: option[0], text: option[1] }); })));
  input.value = value === null ? "" : value;
  return el("label", null, [label, input]);
}
function dateInput(name, label, value) {
  var input = el("input", { type: "date", name: name, onchange: function (event) { var patch = {}; patch[name] = event.target.value || null; writeState(patch); } });
  input.value = value === null ? "" : value;
  return el("label", null, [label, input]);
}

function drawFilters(state) {
  var pair = function (value) { return [value, value]; };
  fill("filters", [
    select("repo", "Repo", DATA.repos.map(function (repo) { return [repo.key, repo.name]; }), state.repo),
    dateInput("from", "From", state.from),
    dateInput("to", "To", state.to),
    select("zone", "Zone", DATA.zones.map(function (zone) { return [zone.id, zone.id + " " + zone.name]; }), state.zone),
    select("stage", "Stage", STAGES.concat(optionsOf("stage").filter(function (stage) { return STAGES.indexOf(stage) < 0 && stage !== notKnown(); })).map(pair), state.stage),
    el("span", { class: "note", text: "Waived and upheld are counted only with all stages: a settlement has no stage." }),
    select("branch", "Branch", optionsOf("branch").map(pair), state.branch),
    select("developer", "Developer", optionsOf("developer").map(pair), state.developer),
    el("button", { type: "button", text: "Clear", onclick: function () { location.hash = ""; } }),
  ]);
}

function sum(rows, key) { return rows.reduce(function (total, row) { return total + row[key]; }, 0); }
/* The share overruled over several checks' rows. */
function overruledOf(rows) { return overruledShare({ decided: sum(rows, "decided"), rejected: sum(rows, "rejected"), waived: sum(rows, "waived") }); }
function keptRuns(filter) {
  var runs = [];
  DATA.repos.forEach(function (repo) {
    repo.runs.forEach(function (run) {
      if (keeps(Object.assign({}, filter, { zone: null }), repo.key, Object.assign({}, run, { check: null }))) runs.push(run);
    });
  });
  return runs;
}

function drawSummary(filter, rows, silent) {
  var decided = sum(rows, "decided");
  var tile = function (value, label) { return el("div", { class: "tile" }, [el("b", { text: String(value) }), el("span", { text: label })]); };
  fill("summary", [el("div", { class: "tiles" }, [
    tile(keptRuns(filter).length, "runs"),
    tile(sum(rows, "findings"), "findings shown"),
    tile(decided, "decided"),
    tile(pct(overruledOf(rows)), "overruled"),
    tile(rows.filter(function (row) { return row.findings > 0; }).length, "checks fired"),
    tile(silent.ranNeverFired.length, "ran, never fired"),
  ])]);
}

/* The top of the scale: the first round number at or above the value whose half is round too. */
function niceMax(value) {
  if (value <= 4) return 4;
  var power = Math.pow(10, Math.floor(Math.log10(value)));
  var steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  for (var i = 0; i < steps.length; i += 1) if (steps[i] * power >= value) return steps[i] * power;
  return 10 * power;
}

function drawTrend(state, filter) {
  var baseline = DATA.baseline;
  if (baseline.state !== "history") { fill("trend-body", [el("p", { class: "empty", text: "No baseline trend: " + baseline.reason })]); return; }
  var points = trendPoints(DATA, filter, state.pick);
  var inZone = function (check) { return filter.zone === null || zoneOfCheck(check) === filter.zone; };
  var seen = new Set();
  baseline.points.forEach(function (point) { if (point.state === "valid") Object.keys(point.checks).forEach(function (check) { if (inZone(check)) seen.add(check); }); });
  var zones = Array.from(new Set(Array.from(seen).map(zoneOfCheck))).sort();
  var pick = el("select", { "aria-label": "Show", onchange: function (event) { writeState({ pick: event.target.value || null }); } },
    [el("option", { value: "", text: "all checks" })]
      .concat(zones.map(function (zone) { return el("option", { value: zone, text: "zone " + zone }); }))
      .concat(Array.from(seen).sort().map(function (check) { return el("option", { value: check, text: check + " " + checkName(check) }); })));
  pick.value = state.pick === null ? "" : state.pick;
  var head = el("div", { class: "controls" }, [el("span", { class: "muted", text: "Entries in " + baseline.file + " of " + (DATA.here === null ? "this repo" : repoName(DATA.here)) + ", per commit that changed it:" }), pick]);
  if (points.length === 0) { fill("trend-body", [head, el("p", { class: "empty", text: "No commit changed the baseline in this period." })]); return; }

  var W = 640, H = 220, L = 44, R = 16, T = 12, B = 30;
  var times = points.map(function (point) { return Date.parse(point.date); });
  var t0 = Math.min.apply(null, times), t1 = Math.max.apply(null, times);
  var values = points.map(function (point) { return point.entries === null ? 0 : point.entries; });
  var top = niceMax(Math.max.apply(null, values.concat([1])));
  var x = function (time) { return t1 === t0 ? L + (W - L - R) / 2 : L + ((time - t0) / (t1 - t0)) * (W - L - R); };
  var y = function (value) { return T + (1 - value / top) * (H - T - B); };
  var chart = svg("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": "Baseline entries per commit that changed it" });
  [0, top / 2, top].forEach(function (tick) {
    chart.appendChild(svg("line", { class: "axis", x1: L, x2: W - R, y1: y(tick), y2: y(tick) }));
    chart.appendChild(svg("text", { class: "tick", x: L - 6, y: y(tick) + 4, "text-anchor": "end" }, String(Math.round(tick))));
  });
  chart.appendChild(svg("text", { class: "tick", x: L, y: H - 8, "text-anchor": "start" }, day(points[0].date)));
  if (points.length > 1) chart.appendChild(svg("text", { class: "tick", x: W - R, y: H - 8, "text-anchor": "end" }, day(points[points.length - 1].date)));
  var path = "";
  var last = null;
  points.forEach(function (point, index) {
    if (point.entries === null) { last = null; return; }
    var px = x(times[index]), py = y(point.entries);
    path += last === null ? "M" + px + " " + py : " H" + px + " V" + py;
    last = point;
  });
  if (path !== "") chart.appendChild(svg("path", { class: "line", d: path }));
  points.forEach(function (point, index) {
    var invalid = point.entries === null;
    var dot = svg("circle", { class: invalid ? "gap" : "dot", cx: x(times[index]), cy: y(invalid ? 0 : point.entries), r: invalid ? 3 : 3.5 });
    var source = baseline.points.find(function (known) { return known.commit === point.commit; });
    dot.appendChild(svg("title", {}, day(point.date) + " " + point.commit.slice(0, 8) + " " + (source ? source.message : "") + "\n" + (invalid ? "no valid baseline at this commit" : point.entries + " entries")));
    chart.appendChild(dot);
  });

  var valid = baseline.points.filter(function (point) {
    var d = day(point.date);
    return point.state === "valid" && (filter.from === null || d >= filter.from) && (filter.to === null || d <= filter.to);
  });
  var first = valid[0], latest = valid[valid.length - 1];
  var rows = Array.from(seen).filter(function (check) { return state.pick === null || check === state.pick || zoneOfCheck(check) === state.pick; }).map(function (check) {
    var then = first && first.checks[check] ? first.checks[check].entries : 0;
    var now = latest && latest.checks[check] ? latest.checks[check].entries : 0;
    return { check: check, then: then, now: now };
  }).sort(function (a, b) { return b.now - a.now || a.check.localeCompare(b.check); });
  var table = el("table", null, [
    el("thead", null, [el("tr", null, [el("th", { text: "Check" }), el("th", { class: "n", text: first ? day(first.date) : "first" }), el("th", { class: "n", text: latest ? day(latest.date) : "latest" }), el("th", { class: "n", text: "change" })])]),
    el("tbody", null, rows.map(function (row) {
      var change = row.now - row.then;
      return el("tr", null, [
        checkCell(row.check),
        el("td", { class: "n", text: String(row.then) }),
        el("td", { class: "n", text: String(row.now) }),
        el("td", { class: "n" + (change === 0 ? " zero" : ""), text: (change > 0 ? "+" : "") + change }),
      ]);
    })),
  ]);
  fill("trend-body", [head, el("div", { class: "chart" }, [chart]), el("div", { class: "scroll" }, [table])]);
}

function drawGates(filter) {
  var rows = gateRows(DATA, filter);
  if (rows.length === 0) { fill("gates-body", [el("p", { class: "empty", text: "No run sorted findings with a baseline." })]); return; }
  var legend = el("div", { class: "legend" }, [
    el("span", null, [el("i", { class: "k-old" }), "old: held by the baseline, quiet"]),
    el("span", null, [el("i", { class: "k-new" }), "new: the change made it"]),
    el("span", null, [el("i", { class: "k-drift" }), "drift: neither, never blocks"]),
  ]);
  var shown = rows.slice(0, 15);
  var table = el("table", null, [
    el("thead", null, [el("tr", null, ["When", "Repo", "Stage", "Branch"].map(function (h) { return el("th", { text: h }); }).concat(["old", "new", "drift"].map(function (h) { return el("th", { class: "n c-" + h, text: h }); })))]),
    el("tbody", null, shown.map(function (row) {
      return el("tr", null, [
        el("td", { text: when(row.time) }), el("td", { text: repoName(row.repo) }), el("td", { text: row.stage }), el("td", { class: "mono", text: row.branch === null ? notKnown() : row.branch }),
        el("td", { class: "n c-old", text: String(row.old) }), el("td", { class: "n c-new", text: String(row["new"]) }), el("td", { class: "n c-drift", text: String(row.drift) }),
      ]);
    })),
  ]);
  fill("gates-body", [legend, el("div", { class: "scroll" }, [table]), rows.length > shown.length ? el("p", { class: "faint", text: (rows.length - shown.length) + " older runs not shown." }) : null]);
}

var COLUMNS = [
  ["check", "Check"], ["zone", "Zone"], ["skill", "Skill"], ["runs", "Runs"], ["findings", "Shown"], ["distinct", "Distinct"],
  ["accepted", "Accepted"], ["rejected", "Rejected"], ["disputed", "Disputed"], ["waived", "Waived"], ["upheld", "Upheld"], ["overruled", "Overruled"],
];
var TEXT_COLUMNS = ["check", "zone", "skill"];
function cellValue(row, key) {
  var check = DATA.checks.find(function (known) { return known.id === row.check; });
  if (key === "zone") return zoneOfCheck(row.check) || "";
  if (key === "skill") return check ? check.skill : "";
  if (key === "check") return checkLabel(row.check);
  return row[key];
}
function drawChecks(state, rows) {
  var sort = state.sort || "findings";
  var dir = state.dir === "asc" ? 1 : -1;
  var sorted = rows.slice().sort(function (a, b) {
    var x = cellValue(a, sort), y = cellValue(b, sort);
    if (x === null) x = -1; if (y === null) y = -1;
    return (x < y ? -1 : x > y ? 1 : 0) * dir || String(a.check).localeCompare(String(b.check));
  });
  if (sorted.length === 0) { fill("checks-body", [el("p", { class: "empty", text: "No finding, decision or settlement under these filters." })]); return; }
  var head = el("tr", null, COLUMNS.map(function (column) {
    var numeric = TEXT_COLUMNS.indexOf(column[0]) < 0;
    var props = { class: numeric ? "n" : "", scope: "col" };
    if (column[0] === sort) props["aria-sort"] = dir === 1 ? "ascending" : "descending";
    return el("th", props, [el("button", { type: "button", text: column[1], title: "Sort by " + column[1].toLowerCase(), onclick: function () {
      writeState({ sort: column[0], dir: column[0] === sort ? (dir === 1 ? "desc" : "asc") : (numeric ? "desc" : "asc") });
    } })]);
  }));
  var body = sorted.map(function (row) {
    var key = checkLabel(row.check);
    var cells = COLUMNS.map(function (column) {
      var value = cellValue(row, column[0]);
      if (column[0] === "check") return checkCell(row.check);
      if (column[0] === "overruled") return shareCell(value);
      if (TEXT_COLUMNS.indexOf(column[0]) >= 0) return el("td", { class: "muted", text: value });
      return el("td", { class: "n" + (value === 0 ? " zero" : ""), text: value === null ? "–" : String(value) });
    });
    return pickRow(state.check === key, "Show " + key + " below", { check: key }, cells);
  });
  fill("checks-body", [el("table", null, [el("thead", null, [head]), el("tbody", null, body)]),
    el("p", { class: "faint", text: "Shown: findings the runs logged, plus findings decided after an edit; an unfixed finding is shown again by every run. Distinct: different findings by check, file and subject, among logged lines that carry one. Overruled: rejected, or disputed and then waived, of those decided." })]);
}

function drawOverruled(rows) {
  var top = mostOverruled(rows, 6);
  if (top.length === 0) { fill("overruled-body", [el("p", { class: "empty", text: "No decided finding was overruled." })]); return; }
  fill("overruled-body", [el("table", null, [el("tbody", null, top.map(function (row) {
    var key = checkLabel(row.check);
    return pickRow(false, "Show " + key + " below", { check: key }, [
      checkCell(row.check),
      shareCell(row.overruled),
      el("td", { class: "n muted", text: (row.rejected + row.waived) + " of " + row.decided }),
    ]);
  }))])]);
}

/* Check IDs as chips, grouped by zone. */
function zoneChips(ids) {
  var chips = [];
  DATA.zones.forEach(function (zone) {
    var mine = ids.filter(function (id) { return zoneOfCheck(id) === zone.id; });
    if (mine.length === 0) return;
    chips.push(el("span", { class: "zone", text: zone.id + " " + zone.name + " (" + mine.length + ")" }));
    mine.forEach(function (id) { chips.push(el("span", { class: "chip", title: checkName(id), text: id })); });
  });
  return el("div", { class: "chips" }, chips);
}

function drawNever(state, silent) {
  var ran = silent.ranNeverFired.slice().sort(function (a, b) { return b.runs - a.runs || a.check.localeCompare(b.check); });
  var parts = [];
  if (ran.length === 0) parts.push(el("p", { class: "empty", text: "No check ran without firing under these filters." }));
  else {
    parts.push(el("p", { class: "muted", text: ran.length + (ran.length === 1 ? " check" : " checks") + " ran and found nothing: the skill works, or the check is broken." }));
    parts.push(el("div", { class: "scroll short" }, [el("table", null, [
      el("thead", null, [el("tr", null, [el("th", { text: "Check" }), el("th", { class: "n", text: "Runs it ran in" })])]),
      el("tbody", null, ran.map(function (row) { return el("tr", null, [checkCell(row.check), el("td", { class: "n", text: String(row.runs) })]); })),
    ])]));
  }
  if (silent.neverRan.length > 0) {
    var details = el("details", { ontoggle: function (event) { if (event.target.open !== (state.never === "open")) writeState({ never: event.target.open ? "open" : null }); } }, [
      el("summary", { text: "Never ran in these runs: " + silent.neverRan.length + (silent.neverRan.length === 1 ? " check" : " checks") }),
      el("p", { class: "muted", text: "No run under these filters ran them: not applied here (pending or not applicable), their zone off, or a setting or a tool missing. /zita status says which, in that repo." }),
      zoneChips(silent.neverRan),
    ]);
    details.open = state.never === "open";
    parts.push(details);
  }
  if (silent.reviewedOnly.length > 0)
    parts.push(el("p", { class: "faint", text: "Left out of both: " + silent.reviewedOnly.join(", ") + ". Only zita's reviewers judge them here, after each edit, and a review that finds nothing logs nothing, so the log cannot say whether they ran." }));
  fill("never-body", parts);
}

function latest(list, limit) { return list.slice().sort(function (a, b) { return b.time.localeCompare(a.time); }).slice(0, limit); }
function drawDetail(state, filter) {
  if (state.check === null) { fill("detail-body", [el("p", { class: "empty", text: "Pick a check in the table to read its latest findings and the decisions on them." })]); return; }
  var check = state.check === NO_CHECK ? null : state.check;
  var findings = [], decisions = [], settlements = [];
  DATA.repos.forEach(function (repo) {
    repo.findings.forEach(function (line) { if (line.check === check && keeps(filter, repo.key, line)) findings.push(Object.assign({ repo: repo.key }, line)); });
    repo.decisions.forEach(function (line) { if (line.check === check && keeps(filter, repo.key, line)) decisions.push(Object.assign({ repo: repo.key }, line)); });
    repo.settlements.forEach(function (line) { if (line.check === check && keeps(filter, repo.key, Object.assign({}, line, { stage: null }))) settlements.push(Object.assign({ repo: repo.key }, line)); });
  });
  var known = DATA.checks.find(function (item) { return item.id === check; });
  var title = el("div", { class: "controls" }, [
    el("h3", null, [el("span", { class: "mono", text: state.check }), " ", known ? known.name : ""]),
    known ? el("span", { class: "muted", text: "zone " + known.zone + " · skill " + known.skill }) : null,
  ]);
  var where = function (line) { return line.file === null ? "" : line.file + (line.line === null ? "" : ":" + line.line); };
  var findingItems = latest(findings, 20).map(function (line) {
    return el("div", { class: "item" }, [
      facts([when(line.time), repoName(line.repo), line.stage, line.branch === null ? null : el("span", { class: "mono", text: line.branch }), el("span", { class: "mono", text: where(line) }), line.id === null ? null : el("span", { class: "mono faint", text: "[" + line.id + "]" })]),
      line.message === null ? null : el("p", { text: line.message }),
      line.code === null ? null : el("pre", { text: line.code }),
    ]);
  });
  var decisionItems = latest(decisions, 20).map(function (line) {
    return el("div", { class: "item" }, [
      facts([el("span", { class: "pill " + line.decision, text: line.decision }), when(line.time), repoName(line.repo), line.stage, el("span", { class: "mono", text: where(line) }), line.by === null ? null : "by " + line.by]),
      line.title === null ? null : el("p", { class: "muted", text: line.title }),
      el("p", { text: "“" + line.reason + "”" }),
    ]);
  });
  var settlementItems = latest(settlements, 20).map(function (line) {
    return el("div", { class: "item" }, [
      facts([el("span", { class: "pill " + line.state, text: line.state }), when(line.time), repoName(line.repo), line.settledBy === null ? null : "by " + line.settledBy, line.file === null ? null : el("span", { class: "mono", text: line.file })]),
      line.title === null ? null : el("p", { class: "muted", text: line.title }),
      line.reason === null ? null : el("p", { text: "“" + line.reason + "”" }),
    ]);
  });
  var column = function (heading, total, items, none) {
    return el("div", { class: "items" }, [el("h3", { text: heading + " (" + total + (total > items.length ? ", latest " + items.length : "") + ")" })].concat(items.length === 0 ? [el("p", { class: "empty", text: none })] : items));
  };
  fill("detail-body", [title, el("div", { class: "detail-cols" }, [
    column("Latest findings", findings.length, findingItems, "No finding logged under these filters."),
    el("div", { class: "items" }, [
      column("Decisions", decisions.length, decisionItems, "No decision under these filters."),
      column("Settled disputes", settlements.length, settlementItems, filter.stage === null ? "No dispute settled under these filters." : "Settlements have no stage: pick all stages to see them."),
    ]),
  ])]);
}

function drawRepos(filter) {
  if (DATA.repos.length === 0) { fill("repos-body", [el("p", { class: "empty", text: "zita has no findings log on this machine yet." })]); return; }
  var head = el("tr", null, ["Repo", "Remote", "Checkouts", "Runs", "Shown", "Decided", "Overruled", "First", "Last", "Unread lines"].map(function (h, i) { return el("th", { class: i >= 2 && i <= 6 || i === 9 ? "n" : "", text: h }); }));
  var body = DATA.repos.map(function (repo) {
    var mine = Object.assign({}, filter, { repo: repo.key });
    var rows = checkRows({ repos: [repo] }, mine);
    var decided = sum(rows, "decided");
    var runs = keptRuns(mine);
    var days = [];
    ["runs", "findings", "decisions", "settlements"].forEach(function (kind) {
      repo[kind].forEach(function (line) { if (keeps(Object.assign({}, mine, { zone: null }), repo.key, Object.assign({ stage: null, check: null }, line))) days.push(day(line.time)); });
    });
    days.sort();
    return pickRow(filter.repo === repo.key, "Show only " + repo.name, { repo: filter.repo === repo.key ? null : repo.key }, [
      el("td", null, [repo.name, repo.key === DATA.here ? el("span", { class: "faint", text: " (here)" }) : null]),
      el("td", { class: "muted mono", text: repo.url === null ? "" : repo.url }),
      el("td", { class: "n", title: repo.folders.join("\n"), text: String(repo.folders.length) }),
      el("td", { class: "n", text: String(runs.length) }),
      el("td", { class: "n", text: String(sum(rows, "findings")) }),
      el("td", { class: "n", text: String(decided) }),
      el("td", { class: "n", text: pct(overruledOf(rows)) }),
      el("td", { text: days[0] || "" }), el("td", { text: days[days.length - 1] || "" }),
      el("td", { class: "n" + (repo.unreadable === 0 ? " zero" : ""), text: String(repo.unreadable) }),
    ]);
  });
  fill("repos-body", [el("table", null, [el("thead", null, [head]), el("tbody", null, body)])]);
}

function drawMeta() {
  var parts = ["made " + when(DATA.generatedAt) + " UTC", DATA.repos.length + (DATA.repos.length === 1 ? " repo" : " repos")];
  if (DATA.since !== null) parts.push("since " + DATA.since);
  if (DATA.here !== null) parts.push("in " + repoName(DATA.here));
  document.getElementById("meta").textContent = parts.join(" · ");
}

function render() {
  var state = readState();
  var filter = filterOf(state);
  var rows = checkRows(DATA, filter);
  drawFilters(state);
  var silent = silentChecks(DATA, rows, filter);
  drawSummary(filter, rows, silent);
  drawTrend(state, filter);
  drawGates(filter);
  drawChecks(state, rows);
  drawOverruled(rows);
  drawNever(state, silent);
  drawDetail(state, filter);
  drawRepos(filter);
}

if (DATA.version !== VERSION) {
  document.querySelector("main").replaceChildren(el("p", { class: "empty", text: "This page reads version " + VERSION + " of the report's data; the data is version " + DATA.version + "." }));
} else {
  drawMeta();
  render();
  window.addEventListener("hashchange", render);
}
`;
