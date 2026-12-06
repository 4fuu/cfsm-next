# Vendored: cfsm-theme-glyphscape

This directory is the source of https://github.com/Sa3ura/cfsm-theme-glyphscape at commit
`4faaf79b5aa7f2a651f17c3c0dcade60647fb133`, copied unchanged so the frontend can port the
theme's own code and look instead of reinterpreting it. The upstream notices below are
kept as they were. Do not edit files here to fix things; change the port under
`src/render/`, and keep this copy as the reference the port is checked against.

# 第三方内容

| 内容 | 位置 | 许可 |
|---|---|---|
| [monitor-theme-default](https://github.com/monitor-probe/monitor-theme-default)，本主题的基础 | `src/` | MIT © 2026 stqfdyr |
| [ascii-pond](https://github.com/stqfdyr/ascii-pond)，原样内置 | `src/vendor/ascii-pond/` | MIT © 2026 stqfdyr |
| [ascii-ghost](https://github.com/Ethan2258/ascii-ghost)，原样内置 | `src/vendor/ascii-ghost/` | MIT © 2026 Ethan2258 |
| [monitor-probe/themes](https://github.com/monitor-probe/themes) 的预览用假 hub，仅本地演示用，不进产物 | `scripts/dev-hub.js` | MIT © 2026 stqfdyr |
| Natural Earth 1:110m 陆地（经 world-atlas，ISC） | `src/lib/land.ts` | 公有领域 |
| Geist Mono 字体（经 @fontsource-variable/geist-mono） | 产物 `assets/`，许可见 `GEIST-MONO-LICENSE.txt` | SIL OFL 1.1 |
| lucide、React、recharts、Radix UI、Tailwind CSS、clsx、tailwind-merge | 打包进脚本 | ISC / MIT |
| class-variance-authority | 打包进脚本 | Apache-2.0 |

配色参考了 [akanotanin](https://github.com/akanotanin) 的 rakugaki 主题的思路（纸色、墨色、赤陶色，海蓝与沙色的地球），未使用其代码。

国旗与系统图标在运行时读取 CF-Server-Monitor 自带的 `/flags/` 与 `/os-icons/`，不随主题分发；系统图标的关键字对照表照搬自其 `src/frontend/utils/osIcon.js`。

汇率在访客浏览器里运行时获取，来自 [ExchangeRate-API](https://www.exchangerate-api.com) 的 open.er-api.com、[Frankfurter](https://frankfurter.dev)（欧洲央行参考汇率）与 [fawazahmed0/exchange-api](https://github.com/fawazahmed0/exchange-api)（CC0），不随主题分发。
