# Rough.js v5

Create graphics in HTML5 Canvas, SVG, or headless SSR with a hand-drawn, sketchy, inked, or wobbly comic aesthetic — with **zero runtime dependencies**.

## Highlights in v5

- **Zero runtime dependencies** — unified internal SVG path parser, analytical scanline sweeper, Bezier flattener, and exact bounding-box engine.
- **4 built-in pluggable rendering styles** — `'sketch'` (default), `'normal'`, `'marker'` (pressure-sensitive variable-width inked contours), and `'wobbly'` (xkcd-inspired wavy lines). Mix outline and fill styles independently via `style` and `fillRenderStyle`.
- **7 built-in pluggable fillers** — `'hachure'` (default), `'solid'`, `'cross-hatch'`, `'zigzag'`, `'serpentine'`, `'dots'`, and `'dashed'`, with full `'nonzero'` (default) and `'evenodd'` winding-rule support.
- **3D shadow / extrusion (`shadow3d`)** — closed-shape oblique extrusion with analytical curve silhouette splitting, foreshortened curved wall shading, and concave/hole self-occlusion.
- **Exact utilities** — analytical `getBounds()`, `hitTest()`, headless SSR `toSVGString()`, and lossless JSON `serializeDrawable()` / `deserializeDrawable()`.
- **Drop-in `CanvasRenderingContext2D` adapter** — swap a single line (`rough.context2d(ctx)`) to make existing Canvas2D code hand-drawn (`roughjs/context2d`).
- **Peak performance & tiny memory footprint** — flat `Uint8Array` + `Float64Array` command buffers (`Drawable` v5) and 2nd-draw lazy `Path2D` caching (~19× lower heap on dense hachured shapes, 2–11× faster fills and maps vs. v4.6.6).

## Install

```bash
npm install roughjs
```

## Quick Start

### Canvas 2D

```ts
import rough from 'roughjs';

const rc = rough.canvas(document.getElementById('canvas') as HTMLCanvasElement);

rc.rectangle(20, 20, 140, 90, {
  style: 'sketch',
  fill: '#f97316',
  fillStyle: 'hachure',
  roughness: 1.2,
  seed: 42,
});

// Mix marker outline with serpentine fill and a 3D extruded shadow
rc.arc(280, 90, 160, 110, 0.2, 4.4, true, {
  style: 'marker',
  fillRenderStyle: 'sketch',
  strokeWidth: 3.5,
  fill: '#fef3c7',
  fillStyle: 'solid',
  shadow3d: { depth: 24, angle: 90, curvedShading: true },
});
```

### SVG & Headless SSR (`toSVGString`)

```ts
import rough, { toSVGString, getBounds } from 'roughjs';

// Browser SVG DOM
const rs = rough.svg(document.getElementById('svg') as SVGSVGElement);
svg.appendChild(rs.circle(100, 100, 120, { style: 'wobbly', fill: '#3b82f6', fillStyle: 'zigzag' }));

// Node / Workers / SSR (zero DOM required)
const gen = rough.generator();
const drawable = gen.roundRect(10, 10, 160, 100, 16, { style: 'marker', fill: '#10b981', seed: 7 });
const bounds = getBounds(drawable);
const svgMarkup = toSVGString(drawable, { width: 200, height: 140, precision: 2 });
```

### Drop-in `CanvasRenderingContext2D` (`roughjs/context2d`)

```ts
import { createRoughContext2D } from 'roughjs/context2d';
// or: import rough from 'roughjs'; const ctx = rough.context2d(nativeCtx, opts);

const nativeCtx = canvas.getContext('2d')!;
const ctx = createRoughContext2D(nativeCtx, {
  style: 'sketch',
  fillStyle: 'hachure',
  roughness: 1,
  seed: 42,
});

// Call ctx.resetFrameSeed() at the start of each animation frame to prevent line boil!
ctx.fillStyle = '#3b82f6';
ctx.fillRect(20, 20, 120, 80);
ctx.strokeRect(20, 20, 120, 80);
```

## Primitives

- `line(x1, y1, x2, y2, options?)`
- `rectangle(x, y, width, height, options?)`
- `roundRect(x, y, width, height, radii, options?)`
- `ellipse(cx, cy, width, height, options?)`
- `circle(cx, cy, diameter, options?)`
- `linearPath(points, options?)`
- `polygon(points, options?)`
- `arc(cx, cy, width, height, start, stop, closed?, options?)`
- `curve(points | points[], options?)`
- `path(d, options?)`

## Core Options (`RoughOptions`)

| Option | Default | Description |
| :--- | :--- | :--- |
| `roughness` | `1` | Hand-drawn intensity (`0` = exact native for `sketch`/`wobbly`; crisp wobble-free variable-width for `marker`). |
| `seed` | random | Deterministic 32-bit seed (`0` is a valid deterministic seed). |
| `style` | `'sketch'` | Outline style: `'sketch' \| 'normal' \| 'marker' \| 'wobbly'` or custom `RenderStyle`. |
| `fillRenderStyle` | `style` | Rendering style used to stroke/fill pattern primitives. |
| `stroke` / `strokeWidth` | `'#000'` / `1` | Outline paint (`string \| CanvasGradient \| CanvasPattern \| 'none'`) and width. |
| `strokeDash` / `strokeDashOffset` | — | Dash array and offset for outlines (also supported by `marker`). |
| `fill` / `fillStyle` | — / `'hachure'` | Fill paint and pattern: `'hachure' \| 'solid' \| 'cross-hatch' \| 'zigzag' \| 'serpentine' \| 'dots' \| 'dashed'` or custom `Filler`. |
| `fillWeight` / `fillRule` | `strokeWidth / 2` / `'nonzero'` | Pattern stroke weight and polygon winding rule (`'nonzero' \| 'evenodd'`). |
| `fillOptions` | `{ angle: -41, gap: strokeWidth * 4 }` | Pattern-specific options (`angle`, `gap`, `crossAngle`, `dashLength`, `dashGap`, `dotRadius`). |
| `styleOptions` | `{}` | Style-specific options (`strokes`, `bowing`, `thinning`, `taperStart`, `taperEnd`, `wavelength`). |
| `shadow3d` | — | Closed-shape 3D extrusion `{ depth, angle?, fill?, fillStyle?, fillWeight?, fillOptions?, stroke?, strokeWidth?, curvedShading? }`. |
| `closeShape` / `preserveVertices` | `false` / `false` | Clean periodic closure on sketch ellipses; exact endpoint pinning for connected diagrams/maps. |
| `simplification` / `precision` | — | Optional pixel RDP tolerance for dense SVG paths; decimal precision for SVG output. |

## Subpath Exports

- `roughjs` — full library (all 4 styles, all 7 fillers, `shadow3d`, `RoughContext2D`, utilities)
- `roughjs/core` — lean core (`normal` + `sketch` + `solid` + plugin registries)
- `roughjs/context2d` — `RoughContext2D`, `RoughPath2D`, `createRoughContext2D`
- `roughjs/migrate` — `migrateV4Drawable()`, `migrateV4Options()`

## Migrating from v4

```ts
import { migrateV4Options, migrateV4Drawable } from 'roughjs/migrate';

const v5Options = migrateV4Options({ bowing: 2, hachureGap: 6, disableMultiStroke: true });
const v5Drawable = migrateV4Drawable(savedV4Drawable);
```

## Development, Demos & Benchmarks

```bash
npm run demo          # Build and launch interactive vanilla HTML5 demos via Vite
npm test              # Run unit + seeded golden SVG snapshot tests
npm run bench         # Run v4.6.6 vs. v5 CPU & v5 feature benchmarks
npm run bench:memory  # Run v4.6.6 vs. v5 retained heap & GC comparison
npm run build         # Compile TypeScript declarations & Rollup ESM/CJS/IIFE bundles
npm run lint          # Lint src/ and tests/ with ESLint 9
```

## Documentation for Coding Agents

- [llms.txt](./llms.txt) — concise documentation index
- [docs/llms-full.md](./docs/llms-full.md) — full token-efficient API reference & recipes
- [skills/roughjs/SKILL.md](./skills/roughjs/SKILL.md) — portable Agent Skill with v5 idioms & v4→v5 migration rules
- [AGENTS.md](./AGENTS.md) — contributor instructions for agents working in this repo
