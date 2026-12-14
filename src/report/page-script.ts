/**
 * The report page's own code: it reads the data block, keeps the view, the
 * filters and the picks in the page's address, and draws each view from the
 * shapes the shared functions return (`findings-counts.ts`, carried above
 * it). Text from the data only ever goes in as text (`textContent`, text
 * nodes, `setAttribute`).
 *
 * It needs, written in above it: DATA_ID, VERSION, NO_CHECK, STAGES, ENOUGH,
 * OFTEN, LARGE_BYTES, ROOM_MIN; the counting and chart functions; and `frame`
 * (`design.ts`).
 */
export const PAGE_SCRIPT = String.raw`
var TEXT = document.getElementById(DATA_ID).textContent;
var DATA = JSON.parse(TEXT);

/* ---------- making nodes: text only goes in as text ---------- */
var SVGNS = "http://www.w3.org/2000/svg";
function put(node, props, kids) {
  if (props) for (var key in props) {
    var value = props[key];
    if (value === null || value === undefined || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key.indexOf("on") === 0) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  (kids || []).flat(Infinity).forEach(function (kid) {
    if (kid === null || kid === undefined || kid === false || kid === "") return;
    node.appendChild(typeof kid === "string" || typeof kid === "number" ? document.createTextNode(String(kid)) : kid);
  });
  return node;
}
function h(tag, props) { return put(document.createElement(tag), props, Array.prototype.slice.call(arguments, 2)); }
function s(tag, props) { return put(document.createElementNS(SVGNS, tag), props, Array.prototype.slice.call(arguments, 2)); }

var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmt(n) { return Math.round(n).toLocaleString("en-US"); }
function pct(share) { return share === null || share === undefined ? "–" : Math.round(share * 100) + "%"; }
function plural(n, one, many) { return fmt(n) + " " + (n === 1 ? one : many || one + "s"); }
function dayLabel(time) { var d = new Date(time); return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()]; }
function timeLabel(time) { return dayLabel(time) + " " + time.slice(11, 16); }
function pad(text, width) { return text.length >= width ? text : text + " ".repeat(width - text.length); }
function clip(text, n) { return text.length > n ? text.slice(0, n - 1) + "…" : text; }
function short(v) { return v >= 1000 ? (v / 1000).toFixed(1).replace(/\.0$/, "") + "k" : String(Math.round(v)); }
function checkOf(id) { return DATA.checks.find(function (c) { return c.id === id; }) || null; }
function checkName(id) { var c = checkOf(id); return c ? c.name : ""; }
function repoName(key) { var r = DATA.repos.find(function (x) { return x.key === key; }); return r ? r.name : key; }
/* The repo the report was made in, by name; one wording when there is none. */
var HERE_NAME = DATA.here === null ? "no repo here" : repoName(DATA.here);
function who(developer) { return developer === notKnown() ? "(unknown developer)" : developer.replace(/ <.*>$/, ""); }
function branchLabel(branch) { return branch === null || branch === notKnown() ? "(no branch)" : branch; }
function where(line) { return line.file ? line.file + (line.line ? ":" + line.line : "") : ""; }

/* ---------- the address: the view, the filters and the picks ---------- */
var KEYS = ["view", "repo", "from", "to", "zone", "stage", "branch", "developer", "check", "sort", "dir", "all", "measure", "path", "branchpick", "full"];
var FILTER_KEYS = ["repo", "from", "to", "zone", "stage", "branch", "developer"];
function readState() {
  var params = new URLSearchParams(location.hash.slice(1));
  var state = {};
  KEYS.forEach(function (key) { state[key] = params.has(key) ? params.get(key) : null; });
  return state;
}
function addressOf(state) {
  var params = new URLSearchParams();
  KEYS.forEach(function (key) { if (state[key] !== null && state[key] !== undefined && state[key] !== "") params.set(key, state[key]); });
  return params.toString();
}
/* Changes the address. Moving to another view, or picking what opens a detail beside its list, leaves full screen. */
function go(patch) {
  var now = readState();
  var state = Object.assign({}, now, patch);
  if ((state.view || null) !== (now.view || null) || patch.check || patch.branchpick) state.full = null;
  location.hash = addressOf(state);
}
/* The repo filter starts on the repo the report was made in; "*" is every repo. */
function filterOf(state) {
  var filter = noFilter();
  FILTER_KEYS.forEach(function (key) { filter[key] = state[key]; });
  filter.repo = state.repo === "*" ? null : state.repo === null ? DATA.here : state.repo;
  return filter;
}
function narrowed(state, keys) { return keys.some(function (key) { return state[key] !== null; }); }
/* How a filter's value is named on the page. */
function filterLabel(state, key) {
  var value = state[key];
  return key === "developer" ? who(value) : key === "branch" ? branchLabel(value) : key === "repo" ? (value === "*" ? "all" : repoName(value)) : value;
}
function filtersSet(state) { return FILTER_KEYS.filter(function (k) { return state[k] !== null; }).map(function (k) { return k + " " + filterLabel(state, k); }); }

/* ---------- panels, items and small marks ---------- */
/* A panel: framed by its job (kind, level), its title set into the top edge, reachable by tab. Beside its title, the control that shows it full screen and puts it back; a panel alone on its page (opts.alone) has none. */
function panel(opts) {
  var kids = Array.prototype.slice.call(arguments, 1);
  var two = opts.kind.indexOf("double") === 0;
  var full = readState().full === opts.key;
  var control = opts.alone ? null : h("button", { type: "button", class: "full-toggle", "data-key": "full:" + opts.key, "aria-pressed": String(full), "aria-label": full ? "put " + opts.title + " back" : "show " + opts.title + " full screen", onclick: function () { go({ full: full ? null : opts.key }); } },
    " ", h("span", { class: "ac", text: "f" }), full ? " grid " : " full ");
  return h("section", { class: "p" + (two ? " two" : "") + (opts.kind === "single solid" ? " s" : ""), tabindex: "0", role: "region", "aria-label": opts.title, "data-key": "panel:" + opts.key, "data-frame": opts.kind + " " + opts.level },
    frame(opts.kind, opts.level),
    h("span", { class: "t" }, h("b", { text: opts.title }), control, opts.question ? h("span", { class: "q", text: (control ? " " : "  ") + opts.question }) : null, opts.note ? h("span", { class: "q ac", text: "  " + opts.note }) : null),
    kids);
}
/* A panel's frame by its job: narrowed by a filter (double dotted, full), at rest (single solid, low), or empty (double dotted, low). */
function frameFor(isNarrowed) { return isNarrowed ? { kind: "double dotted", level: "full" } : { kind: "single solid", level: "low" }; }
function emptyFrame(isNarrowed) { return { kind: "double dotted", level: isNarrowed ? "full" : "low" }; }
/* A word of zita's, explained where it appears: its definition on hover and on focus. */
function term(word, shown) { var found = TERMS.find(function (t) { return t[0] === word || t[0].split(" · ").indexOf(word) >= 0; }); return h("span", { class: "term", "data-tip": word + "\n" + (found ? found[1] : ""), tabindex: "0", text: shown || word }); }
/* An item a panel's keys move between: a row, a mark, a box. act: the address patch Enter or a click applies. */
function item(node, key, act, tip) {
  node.setAttribute("tabindex", "-1");
  node.setAttribute("data-key", key);
  node.classList.add("it");
  if (act) node.addEventListener("click", function (event) { event.stopPropagation(); go(act); });
  if (tip) node.setAttribute("data-tip", tip);
  return node;
}
/* A bar on the character grid: its filled part is drawn as one solid block, in eighths of a cell, so no seam shows between characters; the rest of the track is dots. */
function bar(value, max, cells, warm) {
  var b = barCells(value, max, cells);
  return h("span", { class: "blk" + (warm ? " warm" : ""), "aria-hidden": "true" }, b.eighths > 0 ? h("span", { class: "fill", style: "width:" + b.eighths / 8 + "ch" }) : null, h("span", { class: "rest", text: "·".repeat(Math.max(0, b.rest)) }));
}
/* A small trend: block characters for the eye, and the same in words for a screen reader. */
function spark(values, cells, unit) {
  var words = values.length === 0 ? "" : values.length === 1 ? fmt(values[0].value) + " " + unit : "from " + fmt(values[0].value) + " to " + fmt(values[values.length - 1].value) + " " + unit + (values.some(function (v) { return v.neutral; }) ? ", with checks measured for the first time or again" : "");
  return h("span", null, h("span", { class: "blk", "aria-hidden": "true" }, sparkCells(values, cells).map(function (c) { return c.neutral ? h("span", { class: "nj", text: c.char }) : c.char; })), words ? h("span", { class: "sr", text: words }) : null);
}
/* Decisions as one split bar: accepted, upheld | rejected, waived | disputed and still open. */
function decisionBar(row, cells) {
  var total = row.accepted + row.rejected + row.disputed;
  if (total === 0) return h("span", { class: "fa", "aria-hidden": "true", text: "·".repeat(cells) });
  var parts = [["a", row.accepted, "█"], ["u", row.upheld, "▆"], ["r", row.rejected, "▓"], ["w", row.waived, "▒"], ["o", Math.max(0, row.disputed - row.upheld - row.waived), "░"]];
  var left = cells;
  return h("span", { class: "dec", "aria-hidden": "true" }, parts.map(function (p) {
    var c = Math.round((p[1] / total) * cells);
    if (p[1] > 0 && c === 0) c = 1;
    c = Math.min(c, left);
    left -= c;
    return c > 0 ? h("span", { class: p[0], text: p[2].repeat(c) }) : null;
  }), left > 0 ? h("span", { class: "fa", text: "·".repeat(left) }) : null);
}
function decisionWords(row) { return "accepted " + row.accepted + "  rejected " + row.rejected + "  disputed " + row.disputed + "  waived " + row.waived + "  upheld " + row.upheld; }
function emptyState(title) {
  var lines = Array.prototype.slice.call(arguments, 1);
  return h("div", { class: "empty" }, h("b", { text: title }), lines.map(function (l) { return h("span", { class: "mu", text: l }); }));
}
/* A chart's text alternative: a table a screen reader reads, with the chart's numbers. */
function altTable(caption, heads, rows) {
  return h("table", { class: "sr", "data-alt": caption }, h("caption", { text: caption }), h("thead", null, h("tr", null, heads.map(function (x) { return h("th", { text: x }); }))),
    h("tbody", null, rows.map(function (r) { return h("tr", null, r.map(function (x) { return h("td", { text: String(x) }); })); })));
}
/* A chart drawn at its box's size once the box is on the page, so its text stays at the page's size: more room gives more plot area, not bigger letters. height: what it is drawn at with no room to spare; min: what it may shrink to when it grows with its panel (none: it keeps its height). */
var PENDING = [];
function sized(draw, height, min) {
  var box = h("div", { class: "sized" + (min === undefined ? "" : " grow"), style: min === undefined ? "height:" + height + "px" : "flex-basis:" + height + "px;min-height:" + min + "px" });
  PENDING.push([box, draw, height]);
  return box;
}
/* Draws the charts waiting for their box, at its height, or at the height they need (natural: for print, which sets the grid aside); one whose box left the page (a panel not shown in full screen) is not drawn. */
function drawSized(natural) {
  while (PENDING.length) {
    var next = PENDING.shift();
    if (next[0].isConnected) next[0].replaceChildren(next[1](Math.max(240, Math.floor(next[0].clientWidth)), natural ? next[2] : Math.floor(next[0].clientHeight)));
  }
}
function tick(time, t0, t1) { return t1 - t0 < 2 * 86400000 ? timeLabel(time) : dayLabel(time); }

/* ---------- the header ---------- */
function header(state) {
  var view = state.view || "overview";
  var tabs = [["overview", "1 overview"], ["checks", "2 checks"], ["branches", "3 branches"], ["repos", "4 repos"]];
  function lineValues(key) {
    var v = new Set();
    DATA.repos.forEach(function (r) { ["runs", "findings", "decisions", "settlements"].forEach(function (k) { r[k].forEach(function (l) { if (key in l) v.add(l[key] === null ? notKnown() : l[key]); }); }); });
    return Array.from(v).sort(function (a, b) { return (a === notKnown()) - (b === notKnown()) || (a < b ? -1 : a > b ? 1 : 0); });
  }
  function field(name, label, options, value, otherwise, onchange) {
    var current = value === null ? otherwise : value;
    var shown = options.find(function (o) { return o[0] === current; });
    var select = h("select", { name: name, "aria-label": label, "data-key": "field:" + name, onchange: onchange || function (e) { var p = {}; p[name] = e.target.value === otherwise ? null : e.target.value; go(p); } },
      options.map(function (o) { return h("option", { value: o[0], text: o[1] }); }));
    select.value = current;
    return h("label", { class: "field" }, frame(value !== null ? "single dotted" : "single solid", value !== null ? "full" : "low"), label + " ", h("span", { class: "v", text: shown ? shown[1] : String(current) }), " ▾", select);
  }
  var period = periodName(state);
  var periodOptions = [["all", "all time"], ["7", "last 7 days"], ["30", "last 30 days"], ["90", "last 90 days"], ["custom", "from … to …"]];
  /* A day field of the period: shown once the period is a custom one. */
  function day(name) {
    var input = h("input", { type: "date", name: name, "aria-label": name, "data-key": "field:" + name, value: state[name] || "", onchange: function (e) { var p = {}; p[name] = e.target.value || null; go(p); } });
    return h("label", { class: "field" }, frame(state[name] !== null ? "single dotted" : "single solid", state[name] !== null ? "full" : "low"), name + " ", input);
  }
  var stages = STAGES.concat(lineValues("stage").filter(function (v) { return v !== notKnown() && STAGES.indexOf(v) < 0; }));
  return h("header", { class: "top" },
    h("div", { class: "row" }, h("b", { text: "zita report" }), h("span", { class: "mu", text: HERE_NAME }),
      h("span", { class: "fa", text: "· " + plural(DATA.repos.length, "repo") + " on this machine" + (DATA.since ? " · since " + DATA.since : "") }),
      h("span", { class: "right fa", text: "made " + timeLabel(DATA.generatedAt) + " UTC · data v" + DATA.version })),
    TEXT.length > LARGE_BYTES ? h("p", { class: "worse", text: "This report holds " + Math.round(TEXT.length / 1e6) + " MB of data, more than it is tested at: zita report --since=YYYY-MM-DD keeps it fast." }) : null,
    h("div", { class: "row wrap" },
      h("span", { role: "tablist", "aria-label": "Views", class: "row tabs" }, tabs.map(function (t) {
        return h("button", { type: "button", class: "tab", role: "tab", "aria-selected": String(view === t[0]), "data-key": "tab:" + t[0], onclick: function () { go({ view: t[0] === "overview" ? null : t[0] }); }, text: t[1] });
      })),
      h("span", { class: "right fields", role: "group", "aria-label": "Filters" },
        field("repo", "repo", [["*", "all repos"]].concat(DATA.repos.map(function (r) { return [r.key, r.name + (r.key === DATA.here ? " (here)" : "")]; })), state.repo, DATA.here === null ? "*" : DATA.here),
        field("period", "period", periodOptions, period === "all" ? null : period, "all", function (e) { var r = e.target.value === "custom" ? [state.from || DATA.generatedAt.slice(0, 10), state.to] : periodRange(e.target.value); go({ from: r[0], to: r[1] }); }),
        period === "custom" ? [day("from"), day("to")] : null,
        field("zone", "zone", [["", "all"]].concat(DATA.zones.map(function (z) { return [z.id, z.id + " " + z.name]; })), state.zone, ""),
        field("stage", "stage", [["", "all"]].concat(stages.map(function (v) { return [v, v === "edit" ? "after an edit" : v.replace("-", " ")]; })), state.stage, ""),
        field("branch", "branch", [["", "all"]].concat(lineValues("branch").map(function (v) { return [v, branchLabel(v)]; })), state.branch, ""),
        field("developer", "developer", [["", "all"]].concat(lineValues("developer").map(function (v) { return [v, who(v)]; })), state.developer, ""))));
}
function periodRange(value) {
  if (value === "all") return [null, null];
  var end = Date.parse(DATA.generatedAt.slice(0, 10) + "T00:00:00.000Z");
  return [new Date(end - (Number(value) - 1) * 86400000).toISOString().slice(0, 10), null];
}
function periodName(state) {
  if (state.from === null && state.to === null) return "all";
  var names = ["7", "30", "90"];
  for (var i = 0; i < names.length; i += 1) { var r = periodRange(names[i]); if (r[0] === state.from && state.to === null) return names[i]; }
  return "custom";
}

/* ---------- Overview: distance to the target ---------- */
function distancePanel(state, filter) {
  var hereName = HERE_NAME;
  var base = { key: "distance", title: "distance to the target", question: "is " + hereName + " getting closer?", note: filter.zone ? "zone " + filter.zone : null };
  if (DATA.baseline.state !== "history")
    return panel(Object.assign(base, { kind: "double dotted", level: "low", question: "how far from the target?" }),
      emptyState("No baseline to measure the distance from.", "The report reads .zita/baseline.json from the repo it is made in: " + DATA.baseline.reason, "In a repo with zita set up, zita baseline records what is already wrong; commit the file and make the report there."));
  if (filter.repo !== null && filter.repo !== DATA.here)
    return panel(Object.assign(base, { kind: "double dotted", level: "full", question: "how far from the target?" }),
      emptyState("The distance is read from " + hereName + "'s baseline, the repo the report was made in.", repoName(filter.repo) + " has its own: make the report inside it, or pick " + hereName + " in the repo filter."));
  var d = distanceOf(DATA.baseline, filter, null);
  var m = measuredOf(DATA.checks, filter, d.latestChecks);
  if (filter.zone !== null && m.measurable === 0)
    return panel(Object.assign(base, emptyFrame(true)), emptyState("No check of zone " + filter.zone + " can be measured by a baseline here.", plural(m.judgedOnly, "check") + " judged on each change only, " + m.pending + " pending. Esc clears the filters."));
  var valid = d.points.filter(function (p) { return p.state === "valid"; });
  var since = d.since ? dayLabel(d.since) : "the start";
  var measuredText = DATA.setup.state === "read" ? m.measured + " of " + m.measurable + " measurable checks measured" : plural(m.measured, "check") + " measured";
  var headline = h("div", { class: "headline" },
    h("span", null, h("span", { class: "num", text: d.left === null ? "–" : fmt(d.left) }), " ", term("entry", "entries"), " left"),
    d.fixed === 0 && d.added === 0 ? h("span", { class: "mu", text: "nothing fixed yet since " + since })
      : h("span", null, d.fixed > 0 ? h("span", { class: "better" }, "▼ " + fmt(d.fixed) + " ", term("fixed")) : h("span", { class: "mu", text: "nothing fixed" }), h("span", { class: "mu", text: " since " + since }), d.added > 0 ? h("span", { class: "worse" }, "  ▲ " + fmt(d.added) + " ", term("added by hand")) : null),
    h("span", { class: "mu" }, measuredText.replace(/measured$/, ""), term("measured")));
  var rows = distanceRows(DATA, filter);
  var max = Math.max.apply(null, [1].concat(rows.map(function (r) { return r.left; })));
  var table = h("table", { "aria-label": filter.zone === null ? "Entries left per zone" : "Entries left per check of " + filter.zone },
    h("thead", null, h("tr", null, [filter.zone === null ? "  zone" : "  check of " + filter.zone, "entries left", "", "since " + since, "trend", "measured"].map(function (x, i) { return h("th", { class: i === 2 || i === 3 || i === 5 ? "n" : "", text: x }); }))),
    h("tbody", null, rows.map(function (r) {
      var change = r.measured === 0 ? h("span", { class: "fa", text: "not measured" }) : r.fixed === 0 && r.added === 0 ? h("span", { class: "fa", text: "nothing fixed" })
        : h("span", null, r.fixed > 0 ? h("span", { class: "better", text: "▼ " + fmt(r.fixed) }) : null, r.added > 0 ? h("span", { class: "worse", text: " ▲ " + fmt(r.added) }) : null);
      var on = r.check === null && filter.zone === r.key;
      var tr = h("tr", { class: "pick" + (on ? " on" : "") },
        h("td", null, on ? h("span", { class: "ac", text: "▸ " }) : "  ", h("span", { class: "mu", text: r.check ? pad(r.key, 7) : r.key + " " }), clip(r.name, 26)),
        h("td", null, bar(r.left, max, 24)), h("td", { class: "n", text: fmt(r.left) }), h("td", { class: "n" }, change), h("td", null, spark(r.trend, 10, "entries")),
        h("td", { class: "n mu", text: r.check ? (r.measured ? "measured" : "not yet") : r.measurable === 0 ? "–" : r.measured + " of " + r.measurable }));
      var tip = r.key + " " + r.name + "\n" + fmt(r.left) + " entries left\n" + (r.fixed ? fmt(r.fixed) + " fixed" : "nothing fixed") + (r.added ? ", " + fmt(r.added) + " added by hand" : "") + " since " + since + (r.check ? "" : "\n" + r.measured + " of " + r.measurable + " measurable checks measured") + (r.trend.some(function (t) { return t.neutral; }) ? "\nblue: measured for the first time or again" : "");
      return item(tr, "zone:" + r.key, r.check ? { view: "checks", check: r.check } : { zone: on ? null : r.key }, tip);
    })));
  var leftOut = DATA.setup.state === "read"
    ? h("p", { class: "cap" }, "Not counted: ",
        item(h("span", { class: "ac", text: plural(m.judgedOnly, "check") + " judged on each change only" }), "left:judged", { view: "checks", measure: "judged-only", check: null }, "Reviewers, judged checks, gates and change-only checks judge what a change touched: a baseline never holds them."), " · ",
        item(h("span", { class: "ac", text: m.needsRule + " measurable once a rule is written" }), "left:rule", { view: "checks", measure: "needs-rule", check: null }, "None of zita's scans records them; a rule or lint rule in .zita/ would."), " · ",
        item(h("span", { class: "ac", text: m.pending + " pending" }), "left:pending", { view: "checks", measure: "pending", check: null }, "Checks this repo cannot check yet."))
    : h("p", { class: "cap fa", text: "What a baseline can measure here was not read: " + DATA.setup.reason });
  var isNarrowed = narrowed(state, ["zone", "from", "to"]);
  return panel(Object.assign(base, frameFor(isNarrowed)), headline,
    h("p", { class: "cap", text: "Each entry is something already wrong that the baseline holds. A check measured for the first time raises the line; that is not a regression." + (DATA.repos.length > 1 && filter.repo === null ? " " + hereName + " only: the baseline is read from the repo the report was made in." : "") }),
    valid.length <= 1 ? onePoint(valid[0]) : sized(function (W, H) { return distanceChart(d, W, H); }, 200, 140),
    altTable("Baseline entries per commit", ["commit", "date", "entries", "measured for the first time", "recorded again", "fixed", "added by hand"], valid.map(function (p) { return [p.commit.slice(0, 8), p.date, p.entries, p.first.entries, p.again.delta, p.removed, p.added]; })),
    table, leftOut);
}
function onePoint(point) {
  return h("div", { class: "empty short" }, h("b", { text: "One point so far: " + (point ? fmt(point.entries) + " entries on " + timeLabel(point.date) : "none in this period") + "." }), h("span", { class: "mu", text: "The line starts with the next commit that changes .zita/baseline.json." }));
}
/* The stepped line of entries left, with a mark for each commit and labels on the biggest neutral jumps. */
function distanceChart(d, W, H) {
  var L = 52, R = 74, T = 26, B = 24;
  var pts = d.points;
  var valid = pts.filter(function (p) { return p.state === "valid"; });
  var t0 = Date.parse(pts[0].date), t1 = Math.max(Date.parse(pts[pts.length - 1].date), t0 + 3600000);
  function x(time) { return L + ((Date.parse(time) - t0) / (t1 - t0)) * (W - L - R); }
  var values = valid.map(function (p) { return p.entries; }).concat(valid.map(function (p) { return Math.max(0, p.entries - neutralSize(p)); }));
  var hi = niceTop(Math.max.apply(null, values)), lo = niceBottom(Math.min.apply(null, values), hi);
  function y(v) { return T + (1 - (v - lo) / (hi - lo)) * (H - T - B); }
  var svg = s("svg", { class: "chart", viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": "Entries left per commit that changed the baseline: " + fmt(valid[0].entries) + " on " + dayLabel(valid[0].date) + ", " + fmt(valid[valid.length - 1].entries) + " now; " + fmt(d.fixed) + " fixed and " + fmt(d.added) + " added by hand in the period." });
  [lo, (lo + hi) / 2, hi].forEach(function (v) { svg.appendChild(s("line", { class: "grid", x1: L, x2: W - R, y1: y(v), y2: y(v) })); svg.appendChild(s("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, short(v))); });
  svg.appendChild(s("line", { class: "axis", x1: L, x2: W - R, y1: H - B + 0.5, y2: H - B + 0.5 }));
  [t0, (t0 + t1) / 2, t1].forEach(function (t, i) { svg.appendChild(s("text", { x: L + ((t - t0) / (t1 - t0)) * (W - L - R), y: H - 5, "text-anchor": i === 0 ? "start" : i === 2 ? "end" : "middle" }, tick(new Date(t).toISOString(), t0, t1))); });
  var labels = [];
  var started = false;
  pts.forEach(function (p) {
    if (p.state !== "valid") {
      var gx = x(p.date);
      var g = item(s("g", { class: "mark" }), "dist:" + p.commit, null, timeLabel(p.date) + "  " + p.commit.slice(0, 8) + "\n" + p.message + "\nno valid baseline at this commit: " + (p.problem || "the file was removed"));
      g.appendChild(s("line", { class: "gap", x1: gx, x2: gx, y1: T, y2: H - B }));
      g.appendChild(s("text", { class: "t-worse", x: gx, y: T - 8, "text-anchor": "middle" }, "?"));
      g.appendChild(s("rect", { class: "hit", x: gx - 6, y: T, width: 12, height: H - T - B }));
      svg.appendChild(g);
      return;
    }
    var neutral = neutralSize(p);
    if (started && neutral > 0) {
      var top = y(p.entries), bottom = y(Math.max(lo, p.entries - neutral));
      svg.appendChild(s("rect", { class: p.first.entries >= Math.max(0, p.again.delta) ? "jump" : "jump-re", x: x(p.date) - 3, y: top, width: 6, height: Math.max(1, bottom - top), rx: 1.5 }));
      labels.push({ p: p, px: x(p.date), size: neutral });
    }
    started = true;
  });
  var path = "", last = null;
  pts.forEach(function (p) {
    if (p.state !== "valid") { last = null; return; }
    path += last === null ? "M" + x(p.date) + " " + y(p.entries) : " H" + x(p.date) + " V" + y(p.entries);
    last = p;
  });
  if (last !== null) path += " H" + (W - R);
  svg.appendChild(s("path", { class: "line", d: path }));
  /* Labels on the two biggest neutral jumps, set in the emptier corner, with a dotted leader to each. */
  var leftHalf = valid.filter(function (p) { return x(p.date) < L + (W - L - R) * 0.45; }).map(function (p) { return p.entries; });
  var atTop = leftHalf.length === 0 || Math.max.apply(null, leftHalf) < (lo + hi) / 2;
  labels.sort(function (a, b) { return b.size - a.size; }).slice(0, 2).sort(function (a, b) { return a.px - b.px; }).forEach(function (l, i) {
    var p = l.p;
    var text = p.first.checks.length > 0 ? plural(p.first.checks.length, "check") + " measured for the first time" : plural(p.again.checks.length, "check") + " recorded again";
    var sub = timeLabel(p.date) + "  +" + fmt(l.size) + "  not a regression";
    var ly = atTop ? T + 14 + i * 36 : H - B - 80 + i * 36;
    var lx = L + 14;
    var end = lx + Math.max(text.length, sub.length) * 7 + 8;
    svg.appendChild(s("path", { class: "lead", d: "M" + Math.min(end, l.px - 8) + " " + (ly - 4) + " H" + (l.px - 8) + " V" + y(p.entries - l.size / 2) }));
    svg.appendChild(s("text", { class: "t-b", x: lx, y: ly }, text));
    svg.appendChild(s("text", { x: lx, y: ly + 15 }, sub));
  });
  valid.forEach(function (p) {
    var px = x(p.date), py = y(p.entries);
    var parts = [];
    if (p.first.checks.length) parts.push("+" + fmt(p.first.entries) + " measured for the first time: " + p.first.checks.join(" "));
    if (p.again.checks.length) parts.push((p.again.delta >= 0 ? "+" : "−") + fmt(Math.abs(p.again.delta)) + " recorded again: " + plural(p.again.checks.length, "check"));
    if (p.removed) parts.push("−" + fmt(p.removed) + " fixed, then removed");
    if (p.added) parts.push("+" + fmt(p.added) + " added by hand" + (p.withReason ? ", " + p.withReason + " with a reason" : ""));
    p.moved.slice(0, 5).forEach(function (one) { parts.push("  " + pad(one.check, 7) + (one.removed ? " −" + fmt(one.removed) : "") + (one.added ? " +" + fmt(one.added) : "")); });
    if (p.moved.length > 5) parts.push("  and " + plural(p.moved.length - 5, "check") + " more");
    if (p.dropped.checks.length) parts.push("−" + fmt(p.dropped.entries) + " no longer measured: " + p.dropped.checks.join(" "));
    if (parts.length === 0) parts.push("no change here");
    var g = item(s("g", { class: "mark" }), "dist:" + p.commit, null, timeLabel(p.date) + "  " + p.commit.slice(0, 8) + "\n" + p.message + "\n" + fmt(p.entries) + " entries\n" + parts.join("\n"));
    g.appendChild(s("rect", { class: "hit", x: px - 7, y: py - 7, width: 14, height: 14, rx: 3 }));
    if (p.removed > 0) g.appendChild(s("text", { class: "t-better", x: px, y: py + 15, "text-anchor": "middle" }, "▼"));
    else if (p.added > 0) g.appendChild(s("text", { class: "t-worse", x: px, y: py - 6, "text-anchor": "middle" }, "▲"));
    else g.appendChild(s("rect", { class: "pt", x: px - 2, y: py - 2, width: 4, height: 4, rx: 1 }));
    svg.appendChild(g);
  });
  var end = valid[valid.length - 1];
  svg.appendChild(s("rect", { class: "end", x: W - R - 3, y: y(end.entries) - 3, width: 6, height: 6, rx: 1 }));
  svg.appendChild(s("text", { class: "t-b", x: W - R + 9, y: y(end.entries) + 4 }, fmt(end.entries)));
  return svg;
}

/* ---------- Overview: calibration ---------- */
function calibrationPanel(state, filter, rows) {
  var note = ["stage", "branch", "developer", "zone"].filter(function (k) { return state[k] !== null; }).map(function (k) { return k + ": " + filterLabel(state, k); }).join("  ");
  var base = { key: "calibration", title: "calibration", question: "which checks are noisy or wrong?", note: note || null };
  var anyLine = DATA.repos.some(function (r) { return (filter.repo === null || r.key === filter.repo) && r.runs.length + r.decisions.length > 0; });
  if (!anyLine)
    return panel(Object.assign(base, { kind: "double dotted", level: "low" }), h("div", { class: "stack grow" }, h("div", { class: "ghost", "aria-hidden": "true" }, sized(function (W, H) { return scatterChart(null, W, H); }, 236, 160)),
      h("div", { class: "over" }, h("div", null, h("b", { text: "No run logged in " + (filter.repo === null ? "any repo" : repoName(filter.repo)) + " yet." }), h("span", { class: "mu", text: "Once zita runs at turn end there," }), h("span", { class: "mu", text: "the checks that fire often and are often overruled show up here." })))));
  var chart = calibrationOf(rows, ENOUGH, OFTEN);
  var isNarrowed = narrowed(state, ["repo", "zone", "stage", "branch", "developer", "from", "to"]);
  if (chart.dots.length === 0)
    return panel(Object.assign(base, emptyFrame(isNarrowed)), emptyState(isNarrowed ? "Nothing decided under these filters." : "No finding decided yet.", isNarrowed ? "Filters: " + filtersSet(state).join(", ") + ". Esc clears them." : "A check shows here once the agent has accepted, rejected or disputed one of its findings."));
  var list = h("table", { "aria-label": "Checks to calibrate first" },
    h("thead", null, h("tr", null, h("th", { text: "  to calibrate first" }), h("th", { class: "n", text: "overruled" }), h("th", { class: "n", text: "shown" }))),
    h("tbody", null, chart.first.length === 0 ? h("tr", null, h("td", { colspan: "3", class: "mu", text: "  No check is both shown often and often overruled." })) : chart.first.slice(0, 6).map(function (d) {
      return item(h("tr", { class: "pick" + (state.check === d.check ? " on" : "") }, h("td", null, "  ", h("span", { class: "worse", text: pad(d.check, 7) }), clip(checkName(d.check), 20)), h("td", { class: "n" }, h("span", { class: "worse", text: pct(d.share) }), h("span", { class: "mu", text: " " + d.overruled + "/" + d.decided })), h("td", { class: "n mu", text: fmt(d.shown) + "×" })),
        "cal:" + d.check, { view: "checks", check: d.check }, d.check + " " + checkName(d.check) + "\nshown " + fmt(d.shown) + " times\n" + d.overruled + " of " + d.decided + " decisions overruled (" + pct(d.share) + ")");
    })));
  return panel(Object.assign(base, frameFor(isNarrowed)),
    h("p", { class: "cap" }, "Top right: ", term("shown"), " at least as often as most checks, and ", term("overruled"), " 3 times in 10 or more. Size: how many decisions."),
    sized(function (W, H) { return scatterChart(chart, W, H); }, 236, 160),
    altTable("Checks by times shown and share overruled", ["check", "shown", "decided", "overruled", "to calibrate"], chart.dots.map(function (d) { return [d.check, d.shown, d.decided, pct(d.share), d.corner ? "yes" : "no"]; })),
    list, h("p", { class: "mu note", text: "□ hollow: fewer than " + ENOUGH + " decisions, not called out.  " + plural(chart.undecided, "check") + " with findings not decided yet." }));
}
function scatterChart(chart, W, H) {
  var L = 40, R = 12, T = 18, B = 30;
  var maxShown = chart ? Math.max.apply(null, [10].concat(chart.dots.map(function (d) { return d.shown; }))) : 100;
  var top = Math.max(10, Math.pow(10, Math.ceil(Math.log10(maxShown))));
  function x(n) { return L + (Math.log10(Math.max(1, n)) / Math.log10(top)) * (W - L - R); }
  function y(share) { return T + (1 - share) * (H - T - B); }
  var svg = s("svg", { class: "chart", viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": chart ? chart.dots.length + " checks placed by times shown and share overruled; " + chart.first.length + " in the corner to calibrate." : "An empty chart: no decision yet." });
  if (chart && chart.middle !== null) {
    var cx = x(chart.middle);
    svg.appendChild(s("rect", { class: "corner", x: cx, y: y(1), width: W - R - cx, height: y(OFTEN) - y(1), rx: 8 }));
    svg.appendChild(s("path", { class: "lead worse-lead", d: "M" + cx + " " + y(1) + " V" + y(OFTEN) + " H" + (W - R) }));
    svg.appendChild(s("text", { class: "t-worse", x: W - R - 8, y: y(1) + 14, "text-anchor": "end" }, "calibrate these"));
  }
  [[0, "0%"], [0.5, "50%"], [1, "100%"]].forEach(function (v) { svg.appendChild(s("line", { class: "grid", x1: L, x2: W - R, y1: y(v[0]), y2: y(v[0]) })); svg.appendChild(s("text", { x: L - 8, y: y(v[0]) + 4, "text-anchor": "end" }, v[1])); });
  for (var n = 1; n <= top; n *= 10) svg.appendChild(s("text", { x: x(n), y: H - 12, "text-anchor": "middle" }, n >= 1000 ? n / 1000 + "k" : String(n)));
  svg.appendChild(s("text", { class: "t-fa", x: W - R, y: H, "text-anchor": "end" }, "times shown →"));
  svg.appendChild(s("text", { class: "t-fa", x: L, y: T - 6 }, "↑ overruled"));
  if (!chart) return svg;
  var placed = [], labels = [];
  chart.dots.slice().sort(function (a, b) { return a.corner - b.corner; }).forEach(function (d) {
    var px = x(d.shown), py = y(d.share), size = 4 + Math.min(9, Math.sqrt(d.decided) * 0.9);
    var g = item(s("g", { class: "mark" }), "dot:" + d.check, { view: "checks", check: d.check }, d.check + " " + checkName(d.check) + "\nshown " + fmt(d.shown) + " times\n" + d.overruled + " of " + d.decided + " decisions overruled (" + pct(d.share) + ")" + (d.solid ? "" : "\nfewer than " + ENOUGH + " decisions: not called out"));
    g.appendChild(s("rect", { class: "hit", x: px - size / 2 - 3, y: py - size / 2 - 3, width: size + 6, height: size + 6, rx: 2 }));
    g.appendChild(s("rect", { class: d.solid ? (d.corner ? "dot-hot" : "dot-solid") : "dot-hollow", x: px - size / 2, y: py - size / 2, width: size, height: size, rx: 1.5 }));
    if (d.corner && placed.every(function (q) { return Math.abs(q[0] - px) > 50 || Math.abs(q[1] - py) > 12; })) {
      var right = px > W - 90;
      labels.push(s("text", { class: "t-ink halo", x: px + (right ? -size : size) + (right ? -2 : 2), y: py + 4, "text-anchor": right ? "end" : "start", "aria-hidden": "true" }, d.check));
      placed.push([px, py]);
    }
    svg.appendChild(g);
  });
  /* The labels last, over every mark. */
  labels.forEach(function (label) { svg.appendChild(label); });
  return svg;
}

/* ---------- Overview: where the debt is ---------- */
function debtPanel(state, filter) {
  var base = { key: "debt", title: "where the debt is", question: "which folders hold the entries?", note: state.check ? "check " + state.check : filter.zone ? "zone " + filter.zone : null };
  if (DATA.baseline.state !== "history" || DATA.baseline.latest === null) return panel(Object.assign(base, { kind: "double dotted", level: "low" }), emptyState("No baseline to map.", "Once .zita/baseline.json is recorded and committed, its entries show here by folder."));
  if (filter.repo !== null && filter.repo !== DATA.here) return panel(Object.assign(base, { kind: "double dotted", level: "full" }), emptyState("The map is of the baseline of the repo the report was made in.", "Pick " + repoName(DATA.here) + " in the repo filter."));
  var tree = debtTree(DATA.baseline.latest, filter, state.check);
  if (tree.entries === 0) return panel(Object.assign(base, { kind: "double dotted", level: "full" }), emptyState("No entry in this scope.", "The latest baseline holds nothing for " + (state.check || "zone " + filter.zone) + "."));
  var at = debtAt(tree, state.path);
  var node = at.node;
  function name(n) { return n.path === "" && !n.file ? "all files" : n.name === "" ? "(no file)" : n.name + (n.file ? "" : "/"); }
  var crumbs = h("div", { class: "row crumbs" }, at.trail.concat([node]).map(function (n, i, all) {
    return i === all.length - 1 ? h("b", { text: name(n) }) : [item(h("span", { class: "ac", text: name(n) }), "crumb:" + n.path, { path: n.path || null }), h("span", { class: "fa", text: " / " })];
  }), h("span", { class: "mu", text: "  " + fmt(node.entries) + " entries" + (node.file ? " in this file" : " · " + plural(node.kids.length, "item")) }));
  var list = node.file
    ? h("table", { "aria-label": "Entries in " + (node.path || "(no file)") + " per check" }, h("thead", null, h("tr", null, h("th", { text: "check" }), h("th", { class: "n", text: "entries" }), h("th", { text: "" }), h("th", { class: "n", text: "share" }))),
        h("tbody", null, Object.keys(node.checks).sort(function (a, b) { return node.checks[b] - node.checks[a]; }).map(function (c) {
          return item(h("tr", { class: "pick" }, h("td", null, h("span", { class: "mu", text: pad(c, 7) }), clip(checkName(c), 26)), h("td", { class: "n", text: fmt(node.checks[c]) }), h("td", null, bar(node.checks[c], node.entries, 12)), h("td", { class: "n mu", text: pct(node.checks[c] / node.entries) })), "file:" + c, { view: "checks", check: c, path: null });
        })))
    : h("table", { "aria-label": "Entries per folder of " + name(node) },
        h("thead", null, h("tr", null, h("th", { text: "" }), h("th", { class: "n", text: "entries" }), h("th", { text: "" }), h("th", { class: "n", text: "share" }))),
        h("tbody", null, node.kids.slice(0, 14).map(function (k) {
          return item(h("tr", { class: "pick" }, h("td", null, h("span", { class: k.file ? "" : "ink", text: clip(name(k), 34) })), h("td", { class: "n", text: fmt(k.entries) }), h("td", null, bar(k.entries, node.kids[0].entries, 12)), h("td", { class: "n mu", text: pct(k.entries / node.entries) })),
            "list:" + k.path, { path: k.path }, (k.path || "(no file)") + "\n" + fmt(k.entries) + " entries (" + pct(k.entries / node.entries) + ")");
        })),
        node.kids.length > 14 ? h("caption", { class: "mu more", text: (node.kids.length - 14) + " more, " + fmt(node.kids.slice(14).reduce(function (a, k) { return a + k.entries; }, 0)) + " entries" }) : null);
  return panel(Object.assign(base, frameFor(Boolean(state.check || filter.zone))),
    h("p", { class: "cap", text: "The latest baseline, grouped by path. Area is entries. Enter or a click opens a folder; Esc goes back up." }), crumbs,
    h("div", { class: "debt grow" }, node.file ? h("p", { class: "mu", text: "A file: its entries per check are listed beside." }) : sized(function (W, H) { return treemap(node, W, H); }, 320, 320), list));
}
function treemap(node, W, H) {
  var svg = s("svg", { class: "chart", viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": "Treemap of " + (node.path || "all files") + ": " + node.kids.slice(0, 3).map(function (k) { return (k.name || "(no file)") + " " + fmt(k.entries); }).join(", ") });
  function label(g, r, k, sub) {
    var max = Math.floor((r.w - 14) / 7);
    if (max < 4 || r.h < (sub ? 18 : 34)) return;
    var raw = (k.name || "(no file)") + (k.file ? "" : "/");
    g.appendChild(s("text", { class: sub ? "" : "t-ink", x: r.x + 8, y: r.y + (sub ? 15 : 18) }, raw.length > max ? raw.slice(0, max - 1) + "…" : raw));
    if (!sub && r.h > 40) g.appendChild(s("text", { x: r.x + 8, y: r.y + 33 }, fmt(k.entries)));
    if (sub && r.h > 34 && r.w > 50) g.appendChild(s("text", { class: "t-fa", x: r.x + 8, y: r.y + 30 }, fmt(k.entries)));
  }
  function box(g, r, k, inset, radius) { g.appendChild(s("rect", { class: "box" + (k.file ? " file" : ""), x: r.x + inset, y: r.y + inset, width: Math.max(0, r.w - 2 * inset), height: Math.max(0, r.h - 2 * inset), rx: Math.min(radius, r.w / 4, r.h / 4) })); }
  squarify(node.kids.map(function (k) { return { value: k.entries, node: k }; }), 0, 0, W, H).forEach(function (r) {
    var k = r.item.node;
    var g = item(s("g", { class: "mark" }), "tm:" + k.path, { path: k.path }, (k.path || "(no file)") + (k.file ? "" : "/") + "\n" + fmt(k.entries) + " entries (" + pct(k.entries / node.entries) + ")");
    box(g, r, k, 2, 6);
    label(g, r, k, false);
    svg.appendChild(g);
    /* One level more inside each folder, so the map shows where the entries sit without a click. */
    var inner = { x: r.x + 6, y: r.y + 42, w: r.w - 12, h: r.h - 48 };
    if (!k.file && inner.w > 60 && inner.h > 40) squarify(k.kids.map(function (c) { return { value: c.entries, node: c }; }), inner.x, inner.y, inner.w, inner.h).forEach(function (q) {
      var c = q.item.node;
      var cg = item(s("g", { class: "mark" }), "tm:" + c.path, { path: c.path }, (c.path || "(no file)") + (c.file ? "" : "/") + "\n" + fmt(c.entries) + " entries (" + pct(c.entries / node.entries) + ")");
      box(cg, q, c, 1.5, 4);
      label(cg, q, c, true);
      svg.appendChild(cg);
    });
  });
  return svg;
}

/* ---------- Overview: getting past the ratchet ---------- */
function driftPanel(state, filter) {
  var base = { key: "drift", title: "getting past the ratchet", question: "what reached the default branch, and what zita caught?" };
  var dr = driftOf(DATA, filter);
  var isNarrowed = narrowed(state, ["zone", "stage", "branch", "developer", "from", "to"]);
  if (dr.runs.length === 0) {
    var anyRun = DATA.repos.some(function (r) { return (filter.repo === null || r.key === filter.repo) && r.runs.length > 0; });
    return panel(Object.assign(base, emptyFrame(isNarrowed)), emptyState(anyRun ? "No run sorted its findings with a baseline " + (isNarrowed ? "under these filters." : "here.") : "No run logged yet.", isNarrowed ? "Filters: " + filtersSet(state).join(", ") + ". Esc clears them." : anyRun ? "Old, new and drift are counted once a run reads .zita/baseline.json." : "Each turn end zita runs will be counted here."));
  }
  var runs = h("details", { "data-key": "drift-runs" }, h("summary", { text: "runs, one by one (" + fmt(dr.runs.length) + ")" }),
    h("div", { class: "scroll tall" }, h("table", null, h("thead", null, h("tr", null, ["when", "repo", "stage", "branch", "outcome", "old", "new", "drift"].map(function (x, i) { return h("th", { class: i >= 5 ? "n" : "", text: x }); }))),
      h("tbody", null, dr.runs.slice(0, 200).map(function (r) { return h("tr", null, h("td", { text: timeLabel(r.time) }), h("td", { text: repoName(r.repo) }), h("td", { text: r.stage }), h("td", { text: branchLabel(r.branch) }), h("td", { class: "mu", text: r.outcome || "" }), h("td", { class: "n mu", text: fmt(r.old) }), h("td", { class: "n", text: String(r.new) }), h("td", { class: "n worse", text: String(r.drift) })); })))),
    dr.runs.length > 200 ? h("p", { class: "mu", text: (dr.runs.length - 200) + " older runs: narrow the period to see them." }) : null);
  if (dr.bins.every(function (b) { return b.new + b.drift === 0; }))
    return panel(Object.assign(base, emptyFrame(isNarrowed)), emptyState("Nothing new and no drift in " + plural(dr.runs.length, "run") + (isNarrowed ? " under these filters." : "."), (isNarrowed ? "Filters: " + filtersSet(state).join(", ") + ". Esc clears them. " : "") + "Their old findings, all held by the baseline: " + fmt(dr.runs.reduce(function (a, r) { return a + r.old; }, 0)) + "."), runs);
  var chart = dr.runs.length === 1
    ? h("div", { class: "empty short" }, h("b", { text: "One run so far: new " + dr.runs[0].new + ", drift " + dr.runs[0].drift + ", old " + fmt(dr.runs[0].old) + "." }), h("span", { class: "mu", text: "The bars start with the next run that reads the baseline." }))
    : sized(function (W, H) { return driftChart(dr, W, H); }, 170, 120);
  return panel(Object.assign(base, frameFor(isNarrowed)),
    h("p", { class: "cap" }, "Per " + dr.unit + ", the latest run of each branch. ", term("drift", "Drift"), " reached the default branch without zita stopping it; ", term("new"), " is what the gates flagged on a change, drawn solid; drift is drawn as an outline. ", term("old", "Old"), " findings are only counted: hover a bar."),
    chart, altTable("New and drift per " + dr.unit + ", the latest run of each branch", [dr.unit, "branches", "new", "drift", "old"], dr.bins.map(function (b) { return [b.start.slice(0, 10), b.branches, b.new, b.drift, b.old]; })), runs);
}
function driftChart(dr, W, H) {
  var L = 40, R = 10, T = 26, B = 24;
  var bins = dr.bins;
  var top = niceTop(Math.max.apply(null, [1].concat(bins.map(function (b) { return Math.max(b.new, b.drift); }))));
  var bw = (W - L - R) / bins.length;
  function y(v) { return T + (1 - v / top) * (H - T - B); }
  var svg = s("svg", { class: "chart", viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": "New and drift per " + dr.unit + ", once per branch: " + bins.reduce(function (a, b) { return a + b.new; }, 0) + " new and " + bins.reduce(function (a, b) { return a + b.drift; }, 0) + " drift." });
  [0, top / 2, top].forEach(function (v) { svg.appendChild(s("line", { class: "grid", x1: L, x2: W - R, y1: y(v), y2: y(v) })); svg.appendChild(s("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, short(v))); });
  bins.forEach(function (b, i) {
    var x0 = L + i * bw, w = Math.max(1, Math.min(10, bw / 2 - 2));
    var g = item(s("g", { class: "mark" }), "bin:" + b.start, null, (dr.unit === "week" ? "week of " : "") + dayLabel(b.start) + "\n" + plural(b.branches, "branch", "branches") + ", the latest run of each\nnew " + b.new + "   drift " + b.drift + "   old " + fmt(b.old));
    g.appendChild(s("rect", { class: "hit", x: x0, y: T, width: bw, height: H - T - B }));
    if (b.new > 0) g.appendChild(s("rect", { class: "bar-new", x: x0 + bw / 2 - w - 1, y: y(b.new), width: w, height: y(0) - y(b.new), rx: 1 }));
    if (b.drift > 0) g.appendChild(s("rect", { class: "bar-drift", x: x0 + bw / 2 + 1, y: y(b.drift), width: w, height: y(0) - y(b.drift), rx: 1 }));
    svg.appendChild(g);
  });
  [0, Math.floor(bins.length / 2), bins.length - 1].forEach(function (i, n) { svg.appendChild(s("text", { x: L + i * bw + bw / 2, y: H - 5, "text-anchor": n === 0 ? "start" : n === 2 ? "end" : "middle" }, dayLabel(bins[i].start))); });
  svg.appendChild(s("text", { class: "t-ink", x: W - R, y: 12, "text-anchor": "end" }, "left, solid: new    right, outline: drift"));
  return svg;
}

/* ---------- Checks ---------- */
function checksView(state, filter, rows) {
  var silent = silentChecks(DATA, rows, filter);
  var d = DATA.baseline.state === "history" && (filter.repo === null || filter.repo === DATA.here) ? distanceOf(DATA.baseline, Object.assign({}, filter, { zone: null }), null) : null;
  var entries = d ? d.latestChecks : {};
  var series = {};
  if (d) d.points.forEach(function (p) { if (p.state === "valid") Object.keys(p.checks).forEach(function (id) { (series[id] = series[id] || []).push({ value: p.checks[id], neutral: neutralAt(p, id) }); }); });
  var rowOf = new Map(rows.map(function (r) { return [r.check, r]; }));
  var times = [];
  DATA.repos.forEach(function (r) { r.findings.forEach(function (x) { if (keeps(filter, r.key, x)) times.push(x.time); }); });
  times.sort();
  var axis = times.length ? binsOf(filter.from || times[0], filter.to || times[times.length - 1]) : null;
  var shownBins = {};
  if (axis) DATA.repos.forEach(function (repo) { repo.findings.forEach(function (x) { if (!keeps(filter, repo.key, x)) return; var i = binOf(axis.bins, x.time); if (i < 0) return; var a = shownBins[x.check] = shownBins[x.check] || axis.bins.map(function () { return 0; }); a[i] += 1; }); });
  var inZone = DATA.checks.filter(function (c) { return filter.zone === null || c.zone === filter.zone; });
  var list = inZone.map(function (c) {
    var row = rowOf.get(c.id);
    return { c: c, row: row, state: checkStateOf(c, row, silent), entries: entries[c.id], shown: row ? row.findings : 0, decided: row ? row.decided : 0, overruled: row ? row.overruled : null };
  });
  if (rowOf.has(null)) { var none = rowOf.get(null); list.push({ c: { id: NO_CHECK, name: "a reviewer's finding naming no check", zone: "", status: null, measure: null }, row: none, state: "fired", entries: undefined, shown: none.findings, decided: none.decided, overruled: none.overruled }); }
  var measure = state.measure;
  if (measure === "pending") list = list.filter(function (x) { return x.c.status === "pending"; });
  else if (measure) list = list.filter(function (x) { return x.c.measure === measure; });
  else if (state.all !== "1") list = list.filter(function (x) { return x.state === "fired" || (x.entries || 0) > 0; });
  var sort = state.sort || "entries";
  var dir = state.dir === "asc" ? 1 : -1;
  function val(x) { return sort === "check" ? x.c.id : sort === "zone" ? x.c.zone : sort === "state" ? x.state : sort === "shown" ? x.shown : sort === "decided" ? x.decided : sort === "overruled" ? (x.overruled === null ? -1 : x.overruled) : x.entries === undefined ? -1 : x.entries; }
  list.sort(function (a, b) { var p = val(a), q = val(b); return (p < q ? -1 : p > q ? 1 : 0) * dir || a.c.id.localeCompare(b.c.id); });
  var maxEntries = Math.max.apply(null, [1].concat(list.map(function (x) { return x.entries || 0; })));
  function head(key, label, num) {
    var props = { class: num ? "n" : "", scope: "col" };
    if (sort === key) props["aria-sort"] = dir === 1 ? "ascending" : "descending";
    return h("th", props, h("button", { type: "button", "data-key": "sort:" + key, title: "Sort by " + label.trim(), onclick: function () { go({ sort: key, dir: sort === key ? (dir === 1 ? "desc" : "asc") : num ? "desc" : "asc" }); }, text: label }));
  }
  var showing = measure ? { "judged-only": "judged on each change only", "needs-rule": "measurable once a rule is written", pending: "pending" }[measure] : state.all === "1" ? "of all " + inZone.length : "with something to show";
  var switcher = h("p", { class: "cap" }, "Showing ", h("b", { class: "ink", text: plural(list.length, "check") + " " + showing }), ".  ",
    item(h("span", { class: "ac", text: state.all === "1" || measure ? "only the checks with something to show" : "all " + inZone.length + " checks" }), "switch:all", { all: state.all === "1" || measure ? null : "1", measure: null }));
  var table = h("table", { "aria-label": "Checks" },
    h("thead", null, h("tr", null, head("check", "  check", false), head("zone", "zone", false), head("state", "state", false), head("entries", "entries left", true), h("th", { text: "" }), head("shown", "shown", true), h("th", { text: "per " + (axis ? axis.unit : "day") }), head("decided", "decisions", true), h("th", { text: "" }), head("overruled", "overruled", true))),
    h("tbody", null, list.map(function (x) {
      var on = state.check === x.c.id, r = x.row;
      var tr = h("tr", { class: "pick" + (on ? " on" : "") },
        h("td", null, on ? h("span", { class: "ac", text: "▸ " }) : "  ", h("span", { class: "mu", text: pad(x.c.id, 7) }), clip(x.c.name, 34)),
        h("td", { class: "mu", text: x.c.zone }),
        h("td", { class: x.state === "fired" ? "ink" : x.state === "ran, never fired" || x.state === "reviewers only" ? "mu" : "fa", text: x.state }),
        h("td", { class: "n", text: x.entries === undefined ? "–" : fmt(x.entries) }),
        h("td", null, x.entries === undefined ? "" : series[x.c.id] && series[x.c.id].length > 1 ? spark(series[x.c.id], 8, "entries in the baseline") : bar(x.entries, maxEntries, 8)),
        h("td", { class: "n" + (x.shown ? "" : " fa"), text: fmt(x.shown) }),
        h("td", null, shownBins[x.c.id] ? spark(shownBins[x.c.id].map(function (v) { return { value: v, neutral: false }; }), 12, "shown per " + axis.unit) : ""),
        h("td", { class: "n" + (x.decided ? "" : " fa"), text: String(x.decided) }),
        h("td", null, r ? decisionBar(r, 10) : h("span", { class: "fa", "aria-hidden": "true", text: "·".repeat(10) })),
        h("td", { class: "n" + (x.overruled ? " worse" : " fa"), text: pct(x.overruled) }));
      var tip = x.c.id + " " + x.c.name + "\n" + x.state + (x.entries !== undefined ? "\n" + fmt(x.entries) + " entries left in the baseline" : "") + (r ? "\nshown " + fmt(r.findings) + " times\n" + decisionWords(r) : "");
      return item(tr, "check:" + x.c.id, { check: on ? null : x.c.id }, tip);
    })));
  var legend = h("p", { class: "mu note" }, "decisions: ", h("span", { class: "dec" }, h("span", { class: "a", text: "█" }), " accepted  ", h("span", { class: "u", text: "▆" }), " upheld  ", h("span", { class: "r", text: "▓" }), " rejected  ", h("span", { class: "w", text: "▒" }), " waived  ", h("span", { class: "o", text: "░" }), " disputed, open"), "     blue trend cells: measured for the first time or again");
  var isNarrowed = narrowed(state, ["zone", "stage", "branch", "developer", "from", "to"]) || measure !== null;
  var base = { key: "checks", title: "checks", question: "how does each check behave?", note: filter.zone ? "zone " + filter.zone : null };
  return h("div", { class: "view v-split" },
    list.length === 0
      ? panel(Object.assign(base, emptyFrame(isNarrowed)), switcher, emptyState("No check to show " + (isNarrowed ? "under these filters." : "yet."), isNarrowed ? "Filters: " + filtersSet(state).concat(measure ? ["only " + showing] : []).join(", ") + ". Esc clears them." : "A check shows here once it fires or the baseline holds it."))
      : panel(Object.assign(base, frameFor(isNarrowed)), switcher, h("div", { class: "list" }, table), legend),
    state.check ? checkDetail(state, filter) : null);
}
function checkDetail(state, filter) {
  var id = state.check === NO_CHECK ? null : state.check;
  var c = id === null ? null : checkOf(id);
  var story = checkStoryOf(DATA, id, filter);
  function latest(list, n) { return list.slice().sort(function (a, b) { return b.time.localeCompare(a.time); }).slice(0, n); }
  function total(list, n) { return list.length > n ? " (" + fmt(list.length) + ", latest " + n + ")" : " (" + list.length + ")"; }
  var findings = latest(story.findings, 12).map(function (x, i) { return item(h("div", { class: "item" }, h("div", { class: "head" }, h("span", { text: timeLabel(x.time) }), h("span", { text: x.stage }), h("span", { class: "ink", text: branchLabel(x.branch) }), h("span", { text: where(x) }), x.id ? h("span", { class: "fa", text: "[" + x.id + "]" }) : null), x.message ? h("p", { text: x.message }) : null, x.code ? h("div", { class: "code", text: x.code }) : null), "finding:" + i); });
  var decisions = latest(story.decisions, 12).map(function (x, i) { return item(decisionItem(x), "decision:" + i); });
  var settled = latest(story.settlements, 8).map(function (x, i) { return item(settlementItem(x), "settled:" + i); });
  return panel({ key: "detail", title: (id || NO_CHECK) + " " + (c ? c.name : ""), question: c ? "zone " + c.zone + " · " + c.skill + " · " + (c.status || "no status") + (c.measure ? " · " + c.measure : "") : "", kind: "double solid", level: "full" },
    c ? h("p", { class: "cap", text: c.protects }) : null,
    story.axis || (story.distance && story.distance.points.some(function (p) { return p.state === "valid"; })) ? sized(function (W) { return storyChart(story, W); }, STORY_HEIGHT) : h("p", { class: "mu", text: "Nothing over time for this check yet." }),
    altTable("Entries in the baseline per commit", ["commit", "date", "entries"], story.distance ? story.distance.points.filter(function (p) { return p.state === "valid"; }).map(function (p) { return [p.commit.slice(0, 8), p.date, p.entries]; }) : []),
    altTable("Findings shown and decisions per " + (story.axis ? story.axis.unit : "day"), ["from", "findings shown", "accepted", "rejected", "disputed"], story.axis ? story.axis.bins.map(function (b, i) { return [b.start.slice(0, 10), story.shown[i], story.decided[i].accept, story.decided[i].reject, story.decided[i].dispute]; }) : []),
    h("div", { class: "cols list" },
      h("div", { class: "items" }, h("b", { text: "latest findings" + total(story.findings, 12) }), findings.length ? findings : h("p", { class: "mu", text: "No finding logged under these filters." })),
      h("div", { class: "items" }, h("b", { text: "decisions" + total(story.decisions, 12) }), decisions.length ? decisions : h("p", { class: "mu", text: "No decision under these filters." }),
        h("b", { text: "settled disputes" + total(story.settlements, 8) }), settled.length ? settled : h("p", { class: "mu", text: filter.stage ? "Settlements have no stage: pick all stages to see them." : "No dispute settled under these filters." }))));
}
function decisionItem(x) {
  return h("div", { class: "item" }, h("div", { class: "head" }, h("span", { class: "pill " + x.decision, text: x.decision }), h("span", { text: timeLabel(x.time) }), h("span", { text: x.stage === "edit" ? "after an edit" : x.stage }), x.by ? h("span", { text: "by " + x.by }) : null, h("span", { text: where(x) })),
    x.title ? h("p", { class: "mu", text: x.title }) : null, h("p", { class: "reason", text: "“" + x.reason + "”" }));
}
function settlementItem(x) {
  return h("div", { class: "item" }, h("div", { class: "head" }, h("span", { class: "pill " + x.state, text: x.state }), h("span", { text: timeLabel(x.time) }), x.settledBy ? h("span", { text: "by the " + x.settledBy }) : null, x.file ? h("span", { text: x.file }) : null),
    x.title ? h("p", { class: "mu", text: x.title }) : null, x.reason ? h("p", { class: "reason", text: "“" + x.reason + "”" }) : null);
}
/* Three bands on one time axis: entries in the baseline, findings shown and decisions per bin. Its bands keep their height: more room widens them. */
var STORY_BAND = 64, STORY_HEIGHT = STORY_BAND * 3 + 26;
function storyChart(story, W) {
  var valid = story.distance ? story.distance.points.filter(function (p) { return p.state === "valid"; }) : [];
  var ends = (story.axis ? [story.axis.bins[0].start, story.axis.bins[story.axis.bins.length - 1].end] : []).concat(valid.map(function (p) { return p.date; })).sort();
  var t0 = Date.parse(ends[0]), t1 = Math.max(Date.parse(ends[ends.length - 1]), t0 + 86400000);
  var L = 76, R = 74, band = STORY_BAND;
  function x(time) { return L + ((Date.parse(time) - t0) / (t1 - t0)) * (W - L - R); }
  var svg = s("svg", { class: "chart", viewBox: "0 0 " + W + " " + STORY_HEIGHT, role: "img", "aria-label": "Over time: entries in the baseline, " + fmt(story.findings.length) + " findings shown and " + fmt(story.decisions.length) + " decisions per " + (story.axis ? story.axis.unit : "day") + "." });
  function lane(i, label) { var top = i * band + 8; svg.appendChild(s("text", { class: "t-ink", x: 0, y: top + 14 }, label)); svg.appendChild(s("line", { class: "axis", x1: L, x2: W - R, y1: top + band - 12.5, y2: top + band - 12.5 })); return top; }
  var top = lane(0, "entries");
  if (valid.length > 0) {
    var hi = niceTop(Math.max.apply(null, [1].concat(valid.map(function (p) { return p.entries; }))));
    var lo = niceBottom(Math.min.apply(null, valid.map(function (p) { return p.entries; })), hi);
    var y = function (v) { return top + 14 + (1 - (v - lo) / (hi - lo)) * (band - 30); };
    svg.appendChild(s("text", { x: L - 8, y: top + 18, "text-anchor": "end" }, short(hi)));
    svg.appendChild(s("text", { x: L - 8, y: top + band - 14, "text-anchor": "end" }, short(lo)));
    var path = "";
    valid.forEach(function (p, i) { path += i === 0 ? "M" + x(p.date) + " " + y(p.entries) : " H" + x(p.date) + " V" + y(p.entries); });
    svg.appendChild(s("path", { class: "line", d: path + " H" + (W - R) }));
    valid.forEach(function (p) {
      var g = item(s("g", { class: "mark" }), "entries:" + p.commit, null, timeLabel(p.date) + "\n" + fmt(p.entries) + " entries" + (neutralAt(p, story.check) ? "\nmeasured for the first time, or again" : p.removed ? "\n−" + p.removed + " fixed" : p.added ? "\n+" + p.added + " added by hand" : ""));
      g.appendChild(s("rect", { class: "hit", x: x(p.date) - 6, y: y(p.entries) - 6, width: 12, height: 12 }));
      g.appendChild(s("rect", { class: neutralAt(p, story.check) ? "pt-ac" : p.removed ? "pt-better" : "pt", x: x(p.date) - 2.5, y: y(p.entries) - 2.5, width: 5, height: 5, rx: 1 }));
      svg.appendChild(g);
    });
    svg.appendChild(s("text", { class: "t-b", x: W - R + 8, y: y(valid[valid.length - 1].entries) + 4 }, fmt(valid[valid.length - 1].entries)));
  } else svg.appendChild(s("text", { x: L, y: top + 34 }, "not in the baseline"));
  function bars(i, label, values, parts) {
    var t = lane(i, label);
    if (!story.axis) { svg.appendChild(s("text", { x: L, y: t + 34 }, "none")); return; }
    var totals = values.map(function (v) { return typeof v === "number" ? v : v.accept + v.reject + v.dispute; });
    var hi = Math.max.apply(null, [1].concat(totals));
    var bw = Math.max(1.5, x(story.axis.bins[0].end) - x(story.axis.bins[0].start) - 2);
    story.axis.bins.forEach(function (b, k) {
      if (totals[k] === 0) return;
      var g = item(s("g", { class: "mark" }), "band:" + i + ":" + k, null, (story.axis.unit === "week" ? "week of " : "") + dayLabel(b.start) + "\n" + (parts ? parts.map(function (p) { return p[2] + " " + values[k][p[0]]; }).join("  ") : totals[k] + " shown"));
      var bottom = t + band - 13;
      (parts || [[null, "bar-shown"]]).forEach(function (p) {
        var v = p[0] === null ? values[k] : values[k][p[0]];
        if (!v) return;
        var hh = (v / hi) * (band - 30);
        g.appendChild(s("rect", { class: p[1], x: x(b.start) + 1, y: bottom - hh, width: bw, height: hh }));
        bottom -= hh;
      });
      svg.appendChild(g);
    });
    svg.appendChild(s("text", { x: W - R + 8, y: t + 24 }, "max " + hi));
  }
  bars(1, "shown", story.shown, null);
  bars(2, "decided", story.decided, [["accept", "bar-acc", "accepted"], ["reject", "bar-rej", "rejected"], ["dispute", "bar-dis", "disputed"]]);
  [t0, (t0 + t1) / 2, t1].forEach(function (t, i) { svg.appendChild(s("text", { x: x(new Date(t).toISOString()), y: band * 3 + 22, "text-anchor": i === 0 ? "start" : i === 2 ? "end" : "middle" }, dayLabel(new Date(t).toISOString()))); });
  return svg;
}

/* ---------- Branches ---------- */
var OUTCOME = { clean: ["●", "better", "clean"], "sent-back": ["▲", "worse", "sent back"], "left-standing": ["■", "mu", "left standing"], recorded: ["◆", "ink", "recorded"], blocked: ["✕", "worse", "blocked"] };
function outcomeOf(outcome) { return OUTCOME[outcome] || ["·", "mu", outcome || "not known"]; }
function branchesView(state, filter) {
  var list = branchesOf(DATA, filter);
  var isNarrowed = narrowed(state, ["repo", "zone", "stage", "developer", "from", "to"]);
  if (list.length === 0) return h("div", { class: "view v-split" }, panel(Object.assign({ key: "branches", title: "branches", question: "what happened on each branch?" }, emptyFrame(isNarrowed)), emptyState(isNarrowed ? "No branch under these filters." : "No run logged yet.", isNarrowed ? "Filters: " + filtersSet(state).join(", ") + ". Esc clears them." : "Each branch zita runs on shows here, with what fired and what the agent decided.")));
  var picked = state.branchpick ? list.find(function (b) { return b.key === state.branchpick; }) : null;
  var table = h("table", { "aria-label": "Branches" },
    h("thead", null, h("tr", null, ["  branch", "developer", "days", "runs", "latest", "new", "drift", "decisions"].map(function (x, i) { return h("th", { class: i === 3 || i === 5 || i === 6 ? "n" : "", text: x }); }))),
    h("tbody", null, list.slice(0, 60).map(function (b) {
      var on = picked && picked.key === b.key;
      var o = b.outcome === null ? null : outcomeOf(b.outcome);
      var tr = h("tr", { class: "pick" + (on ? " on" : "") },
        h("td", null, on ? h("span", { class: "ac", text: "▸ " }) : "  ", b.branch === null ? h("span", { class: "mu", text: "(no branch)" }) : b.branch, DATA.repos.length > 1 && filter.repo === null ? h("span", { class: "fa", text: "  " + repoName(b.repo) }) : null),
        h("td", { class: b.developer === notKnown() ? "fa" : "mu", text: who(b.developer) }),
        h("td", { class: "mu", text: dayLabel(b.first) + (b.first.slice(0, 10) === b.last.slice(0, 10) ? "" : " – " + dayLabel(b.last)) }),
        h("td", { class: "n", text: String(b.runs) }),
        h("td", null, o ? h("span", { class: o[1], text: o[0] + " " + o[2] }) : h("span", { class: "fa", text: "–" })),
        h("td", { class: "n", text: String(b.new) }), h("td", { class: "n" + (b.drift ? " worse" : " fa"), text: String(b.drift) }),
        h("td", null, decisionBar(b, 10)));
      return item(tr, "branch:" + b.key, { branchpick: on ? null : b.key }, branchLabel(b.branch) + "\n" + plural(b.runs, "run") + ", " + timeLabel(b.first) + " – " + timeLabel(b.last) + "\n" + decisionWords(b));
    })));
  return h("div", { class: "view v-split" },
    panel(Object.assign({ key: "branches", title: "branches", question: "what happened on each branch?" }, frameFor(isNarrowed)),
      h("p", { class: "cap", text: "Most recent first. Pick a branch to read it run by run. Lines that name no branch are grouped last." }), h("div", { class: "list" }, table),
      list.length > 60 ? h("p", { class: "mu", text: (list.length - 60) + " older branches: narrow the period to see them." }) : null),
    picked ? timelinePanel(picked, filter) : null);
}
function timelinePanel(b, filter) {
  var tl = timelineOf(DATA, b.repo, b.branch, filter);
  function finding(x, sign) {
    return h("div", { class: "line" }, h("div", { class: "pre" }, h("span", { class: sign === "+" ? "worse" : sign === "−" ? "better" : "fa", text: sign + " " }), h("span", { class: "mu", text: pad(x.check, 7) }), x.message || "", h("span", { class: "fa", text: "  " + where(x) })),
      sign === "+" && x.code ? h("div", { class: "code", text: x.code }) : null);
  }
  var steps = tl.steps.map(function (st, i) {
    var o = outcomeOf(st.run.outcome);
    return item(h("div", { class: "item" },
      h("div", { class: "head" }, h("b", { class: "ink", text: timeLabel(st.run.time) }), h("span", { text: st.run.stage }), h("span", { class: o[1], text: o[0] + " " + o[2] }), st.run.files !== null ? h("span", { text: plural(st.run.files, "file") + ", " + plural(st.run.lines || 0, "line") }) : null, st.run.developer ? h("span", { text: who(st.run.developer) }) : null),
      st.appeared.map(function (x) { return finding(x, "+"); }), st.gone.map(function (x) { return finding(x, "−"); }),
      st.unchanged.length ? h("details", null, h("summary", { text: plural(st.unchanged.length, "finding") + " unchanged" }), st.unchanged.map(function (x) { return finding(x, "="); })) : null,
      st.appeared.length + st.gone.length + st.unchanged.length === 0 ? h("p", { class: "fa", text: "nothing shown" }) : null,
      st.decisions.map(decisionItem), st.settlements.map(settlementItem)), "run:" + i);
  });
  return panel({ key: "timeline", title: branchLabel(b.branch), question: who(b.developer) + " · " + plural(tl.steps.length, "run"), kind: "double solid", level: "full" },
    tl.steps.length > 0 ? sized(function (W) { return stripChart(tl, b, W); }, STRIP_HEIGHT) : null,
    altTable("Runs on this branch", ["time", "stage", "outcome", "appeared", "went away", "unchanged"], tl.steps.map(function (st) { return [st.run.time, st.run.stage, outcomeOf(st.run.outcome)[2], st.appeared.length, st.gone.length, st.unchanged.length]; })),
    h("p", { class: "mu", text: "● clean  ▲ sent back  ■ left standing  ◆ recorded  ✕ blocked     + appeared  − went away  = unchanged" }),
    h("div", { class: "list" },
      tl.before.length ? h("div", { class: "items" }, h("b", { text: "decided before the first run" }), tl.before.map(decisionItem)) : null,
      h("div", { class: "items" }, steps)));
}
/* The branch's runs across time, by outcome: a click goes to the run. It keeps its height: more room widens it. */
var STRIP_HEIGHT = 34;
function stripChart(tl, b, W) {
  var H = STRIP_HEIGHT;
  var t0 = Date.parse(b.first), t1 = Math.max(Date.parse(b.last), t0 + 3600000);
  var svg = s("svg", { class: "chart", viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": plural(tl.steps.length, "run") + " on this branch, from " + timeLabel(b.first) + " to " + timeLabel(b.last) + "." });
  svg.appendChild(s("line", { class: "grid", x1: 8, x2: W - 8, y1: 14, y2: 14 }));
  tl.steps.forEach(function (st, i) {
    var o = outcomeOf(st.run.outcome);
    var px = 8 + ((Date.parse(st.run.time) - t0) / (t1 - t0)) * (W - 16);
    var g = item(s("g", { class: "mark" }), "strip:" + i, null, timeLabel(st.run.time) + "  " + st.run.stage + "\n" + o[2] + "\n+" + st.appeared.length + "  −" + st.gone.length + "  =" + st.unchanged.length);
    g.addEventListener("click", function () { var el = document.querySelector('[data-key="run:' + i + '"]'); if (el) { el.scrollIntoView({ block: "center" }); el.focus(); } });
    g.appendChild(s("rect", { class: "hit", x: px - 6, y: 4, width: 12, height: 20 }));
    g.appendChild(s("text", { class: "t-" + o[1], x: px, y: 18, "text-anchor": "middle" }, o[0]));
    svg.appendChild(g);
  });
  svg.appendChild(s("text", { x: 8, y: H - 1 }, timeLabel(b.first)));
  svg.appendChild(s("text", { x: W - 8, y: H - 1, "text-anchor": "end" }, timeLabel(b.last)));
  return svg;
}

/* ---------- Repos, the data's facts, and the words ---------- */
var TERMS = [
  ["baseline", "The file .zita/baseline.json: what was already wrong when the repo adopted zita. zita keeps it quiet and blocks only what is new."],
  ["entry", "One thing the baseline holds: a finding on a line, or a measure, in one file, for one check."],
  ["distance", "The entries left among the checks the baseline measures. It shrinks when entries are fixed and removed."],
  ["measured", "A check the baseline holds. Measurable: one a baseline can record here, by zita's own scans or a rule this repo wrote for it."],
  ["first time", "A check measured for the first time adds its entries: the line goes up, but nothing got worse. Shown in blue."],
  ["recorded again", "A check whose definition changed is recorded again; its jump is neutral too."],
  ["fixed", "Entries removed from the baseline because the code no longer has them (zita baseline --shrink)."],
  ["added by hand", "Entries recorded later with zita baseline --add <id> --reason: the only way the distance grows."],
  ["old · new · drift", "At a gate, old findings are in the baseline (quiet), new ones the change made (flagged), drift reached the default branch after the baseline (shown, never blocks)."],
  ["shown", "How many times a check's findings were put in front of the agent. An unfixed finding is shown again by every run."],
  ["accepted · rejected · disputed", "What the agent decided on a finding: fix it, set aside a non-blocking one, or dispute a blocking one."],
  ["waived · upheld", "How a dispute was settled, by the judge or a person: the finding was wrong here (waived), or right (upheld)."],
  ["overruled", "Rejected, or disputed and then waived, out of the decided findings. A check often overruled may need calibrating."],
  ["stages", "after an edit (reviewers, rules) and turn end. Older logs also hold commit and push runs, from before zita stopped checking there. A settlement has no stage: waived and upheld count with all stages only."],
  ["outcomes", "clean: nothing to show. sent back: the agent was given findings. left standing: findings stayed after the agent's decisions. recorded: logged, nothing blocked. blocked: a commit or push stopped, in older logs."],
];
function terms() { return h("dl", { class: "terms" }, TERMS.map(function (t) { return [h("dt", { text: t[0] }), h("dd", { text: t[1] })]; })); }
function reposView(state, filter) {
  var rows = DATA.repos.map(function (repo) {
    var mine = Object.assign({}, filter, { repo: repo.key });
    var counted = checkRows({ repos: [repo] }, mine);
    function sum(k) { return counted.reduce(function (a, r) { return a + r[k]; }, 0); }
    var times = [];
    ["runs", "findings", "decisions", "settlements"].forEach(function (k) { repo[k].forEach(function (l) { times.push(l.time); }); });
    times.sort();
    var on = filter.repo === repo.key;
    return item(h("tr", { class: "pick" + (on ? " on" : "") },
      h("td", null, on ? h("span", { class: "ac", text: "▸ " }) : "  ", repo.name, repo.key === DATA.here ? h("span", { class: "fa", text: " (here)" }) : null),
      h("td", { class: "mu", text: repo.url || "" }), h("td", { class: "n", text: String(repo.folders.length) }), h("td", { class: "n", text: fmt(repo.runs.length) }),
      h("td", { class: "n", text: fmt(sum("findings")) }), h("td", { class: "n", text: fmt(sum("decided")) }), h("td", { class: "n", text: pct(overruledShare({ decided: sum("decided"), rejected: sum("rejected"), waived: sum("waived") })) }),
      h("td", { class: "mu", text: times.length ? dayLabel(times[0]) : "" }), h("td", { class: "mu", text: times.length ? dayLabel(times[times.length - 1]) : "" }), h("td", { class: "n" + (repo.unreadable ? " worse" : " fa"), text: String(repo.unreadable) })),
      "repo:" + repo.key, { repo: repo.key === DATA.here ? null : on ? "*" : repo.key }, repo.folders.join("\n"));
  });
  var facts = [["made", timeLabel(DATA.generatedAt) + " UTC"], ["since", DATA.since || "everything in the logs"], ["here", DATA.here ? repoName(DATA.here) : "outside a git repo, or no zita folder for it"],
    ["baseline", DATA.baseline.state === "history" ? DATA.baseline.file + ", " + plural(DATA.baseline.points.length, "commit") + " that changed it" : DATA.baseline.reason],
    ["statuses", DATA.setup.state === "read" ? "read from .zita/ in " + (DATA.here ? HERE_NAME : "this repo") : DATA.setup.reason],
    ["data", "version " + DATA.version + ", " + fmt(TEXT.length / 1000) + " kB, read from this page's own data block; nothing is loaded from anywhere"]];
  return h("div", { class: "view v-split" },
    panel({ key: "repos", title: "repos", question: "whose logs are on this machine?", kind: DATA.repos.length ? "single solid" : "double dotted", level: "low" },
      DATA.repos.length === 0 ? emptyState("zita has no findings log on this machine yet.", "Logs appear once zita runs in pi in a repo with a .zita/ folder.")
        : h("div", { class: "list" }, h("table", { "aria-label": "Repos" }, h("thead", null, h("tr", null, ["  repo", "remote", "checkouts", "runs", "shown", "decided", "overruled", "first", "last", "unread lines"].map(function (x, i) { return h("th", { class: [2, 3, 4, 5, 6, 9].indexOf(i) >= 0 ? "n" : "", text: x }); }))), h("tbody", null, rows))),
      h("div", { class: "facts" }, facts.map(function (f) { return [h("span", { class: "fa", text: f[0] }), h("span", { class: "mu", text: f[1] })]; }))),
    panel({ key: "read", title: "how to read this", question: "the words on this page", kind: "single solid", level: "low" }, h("div", { class: "list" }, terms())));
}

/* ---------- the page ---------- */
function viewOf(view, state, filter, rows) {
  return view === "checks" ? checksView(state, filter, rows) : view === "branches" ? branchesView(state, filter) : view === "repos" ? reposView(state, filter)
    : h("div", { class: "view v-over" }, distancePanel(state, filter), calibrationPanel(state, filter, rows), debtPanel(state, filter), driftPanel(state, filter));
}
/* No log and no baseline: one screen that says what will appear, and how to start. */
function nothingYet() {
  return h("div", { class: "view" }, panel({ key: "nothing", title: "zita report", question: "nothing to show yet", kind: "double dotted", level: "low", alone: true },
    h("div", { class: "empty tall-empty" },
      h("b", { text: "zita has no findings log on this machine, and this repo has no baseline yet." }),
      h("span", { class: "mu", text: "This page shows how far a repo is from zita's target, and which checks are noisy or wrong." }),
      h("span", { class: "mu", text: "To start: in a repo with zita set up, run zita baseline (or /zita baseline in pi) and commit .zita/baseline.json;" }),
      h("span", { class: "mu", text: "then work with zita in pi: each turn end it runs at is logged here. Make the report again from that repo." }))));
}
/* For print: the four views, one after another. */
function printAll() {
  var state = readState();
  var filter = filterOf(state);
  var rows = checkRows(DATA, filter);
  PENDING.length = 0;
  var main = document.getElementById("main");
  if (!main) return;
  main.replaceChildren.apply(main, ["overview", "checks", "branches", "repos"].map(function (view) { return h("div", { class: "print-view" }, h("h2", { class: "print-title", text: view }), viewOf(view, Object.assign({}, state, { view: view }), filter, rows)); }));
  drawSized(true);
}
var tipBox = h("div", { class: "tip", role: "tooltip", id: "tip" });
function showTip(target, event) {
  var text = target.getAttribute("data-tip");
  if (!text) return;
  tipBox.replaceChildren();
  put(tipBox, null, [frame("single dotted", "full"), text.split("\n").map(function (lineText, i) { return i === 0 ? h("b", { text: lineText + "\n" }) : lineText + "\n"; })]);
  tipBox.classList.add("on");
  var box = target.getBoundingClientRect();
  var px = event ? event.clientX + 14 : box.right + 8, py = event ? event.clientY + 14 : box.top;
  tipBox.style.left = Math.max(8, Math.min(window.innerWidth - tipBox.offsetWidth - 8, px)) + "px";
  tipBox.style.top = Math.max(8, Math.min(window.innerHeight - tipBox.offsetHeight - 40, py)) + "px";
}
document.addEventListener("mousemove", function (e) { var t = e.target.closest && e.target.closest("[data-tip]"); if (t) showTip(t, e); else tipBox.classList.remove("on"); });
document.addEventListener("focusin", function (e) { var t = e.target.closest && e.target.closest("[data-tip]"); if (t) { showTip(t, null); t.setAttribute("aria-describedby", "tip"); } else tipBox.classList.remove("on"); });
var help = null;
function openHelp() {
  if (help && help.open) return;
  help = h("dialog", { "aria-label": "How to read this" }, panel({ key: "help", title: "how to read this", question: "esc closes", kind: "double solid", level: "low", alone: true }, terms()));
  document.body.appendChild(help);
  help.addEventListener("close", function () { help.remove(); });
  help.showModal();
}
var KEYLINE = [["1-4", "view"], ["/", "filter"], ["tab", "panel"], ["j k", "move"], ["⏎", "open"], ["f", "full screen"], ["esc", "back"], ["?", "how to read this"]];
/* The panel the address shows full screen, if the view has it and it can go full screen: alone in its own view. Otherwise the view as it is. */
function fullOf(body, key) {
  if (key === null) return { body: body, key: null };
  var shown = h("div", null, body).querySelector('[data-key="full:' + CSS.escape(key) + '"]');
  return shown ? { body: h("div", { class: "view v-full" }, shown.closest(".p")), key: key } : { body: body, key: null };
}
/* The panel shown full screen at the last draw: a handle, so the page can scroll back to it when it returns to the grid. */
var lastFull = null;
function render() {
  var state = readState();
  var focused = document.activeElement && document.activeElement.getAttribute("data-key");
  var root = document.getElementById("app");
  var filter = filterOf(state);
  var rows = checkRows(DATA, filter);
  var view = state.view || "overview";
  PENDING.length = 0;
  var shown = fullOf(DATA.repos.length === 0 && DATA.baseline.state !== "history" && view !== "repos" ? nothingYet() : viewOf(view, state, filter, rows), state.full);
  /* A full screen whose panel is not on the view (a filter left the branch out, an old link) leaves the address, so Esc and Back do not spend a step on it. */
  if (state.full !== null && shown.key === null) history.replaceState(null, "", "#" + addressOf(Object.assign({}, state, { full: null })));
  var top = header(state), main = h("main", { id: "main" }, shown.body), keys = h("footer", { class: "keys" }, KEYLINE.filter(function (k) { return k[0] !== "f" || main.querySelector(".full-toggle") !== null; }).map(function (k) { return h("span", null, h("b", { text: k[0] }), " " + k[1]); }));
  root.replaceChildren(h("div", { class: "page" }, top, main, keys), tipBox);
  /* The room under the header and above the key line: a view fills it at least, a panel is never taller. */
  var pad = getComputedStyle(main);
  main.style.setProperty("--room", Math.max(ROOM_MIN, Math.floor(window.innerHeight - top.offsetHeight - keys.offsetHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom))) + "px");
  drawSized();
  if (focused) { var again = root.querySelector('[data-key="' + CSS.escape(focused) + '"]'); if (again) again.focus({ preventScroll: true }); }
  if (shown.key !== null) window.scrollTo(0, 0);
  else if (lastFull !== null) { var back = root.querySelector('[data-key="panel:' + CSS.escape(lastFull) + '"]'); if (back) back.scrollIntoView({ block: "nearest" }); }
  lastFull = shown.key;
}
document.addEventListener("keydown", function (e) {
  var target = e.target;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (target && (target.tagName === "SELECT" || target.tagName === "INPUT" || target.tagName === "TEXTAREA")) { if (e.key === "Escape") target.blur(); return; }
  if (help && help.open) return;
  var state = readState();
  if (["1", "2", "3", "4"].indexOf(e.key) >= 0) { go({ view: [null, "checks", "branches", "repos"][Number(e.key) - 1] }); e.preventDefault(); return; }
  if (e.key === "/") { var first = document.querySelector(".fields select"); if (first) first.focus(); e.preventDefault(); return; }
  if (e.key === "?") { openHelp(); e.preventDefault(); return; }
  if (e.key === "Escape") {
    go(backFrom(state));
    e.preventDefault();
    return;
  }
  if (e.key === "f") {
    /* The focused panel, else the one full screen, else the view's first. */
    var own = target && target.closest && target.closest("main .p");
    var control = (own && own.querySelector(":scope > .t > .full-toggle")) || document.querySelector('main .full-toggle[aria-pressed="true"]') || document.querySelector("main .full-toggle");
    if (control) control.click();
    e.preventDefault();
    return;
  }
  var panelEl = target && target.closest && target.closest(".p");
  if (!panelEl) return;
  var items = Array.prototype.filter.call(panelEl.querySelectorAll(".it"), function (el) { return el.closest(".p") === panelEl && el.getClientRects().length > 0; });
  var at = items.indexOf(target.closest(".it"));
  if (["j", "ArrowDown", "ArrowRight", "k", "ArrowUp", "ArrowLeft"].indexOf(e.key) >= 0) {
    if (items.length === 0) return;
    var down = ["j", "ArrowDown", "ArrowRight"].indexOf(e.key) >= 0;
    var next = at < 0 ? (down ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, at + (down ? 1 : -1)));
    items[next].focus();
    items[next].scrollIntoView({ block: "nearest" });
    e.preventDefault();
    return;
  }
  if (e.key === "Enter" && at >= 0) { items[at].dispatchEvent(new MouseEvent("click", { bubbles: true })); e.preventDefault(); }
});
/* What Esc undoes, in the view showing: full screen first, then its deepest pick, then the filters. */
function backFrom(state) {
  var view = state.view || "overview";
  if (state.full) return { full: null };
  var filters = { repo: null, from: null, to: null, zone: null, stage: null, branch: null, developer: null };
  if (view === "overview" && state.path) return { path: debtParent(state) };
  if ((view === "overview" || view === "checks") && state.check) return { check: null };
  if (view === "checks" && (state.measure || state.all)) return { measure: null, all: null };
  if (view === "branches" && state.branchpick) return { branchpick: null };
  return filters;
}
/* The folder above the one open in the debt map, as the map shows it (a folder holding one folder is one step). */
function debtParent(state) {
  if (DATA.baseline.state !== "history" || DATA.baseline.latest === null) return null;
  var at = debtAt(debtTree(DATA.baseline.latest, filterOf(state), state.check), state.path);
  var up = at.trail[at.trail.length - 1];
  return up && up.path !== "" ? up.path : null;
}
var resizing = null;
if (DATA.version !== VERSION) {
  document.getElementById("app").replaceChildren(h("main", null, panel({ key: "version", title: "zita report", kind: "double dotted", level: "low", alone: true }, emptyState("This page reads version " + VERSION + " of the report's data; the data is version " + DATA.version + ".", "Make the report again with the zita that wrote this data."))));
} else {
  window.addEventListener("hashchange", render);
  window.addEventListener("beforeprint", printAll);
  window.addEventListener("afterprint", render);
  window.addEventListener("resize", function () { clearTimeout(resizing); resizing = setTimeout(render, 120); });
  render();
}
`;
