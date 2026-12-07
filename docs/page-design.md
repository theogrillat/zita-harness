# zita's page design

How a page zita writes looks and behaves. `zita report` is the first; the next page follows the same rules. The values live in one module, `src/report/design.ts`: a page imports it (`baseStyle()`, `frame()`, `COLORS`, `SIZES`, `BORDERS`, `MONO`) and never copies a number from here.

## The look

**A terminal UI on pure black, made with care.** One mono face on a character grid, frames with their title set into the top edge, the picked tab in reverse video, bars and small trends made of block characters, and a key line at the bottom.

- **Dark only.** The ground is pure black, `#000`. There is no light theme and no theme switch.
- **No gradients.** Not on panels, not under lines, not inside bars. Tints are flat.
- **Rounded corners**, keeping the terminal look: 10 px for panels, 6 px for fields, 7 px for the tooltip.
- **Charts are drawn in the terminal's manner**, not typed in box-drawing characters: square steps, one line weight, square marks, labels in the mono face. Bars and small trends in tables are typed, in block characters.

## Type

| | |
|---|---|
| Face | JetBrains Mono for everything; IBM Plex Mono's digits 0 to 9 (`MONO`). Both are 0.6 em wide, so the grid holds. |
| Weights | Regular and bold only. |
| Size | 13 px on a 20 px row; 14 px on a 22 px row from 2,000 px wide. |
| The one big number | 36 px bold: the number a view leads with, once per view. |
| Numbers | Tabular figures, right-aligned in tables. |

Both faces are carried inside the page (`fontStyle()`), cut down by `scripts/subset-fonts.sh`, with their licences in `fonts/` and `NOTICE.md`. A page loads nothing by URL.

## Colour

Colour carries meaning, never alone: a shape, a sign or a word says it too (▼ fixed, ▲ added, ✕ blocked, a hollow mark for too little evidence).

| Token | Value | Means |
|---|---|---|
| `bg` | `#000000` | the ground |
| `ink` | `#d6d9de` | text and lines that matter; soft, not white |
| `muted` | `#878d98` | secondary text |
| `faint` | `#4d525c` | labels and empty tracks |
| `edge` | `#c3c8d0` | frames and rules, at full or low opacity (`LOW_OPACITY`, 0.3) |
| `bar` | `#a4aab4` | counts with no good or bad in them |
| `accent` | `#82aaf0` | picked, focused, a link; a neutral jump (measured for the first time) |
| `better` | `#7fc490` | closer to the target: fixed, clean |
| `worse` | `#ee8a6f` | further from it: added, overruled, drift, to calibrate |

Blue, green and orange-red stay apart for the common colour blindnesses on black; the signs make them safe either way. A tinted value is built from these with `tint()`, never typed as a literal; a quieter shade uses `QUIET`.

Two series in one chart differ by more than colour: by position and fill (new drawn solid on the left, drift as an outline on the right), or by character (accepted `█`, upheld `▆`, rejected `▓`, waived `▒`, still open `░`).

## Lines

Four styles, each full or low. Full is for what is picked, focused or narrowed now; low is the resting state. Every frame and rule takes the style of its job (`BORDERS`):

| Style | Full | Low |
|---|---|---|
| single solid | the focused panel | a panel or a field at rest |
| double solid | an opened detail (a check, a branch) | a dialog, the page's frame |
| single dotted | a tooltip and its leader, a filter that is set | rules inside a panel: rows, gridlines, the key line |
| double dotted | a panel narrowed by a filter | an empty or partial state |

Dotted lines are round dots 7 px apart; double lines are two lines 6 px apart. A CSS border cannot space its dots, so frames are drawn as shapes by `frame(kind, level)`, put first in the element they frame.

A panel shown full screen keeps the style of its job (at rest, focused, narrowed, an opened detail, empty): full screen changes its size, not what it is. Its control says that it is full screen.

## Layout

- **The unit is the character cell.** Spacing inside a panel is in whole cells (`ch`) and rows.
- **Panels** sit in a grid with 18 to 22 px between them. A panel's title says what it is, then the question it answers: `distance to the target  is belidor getting closer?`.
- **The grid rule.** A view is one grid that fills at least the room under the header and above the key line; its rows share what room is left. Every panel fills its cell, to the cell's edges, so the panels of a row are equally tall and no cell is left empty: a panel alone in a row of two columns spans both. A panel is never taller than that room. What is inside uses the room: a chart grows with its panel and keeps its text at the page's type sizes, so more room gives more plot area, not bigger letters; a table or list shorter than its panel stays at the top, and one longer scrolls inside the panel, its header row in view; an empty or partial state is centred in its frame. Print sets the rule aside: panels take their own height.
- **The full-screen rule.** Every panel in a view, an opened detail too, can be shown alone, filling the room under the header: the views, the filters and the key line stay, and its content lays itself out again for the room. A panel alone on its page (nothing yet, another version, a dialog) has no control. The control is a text button set into the frame's top edge, right after the title: ` f full ` in the grid, ` f grid ` when full screen, the `f` in `accent` like a key in the key line, the rest `muted`, `ink` on hover; it is a real button, reached by `tab`, with `aria-pressed` and a label that says what it does (`show <panel> full screen`, `put <panel> back`). Full screen is state in the address, so Back, a refresh and a link keep it. The filters and picks work in it; a pick that moves to another view, a change of view, or a pick that opens a detail beside its list (a check, a branch) leaves it, so what was picked shows. A link to a panel the view does not hold opens the grid, and the address drops it. Print ignores it.
- **Sizes:** a laptop is 1440 × 800, a wide screen 2560 × 1300. The page's first answers are above the fold on a laptop. Below 1,100 px a page stacks into one column and stays usable; phones are not designed for.
- **Sticky** header with the views and the filters, and a sticky key line.

## Charts

- **One message per chart**, said in its caption. A chart answers one question.
- **Labels on the marks**, not in a legend, when there is room. Gridlines are dotted and low.
- **Exact values on hover and on focus**: every mark is reachable by keyboard and shows its tooltip.
- **A text alternative**: an `aria-label` sentence on the chart, and a table with its numbers for a screen reader. A small trend in a table says its first and last values in words.
- **The scale says the truth.** A line's scale starts at zero unless its lowest value sits in the top three quarters; then it starts at a round number below it, so a small change shows.
- **The shapes are tested functions.** What a chart draws is worked out by plain functions (`REPORT_CHARTS` in `src/findings-counts.ts`) tested on small data; the page's code only draws what they return. No chart library.

## Interaction

- **The address owns the view, the filters, the picks and full screen**: a refresh, the back button or a shared link brings them back.
- **Keys, shown in the key line**: `1`–`4` views, `/` the filters, `tab` the next panel, `j` `k` or the arrows to move within a panel, `⏎` to open, `f` to show the focused panel full screen and put it back (with no panel focused, the one full screen, else the view's first), `esc` to go back a level in the view showing (it first leaves full screen; once nothing is open there, it clears the filters), `?` for the words. `f` is left out of the key line on a page with no panel that can go full screen.
- **Print** lays every view out one after another. Keys never fire while typing in a field. Every key has a mouse equivalent.
- **Text from the data goes in as text**, never as markup.

## Words

- Plain words, short sentences. A term zita uses (baseline, entry, drift, overruled) is underlined with dots where it appears: its definition shows on hover and on focus, and in "how to read this".
- A number says what it counts: "23,677 entries left", "9 of 14 overruled".
- An empty state says what is missing, why, and what makes it appear.

## States

Every page designs these, with the empty-state frame (double dotted, low) unless noted:

- nothing yet: no data at all;
- part of the data only (here: a baseline and no log, or a log and no baseline);
- made outside a repo, or about another repo than the one the data was read in;
- one point only, so no line yet;
- a filter that matches nothing (double dotted, full), naming the filters and the key that clears them;
- lines that lack a field (no branch, no developer), grouped last, never dropped;
- a value the data marks as invalid, shown as a gap with its reason;
- data of another version than the page reads.
