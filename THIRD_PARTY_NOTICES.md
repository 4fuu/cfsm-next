# Third-party notices

## Glyphscape theme and land mask

The paper-and-ink palette, dot-matrix globe approach, and header-scene direction are adapted from [cfsm-theme-glyphscape](https://github.com/Sa3ura/cfsm-theme-glyphscape), MIT, © 2026 stqfdyr and Ethan2258. The Natural Earth 1:110m land mask in `src/render/land.ts` is public-domain data via that project's generated mask.

MIT License

Copyright (c) 2026 stqfdyr and Ethan2258

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## ASCII pond and ghost realm

The lazily loaded koi-pond and ghost-realm scenes use the vendored canvas engines from [ascii-pond](https://github.com/stqfdyr/ascii-pond), MIT, © 2026 stqfdyr, and [ascii-ghost](https://github.com/Ethan2258/ascii-ghost), MIT, © 2026 Ethan2258. `src/render/vendor/ascii-pond/` contains `pond.js`, `koi.js`, and `util.js` from commit `b52e6e45a36247c1b6afa87859b1b87c6d596217`; `pond.js` retains the upstream theme's marked frame-rate, pixel-density, measurement, and visibility patches. `src/render/vendor/ascii-ghost/` contains `scene.js`, `wraith.js`, and `util.js` from commit `1d3217dac590bd0e02ee48d3f29aee6ef0e9133f`, unmodified. Each directory retains its upstream `LICENSE` and provenance `README.md`; the local `.d.ts` files provide types only.

## Geist Mono

`public/fonts/geist-mono-latin.woff2` is the Latin subset of Geist Mono Variable from [Fontsource](https://fontsource.org/fonts/geist-mono), licensed under the SIL Open Font License 1.1. The full license is included at `public/fonts/OFL.txt`.
