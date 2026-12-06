import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "@fontsource-variable/geist-mono/wght.css"

import App from "./App.tsx"
import "./index.css"
import { getInitialInjectedLogo } from "./lib/siteLogo.ts"

getInitialInjectedLogo()

// Apply initial palette & scene class synchronously before first paint (CSP-safe replacement for external boot.js)
;(function bootstrapPalette() {
  try {
    const root = document.documentElement
    const theme = localStorage.getItem("theme")
    const siteMode = localStorage.getItem("glyphscape:mode")
    const sysDark = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches
    const dark = theme ? theme === "dark" : siteMode === "dark" || (siteMode !== "light" && sysDark)
    if (dark) root.classList.add("dark")

    const pondOff = localStorage.getItem("glyphscape:pond") === "off"
    const pickedScene = localStorage.getItem("glyphscape:scene")
    const siteScene = localStorage.getItem("glyphscape:scene-site")
    const scene = pickedScene === "pond" || pickedScene === "wraith" ? pickedScene : siteScene
    if (!pondOff && scene === "wraith") root.classList.add("wraith")
  } catch {
    // ignore restricted storage
  }
})()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
