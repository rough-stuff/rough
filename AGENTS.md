# AGENTS.md — Rough.js v5 Repository Guide

## Commands

- `npm run build` — compile TypeScript declarations (`bin/`) + Rollup ESM/CJS/IIFE bundles (`bundled/`)
- `npm run typecheck` — strict TypeScript check (`tsc --noEmit`)
- `npm run lint` — ESLint 9 flat config over `src/` and `tests/`
- `npm test` — Vitest unit, property-invariant, and golden SVG geometry snapshot tests
- `npm run test:visual` — Playwright headless Canvas-vs-SVG visual parity suite (optional `playwright` devDep)
- `npm run bench` — Vitest/tinybench v4.6.6 vs. v5 CPU benchmarks & v5 feature benchmarks
- `npm run bench:memory` — `node --expose-gc` heap retention & transient allocation comparison
- `npm run bench:browser` — headless Playwright runner for `benchmarks/browser.html`
- `npm run demo` — build & launch interactive vanilla HTML5 demos via Vite (`/demos/index.html`)

## Architectural Invariants

1. **Zero runtime dependencies**: `package.json` must have NO `dependencies` field. All geometry, SVG path parsing, scanline hatching, noise, and 3D extrusion live in `src/`.
2. **Unidirectional 4-stage pipeline**:
   `CanonicalShape` (`src/core/canonical.ts`) → optional `shadow3d` (`src/extrude/`) → `Filler` (`src/fillers/`) → `RenderStyle` (`src/styles/`) → immutable `Drawable` v5 (`DrawLayer[]` with `Uint8Array` ops + `Float64Array` coords).
3. **Immutable options & strict determinism**:
   - NEVER mutate PRNG state or cached data onto `Drawable.options`.
   - `seed: 0` is a valid deterministic seed; only `seed === undefined` generates a random seed.
   - Derive independent sub-streams via `prng.fork(salt)` so outline, fill, and shadow passes never interfere.
4. **Compact typed command buffers**:
   - `OpCode`: `0=MOVE(2)`, `1=LINE(2)`, `2=QUAD(4)`, `3=CUBIC(6)`, `4=CLOSE(0)`.
   - Use `OpBufferBuilder` so finalized layers hold zero slack bytes.
   - `mode: 'fill'` layers (solid fills, `marker` contours, filled dots) encode outer geometry directly (zero stroke-width padding in `getBounds()`).
5. **Exact `roughness: 0` semantics**:
   - `sketch` and `wobbly` MUST delegate to `normal` at `roughness <= 0`.
   - `marker` at `roughness === 0` emits a crisp, wobble-free variable-width filled contour.
6. **Angle & fill-rule conventions**:
   - `fillOptions.angle` uses standard mathematical orientation: `0°` horizontal, `90°` vertical (matching `shadow3d.angle = 90`), `-41°` bottom-left-to-top-right `/`.
   - Default `fillRule` is `'nonzero'`; every filler, scanline, occlusion clipper, and renderer must faithfully honor both `'nonzero'` and `'evenodd'`.
7. **Benchmark baseline**: Do not modify `benchmarks/baselines/rough-v4.6.6.esm.js`; it is the frozen v4.6.6 comparison bundle (excluded from npm publish via `package.json` `files`).
8. **Code style**: Strict TypeScript (`noUncheckedIndexedAccess: true`), `.js` extensions on all relative imports inside `src/`, 2-space indent, single quotes, semicolons, trailing commas. Demos in `demos/` must remain zero-framework vanilla HTML5 + ES modules.
