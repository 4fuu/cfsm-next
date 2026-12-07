# Design — cfsm-next

## The theme is the design

The frontend is the Glyphscape theme (`字景`), ported. The user chose this theme because
it looks good, and asked that it be kept rather than reinterpreted. So:

- **The port works in place inside `src/render/glyphscape/`**, the theme's own source tree
  (upstream commit `4faaf79`, MIT). The pristine copy is git commit `463718b`, so any
  file can be compared with the original.
- **Each area owns specific files**; `docs/CONTRACT.md` lists them under "Frontend port
  ownership". Never edit another area's files, and never run a formatter or a rename
  across the tree.
- **Do not restyle.** A change that alters how a screen looks needs a reason the user
  would agree with, and is reported before it is made. Fixing a defect is allowed;
  replacing a design choice is not.
- **Do not shrink the code to save lines.** The user lifted the code cap for the
  frontend. Fidelity to the theme comes first.

## What the port may change

Only what the new backend and the platform require:

- **Data layer**: the theme's `lib/api.ts`, `lib/cfsmApi.ts`, `lib/cfsmWs.ts`,
  `lib/cfsmAdapter.ts`, `lib/cfsmConfig.ts` and `lib/cfsmHttp.ts` are rewritten or adapted
  to the shapes in `src/shared/types.ts` and to the Hub's WebSocket frames. Components
  keep receiving the `Node` type they already expect.
- **Rendering**: the page is rendered on the server with the data in the first response.
  A small bootstrap patches live values over that HTML, and the globe mounts as an
  independent island after first paint. The full application hydrates after idle time
  (at most six seconds) or the first pointer/keyboard interaction. Scenes and other
  interaction-only code remain deferred. The theme's browser-only code moves into
  effects.
- **Runtime**: Preact with `preact/compat` in place of React, so the theme's JSX and hooks
  run unchanged at a fraction of the size. If a piece of the theme depends on React
  behaviour that `preact/compat` cannot provide, that piece may use React, and the port
  reports it.
- **Styling**: Tailwind CSS v4, the theme's own classes and `index.css` tokens. No second
  design system, no rewritten CSS.

## Rules the theme does not already settle

These are the taste-skill-derived rules that survive the change of direction. They apply
to gaps, not to anything the theme already decides.

- **No sideways scroll** at any width from 320 to 1440, on every page and state.
- **Every control outside running text is at least 44px tall on a phone.**
- **Keyboard and focus**: a skip link, a visible focus ring on every control, labels on
  every field, alt text on pictures, headings one level at a time.
- **Motion**: `prefers-reduced-motion` stops the scenes and every transition; anything
  that moves for more than 5 seconds has a pause control.
- **No caption or explanatory text under a chart or a visual.**
- **Live data updates in place**: numbers change with fixed widths, charts redraw in
  place, nothing reflows when a tick arrives.
- **Type**: English prose is set in the bundled Geist Sans; figures, code and the pond
  stay in Geist Mono. Both faces ship subset to Latin, and the Latin face is preloaded
  and fetched only for documents that are not Chinese, so English never falls through
  to a system or emoji font, whose space glyph can be several times wider.
- **Every state looks finished**: live, one node offline, empty fleet, private-site
  login, wrong password, session expired, error.

## The admin console

The user asked that the theme's look cover the settings backend too. The admin console is
built from the theme's own tokens and components, so it reads as the same product as the
dashboard. It is denser than the dashboard; density comes from the theme's spacing scale.

- Same header, same content column, same card recipe, same button pair, same focus ring.
- A left navigation rail at ≥1024 and a horizontal, scrollable section list on a phone.
- **A settings page is a tablist of views and one save.** Each view is a few titled
  groups, and a group is a card whose rows are divided by hairlines. A tab that holds an
  unsaved change carries a dot, and the save bar, pinned to the bottom of the window,
  counts them. The console sends only the settings that changed, so a save cannot
  overwrite a field nobody touched or clear a secret nobody entered.
- **A control suits its value**: a switch for what is on or off, a segmented control for
  two to five choices, a select for more, a number field with its unit inside the box, a
  masked field with a show button for a secret, chips for a set, a form per item for a list
  of rules. Nothing that is on or off is a dropdown, and nothing with a fixed set of
  choices is free text.
- **A setting that depends on another appears or goes quiet with it**: the Turnstile keys
  with Turnstile, a webhook's fields with the webhook, the latency options with latency.
- **A row is its name and help on the left and its control on the right from `sm` up**,
  and stacks on a phone; a long control (a text area) sits under its name at every width.
  Every control is 44px tall on a phone and 40px from `sm` up.
- **Leaving with unsaved changes asks first**, and a failed save opens the view that holds
  the field the error belongs to and puts the cursor on it.
- Tables: 48px rows, numbers right-aligned, actions in the last column and reachable by
  keyboard; on a phone a row becomes a card.
- **States that must look finished**: login, wrong password, session expired, forbidden,
  server list with servers, server list empty, add server, edit server, a field
  validation error, settings saved, save failed, unsaved changes, the discard
  confirmation, notification test sent, notification test failed, destructive
  confirmation.

## 8. Performance budget

The user asked for the fastest page that still looks like the theme. First paint carries
the data; the runtime loads after it.

| Metric | Limit |
|---|---|
| Requests before first paint of real data | 1 (the HTML) |
| Transfer for the dashboard, compressed | ≤ 90 KB |
| JS for the dashboard, compressed | ≤ 50 KB |
| CSS, compressed | ≤ 15 KB |
| Font files | ≤ 2, subset to Latin, ≤ 40 KB total |
| Layout shift | < 0.05 |
| Long tasks on load | ≤ 2 |

If a faithful port cannot meet a row, the port reports the number it reached and why.
Bytes are the target to push on; the look is not negotiable.

## 9. What the frontend must not do

- No fetch before first paint: the HTML already contains the data.
- No polling. Live updates arrive over the one WebSocket; when it is down, the page
  reconnects with backoff and shows the last known state with its age.
- No inline event handler attributes; listeners are attached in the island scripts.
- No second design system beside the theme's.
