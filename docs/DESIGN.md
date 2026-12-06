# Design rules — cfsm-next

Derived from [taste-skill](https://github.com/leonxlnx/taste-skill) (`tasteskill 2.5.1`,
`skills/taste-skill/SKILL.md`, `references/layout-v4.md`, `references/system.md`,
`references/perf.md`), adapted to a status dashboard: the product is the live data, so
the "hero" is the overview, not a marketing claim.

The baseline screenshots of the current site are in `.amp/in/artifacts/baseline/` of the
coordinating thread's workspace (reproduced in `docs/screenshots/before-*.png`). They
show the problems this document exists to fix: the pond scene bleeds behind the summary
numbers and the chart, the globe floats off the right edge with no relation to the grid,
the node grid is four cards wide with a fifth card alone on a second row, and the detail
page mixes two summary tables and five charts with no hierarchy.

## 1. One system

- **One spacing scale**: 4, 8, 12, 16, 24, 32, 48, 64. Every margin, gap, and padding is
  a multiple. No arbitrary `13px`, no `gap: 1.1rem`.
- **One radius family**: cards `--r-lg`, controls `--r-md`, pills `--r-sm`. Nothing else.
- **One hairline**: `1px solid var(--border)` on cards and row separators. No shadows as
  separators, no double borders, no inset colored boxes.
- **One button style pair**: a filled primary and a quiet secondary. No third.
- **One card recipe**: same padding, same radius, same border, same title size. Every card
  on the page is the same family.
- **Type scale** (desktop / phone): page title 28/24, section heading 20/18, card title
  16/16, body 16/15, label 13/13. Body text is never below 15px; labels never below 13px.
  Tabular numerals for every number (`font-variant-numeric: tabular-nums`).
- **One link look**, one focus ring (`2px` in `--ring`, offset `2px`), visible on keyboard
  focus everywhere.

## 2. Edges and grid

- **One content column**: `--gut` 48px at ≥1024, 24px below. The header, every section,
  and the footer start and end on the same two lines. Nothing floats outside them.
- **A 12-column grid, 24px gap (12px on phone).** Every block starts on a column and
  ends on a column. No block spans a fractional column.
- **No sideways scroll** at any width down to 320px.
- **Cards in a grid are equal height** within a row, and the last row is either full or
  deliberately left-aligned on the grid; a single orphan card on its own row is a fault
  unless the grid is 1-column.
- **Numbers right-align or decimal-align** within a column; labels left-align.

## 3. Hierarchy

- **One primary thing per screen.** On the dashboard it is the fleet summary (online
  count, aggregate throughput). On the detail page it is the node's current state.
- **Three levels at most**: page title → section heading → card title. No fourth.
- **Decorations never sit under text.** The pond/ghost scene is a background layer with
  its own region; text never overlaps it. If the scene cannot be confined to a region, it
  is turned off by default.
- **Secondary metrics do not compete**: muted color, smaller size, fixed positions. A
  reader scanning the page should find the primary numbers first without reading labels.
- **Density is bounded**: at most 4 data points per card row and 6 rows per card in the
  grid view. Everything else belongs on the detail page.

## 4. Sections and rhythm

- **Vertical rhythm**: 32px between cards in a group, 48px between groups, 64px between
  sections. No other values.
- **A section's heading is its first element**, top-aligned, never centered.
- **No strip sections**: a row of stats under 120px tall merges into the section above.
- **The header is fixed, 56px, and nothing else is fixed or sticky.**
- **No scroll-linked motion**, no fade-in on scroll, no parallax. The overview is usable
  the instant it paints.

## 5. Color

Keep Glyphscape's paper-and-ink palette; it is the theme's identity. Do not introduce a
second accent.

- Light: page `#f5f4f1`, card `#fdfcfa`, ink `#262523`, muted `#68635c`, hairline
  `rgb(38 37 35 / 11%)`, accent terracotta `#b84a32`, warn `#8a5f14`, online `#5f8a52`,
  offline `#8f8a83`.
- Dark: page `#1a1917`, card `#232120`, ink `#f2ece5`, muted `#a8a198`, hairline
  `rgb(255 247 240 / 10%)`, accent `#e58a6c`, warn `#dcb062`, online `#8db57c`,
  offline `#7d776f`.
- Chart series: `--chart-1..5` from the theme (`#4f7ea6`, `#c8623f`, `#a8841a`,
  `#6b8f5e`, `#8a74b0`; dark variants in the theme CSS). Every series is also
  distinguished by dash pattern or direct label, never by color alone.
- The interface is 90–95% neutral. Accent is for the primary action, focus, and "needs
  attention" only. Never violet.
- Text contrast: body ≥ 7:1, labels ≥ 4.5:1. Status is never conveyed by color alone;
  the word or an icon accompanies it.

## 6. Motion

- **Quiet micro-interactions only**: a linked card lifts 2px on hover; buttons step on
  hover and press on click; underlines draw on links. Transitions 120–200ms, transform
  and opacity only.
- **Live data updates without layout shift**: numbers change in place with fixed widths;
  charts redraw in place. Nothing reflows when a tick arrives.
- **`prefers-reduced-motion`**: all motion stops, the pond scene renders one still frame.
- **The pond/ghost scene** is optional, default **off**, and when on it is confined to
  the header band's background at low contrast, with a pause control. It never runs
  behind data.

## 7. Every state, every width

- Check every page at 1440, 1024, 768, and 390 wide, and at 320 for overflow. Each page
  has these states, all of which must look finished: loading (server-rendered, so
  effectively none), live, offline node, empty fleet, private-site login, error.
- Every control outside running text is at least 44px tall on a phone.
- Every image and SVG has an explicit width and height; layout shift stays under 0.1.

## 7a. The admin console is the same system

The user asked that the theme and these rules cover the settings backend, not only the
public page. The admin console is held to every rule above, with no second look: the same
tokens, the same spacing scale, the same card recipe, the same button pair, the same focus
ring, the same 44px controls, the same edges at every width. It is a console, so it is
denser than the dashboard, but density comes from the same scale, never from new values.

- **Layout**: the same fixed 56px header and the same content column. A left navigation
  rail on the 12-column grid at ≥1024; a horizontal, scrollable section list on a phone.
- **Forms**: one column, labels above fields, a 40px field height, help text under the
  field, and an error message under the field it belongs to. A form's submit and cancel
  sit together at the form's end, never in a toolbar.
- **Tables**: one table recipe, 48px rows, numbers right-aligned, actions in the last
  column, and a row's actions reachable by keyboard. On a phone a row becomes a card
  using the card recipe.
- **States that must look finished**: login, login with a wrong password, session
  expired, forbidden, server list with servers, server list empty, add server, edit
  server, a validation error on a field, settings with a saved confirmation, a failed
  save, notification test sent, notification test failed, and a destructive confirmation.
- **Budget for `/admin`**: transfer ≤ 80 KB compressed, JS ≤ 25 KB compressed, CSS shared
  with the dashboard, one request before first paint, no framework, no polling.

## 8. Performance budget

The user set 100x as the target and asked for the limit of what is physically possible.
These are the limits for the current fleet of six servers, measured by
`scripts/bench/budget.mjs`. They are hard: a thread that cannot meet one reports the
number it reached and why, rather than relaxing the limit.

| Metric | Limit |
|---|---|
| Transfer for the dashboard, compressed | ≤ 30 KB |
| JS for the dashboard, compressed | ≤ 10 KB |
| CSS, compressed | ≤ 6 KB |
| Requests before first paint of real data | 1 (the HTML; nothing else may block it) |
| Font files | ≤ 1 |
| Font bytes, compressed | ≤ 10 KB |
| Layout shift | < 0.01 |
| Long tasks on load | 0 |

What the limit means, so nobody chases a number that physics forbids:

- **First paint and time to data** are bounded by one network round trip to the edge.
  The page's own work must fit inside that: no render-blocking request, no script
  execution before the data is on screen. An edge-cached page can approach the round
  trip; it cannot beat it.
- **Bytes** have no such floor. 245 KB today against 30 KB is the target; every kilobyte
  under it is a win and gets reported.
- **Reporting cost** is bounded by what must survive a restart: one checkpoint row per
  server per 10 minutes and one chunk row per server per hour or day. Nothing on the
  report path may touch D1.
- **Fonts**: the first paint may use the system monospace stack. A subset of Geist Mono
  is allowed only if it is at most 10 KB and never blocks the first paint
  (`font-display: swap`, preloaded).

## 9. What the frontend must not do

- No client-side framework runtime, no chart library, no CSS framework, no icon font.
- No fetch before first paint: the HTML already contains the data.
- No polling. Live updates arrive over the one WebSocket; when it is down, the page
  reconnects with backoff and shows the last known state with its age.
- No inline event handler attributes; event listeners are attached in the island scripts.
- No caption or explanatory text under a chart or a visual.
