import { hush } from "@/lib/still"

function syncSceneThemes(dark: boolean, duration = 0) {
  if (!document.querySelector("canvas.pond, canvas.realm")) return
  void import("@/lib/pond").then(({ setPondTheme }) => setPondTheme(dark, duration))
  void import("@/lib/realm").then(({ setRealmTheme }) => setRealmTheme(dark, duration))
}

/**
 * The page's palette, and how it changes: the page switches at once under a
 * snapshot of how it looked, and the snapshot fades away over FADE -- opacity
 * only, on the compositor (`.palette-swap`, index.css) -- while a few rings
 * spread on the water from the toggle.
 *
 * Measured against blending the colour tokens themselves (registered with
 * `@property`, see index.css), which restyles the whole page on every frame:
 * on a laptop with a discrete GPU the blend ran at 97-106 fps against 155 for
 * the snapshot, whose one longer frame comes before anything moves; on a phone
 * the blend ran at about 8 fps. The blend remains where view transitions do not
 * exist; there the pond cross-fades over the same time and ease (lib/pond.ts).
 *
 * With reduced motion it switches at once.
 */

const root = () => document.documentElement
let reduced: MediaQueryList | null = null
const motionReduced = () => (reduced ??= matchMedia("(prefers-reduced-motion: reduce)"))

/** How long the blend takes; index.css's `.palette-fade` matches it. */
export const FADE = 560

/**
 * How long a lazily loaded scene takes to appear. The first pond or realm the
 * page paints is new to the eye, not a change between two known states, so it
 * surfaces from fully transparent on the page swap's own ease: a clean fade in
 * rather than a faint ghost that lingers. The cross-fade between scenes keeps FADE.
 */
export const SCENE_ENTER_MS = 600
/** The starting opacity of that entrance, and its ease: the curve and page swap's settle. */
export const SCENE_ENTER_FROM = 0
export const SCENE_ENTER_EASE = "cubic-bezier(0.16, 1, 0.3, 1)"

type Point = { x: number; y: number }

let fading: ReturnType<typeof setTimeout> | undefined
let paletteSwapSeq = 0


/** Switches `toggle` in at once, everything held still. */
function atOnce(toggle: () => void) {
  clearTimeout(fading)
  root().classList.remove("palette-fade")
  const hold = document.createElement("style")
  hold.textContent = "*,*::before,*::after{transition:none!important}"
  document.head.append(hold)
  toggle()
  void document.body.offsetWidth
  hold.remove()
}

/**
 * The snapshot way: `toggle` applied at once inside a view transition, so the
 * old page fades out over the new one. False where it does not apply, and the
 * caller blends instead.
 */
function crossFade(toggle: () => void): boolean {
  if (typeof document.startViewTransition !== "function") return false
  const seq = ++paletteSwapSeq
  root().classList.add("palette-swap")
  const swap = document.startViewTransition(() => atOnce(toggle))
  void swap.ready.catch(() => {})
  void swap.updateCallbackDone.catch(() => {})
  void swap.finished.catch(() => {}).finally(() => {
    if (seq === paletteSwapSeq) root().classList.remove("palette-swap")
  })
  return true
}

/** Switches the palette: blended over FADE when `animate`, otherwise at once. */
export function applyPalette(dark: boolean, animate = false) {
  const html = root()
  // Already there (the page following a change it has just made): nothing to do.
  if (html.classList.contains("dark") === dark) {
    html.dataset.themeResolved = dark ? "dark" : "light"
    return
  }
  const blend = animate && !motionReduced().matches
  const toggle = () => {
    html.classList.toggle("dark", dark)
    html.dataset.themeResolved = dark ? "dark" : "light"
  }
  // The snapshot fades on its own; the scenes then switch at once beneath it.
  if (blend && crossFade(toggle)) {
    syncSceneThemes(dark)
    return
  }
  syncSceneThemes(dark, blend ? FADE : 0)
  if (!blend) {
    // At once: every transition held, so nothing fades on its own.
    atOnce(toggle)
    return
  }
  // The root's transition carries the tokens (index.css, `.palette-fade`).
  root().classList.add("palette-fade")
  root().classList.toggle("dark", dark)
  clearTimeout(fading)
  fading = setTimeout(() => root().classList.remove("palette-fade"), FADE + 80)
}

/**
 * Puts the page in a scene's own palette -- the pond's warm paper and ink, or
 * the realm's grey-green (the root's `wraith` class, index.css) -- blended over
 * FADE when `animate`, as a change of light and dark is.
 */
export function applyScene(wraith: boolean, animate = false) {
  if (root().classList.contains("wraith") === wraith) return
  if (!animate || motionReduced().matches) {
    root().classList.toggle("wraith", wraith)
    return
  }
  hush(FADE + 80)
  if (crossFade(() => root().classList.toggle("wraith", wraith))) return
  root().classList.add("palette-fade")
  root().classList.toggle("wraith", wraith)
  clearTimeout(fading)
  fading = setTimeout(() => root().classList.remove("palette-fade"), FADE + 80)
}

/**
 * Changes the palette with a blend. `update` brings the rest of the page into
 * the new state -- the toggle's own icon among it. Live figures that arrive
 * meanwhile wait until the blend is done, so no long frame lands in it.
 */
export function transitionPalette(dark: boolean, at: Point | undefined, update: () => void) {
  hush(FADE + 80)
  // The blend first: the page then re-renders into a palette already on its way.
  applyPalette(dark, true)
  update()
  if (at && !motionReduced().matches) {
    void import("@/lib/pond").then(({ stir }) => stir(at))
  }
}
