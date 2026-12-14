# Rough.js v5 — Complete Implementation Plan

This plan details the architecture, algorithms, public APIs, file layout, phased execution sequence, and verification strategy for the next major release of Rough.js (**v5.0.0**), incorporating all research findings from [research-and-evaluation.md](./research-and-evaluation.md) and all confirmed design decisions.

> [!NOTE]
> **Key Design Commitments**
> - **Zero runtime dependencies** — replace `hachure-fill`, `path-data-parser`, `points-on-curve`, and `points-on-path` with optimized, type-safe internal modules.
> - **4 built-in pluggable rendering styles** — `'sketch'` (default), `'normal'`, `'marker'`, `'wobbly'`; `'marker'` at `roughness: 0` produces a crisp wobble-free variable-width marker stroke.
> - **7 built-in pluggable fillers** — `'hachure'` (default), `'solid'`, `'cross-hatch'`, `'zigzag'`, `'serpentine'`, `'dots'`, `'dashed'` (`'zigzag-line'` removed).
> - **Simplified options** — `roughness`-centric core options + optional nested `styleOptions`, `fillOptions`, and `shadow3d`; default `fillRule: 'nonzero'` (matching Canvas/SVG) with full `'evenodd'` support everywhere.
> - **3D extrusion (`shadow3d`)** — closed shapes only, defaulting to extrusion-aligned `'hachure'`, configurable to any fill style/color/render style.
> - **Peak-performance IR** — flat `Uint8Array` + `Float64Array` command buffers inside `DrawLayer`, lazy 2nd-draw `Path2D` promotion, JSON serialization & v4 migration helpers.
> - **Modern build, testing, benchmarks, vanilla demos, and coding-agent support** (`AGENTS.md`, `llms.txt`, `SKILL.md`).

---

## 1. Architecture & Directory Structure

### 1.1 Unidirectional 4-Stage Pipeline

```mermaid
flowchart TD
    In["Primitives / SVG Path / RoughContext2D"] --> S1["Stage 1: Canonical Geometry IR (src/core/canonical.ts)"]
    S1 -->|"Closed + shadow3d"| Ext["3D Extrusion Engine (src/extrude/shadow3d.ts)"]
    S1 -->|"Closed Region"| Fill["Stage 2: Pluggable Fillers (src/fillers/*)"]
    Ext -->|"Side-Wall Regions (with Top Exclusion)"| Fill
    Ext -->|"Rim + Silhouette + Crease Strokes"| StyleOut
    Fill -->|"FillPrimitive[]"| StyleFill["Stage 3a: Fill RenderStyle"]
    S1 -->|"Canonical Strokes"| StyleOut["Stage 3b: Outline RenderStyle"]
    StyleFill --> Buf["OpBufferBuilder -> DrawLayer (Uint8Array + Float64Array)"]
    StyleOut --> Buf
    Buf --> Drawable["Drawable v5"]
    Drawable --> RC["RoughCanvas (Lazy Path2D WeakMap)"]
    Drawable --> RS["RoughSVG + toSVGString()"]
    Drawable --> UT["getBounds() / hitTest() / serializeDrawable()"]
```

### 1.2 Target Repository Layout

```text
rough/
├── src/
│   ├── index.ts                      # Main entry: default rough factory + full named exports
│   ├── core.ts                       # Subpath export `roughjs/core` (lean core without optional extras)
│   ├── generator.ts                  # RoughGenerator orchestrating Stages 1 -> Extrude -> 2 -> 3
│   ├── core/
│   │   ├── types.ts                  # Public & internal types (RoughOptions, Drawable, DrawLayer, Plugins, Bounds)
│   │   ├── op-buffer.ts              # OpCode enum, OpBufferBuilder (typed array writer), layer iterators
│   │   ├── prng.ts                   # Mulberry32 PRNG + SplitMix32 seed hashing & stream derivation
│   │   ├── geometry.ts               # Vec2 math, Ramanujan perimeter, 2x3 AffineMatrix, cubic/quad eval & De Casteljau, Catmull-Rom
│   │   ├── path-parser.ts            # Fast O(N) single-pass SVG path scanner + absolutize + normalize (all SVG 1.1/2.0 commands & compact arc flags)
│   │   ├── flatten.ts                # Adaptive flatness subdivision (cubic/quad -> polyline) + iterative RDP simplification
│   │   ├── canonical.ts              # CanonicalShape IR (Line, Rect, Ellipse, Arc, Polyline, Curve, Path -> contours & open strokes)
│   │   ├── bounds.ts                 # Exact analytical Bezier bounding box (convex-hull early skip + stroke padding + role filters)
│   │   ├── serialize.ts              # serializeDrawable / deserializeDrawable + hitTest()
│   │   └── registry.ts               # Built-in + user-extensible RenderStyle & Filler registries
│   ├── fillers/
│   │   ├── scanline.ts               # Analytical float scanline engine (nonzero + evenodd, zero-mutation scratch buffer, exclusion mask)
│   │   ├── region.ts                 # FillRegion helper (lazy flattening, orientation normalization, scanline & monotone chains)
│   │   ├── monotone-chains.ts        # Shared span-chaining & interior continuity engine for zigzag & serpentine
│   │   ├── solid-filler.ts           # Solid region emitter (preserves analytical curves!)
│   │   ├── hachure-filler.ts         # Parallel hachure line generator
│   │   ├── cross-hatch-filler.ts     # Orthogonal/angled dual hachure generator
│   │   ├── zigzag-filler.ts          # Continuous diagonal back-and-forth shading filler
│   │   ├── serpentine-filler.ts      # Continuous boundary-connected boustrophedon filler
│   │   ├── dot-filler.ts             # Scanline-clipped hexagonal lattice + seeded jitter dot emitter
│   │   └── dashed-filler.ts          # Phase-aligned unit-vector dashed hachure generator
│   ├── styles/
│   │   ├── noise.ts                  # Seeded 1D smooth gradient/value noise (quintic fade + 2-octave)
│   │   ├── normal-style.ts           # Exact clean native geometry (4-cubic ellipse, exact L/Q/C/Z)
│   │   ├── sketch-style.ts           # Evolved multi-pass Rough.js style (hyperbolic length saturation, sqrt(L) bowing, harmonic ellipses)
│   │   ├── marker-style.ts           # Variable-width pressure-sensitive contour engine (rounded outer arcs, clamped inner miters, C1 quad fill)
│   │   └── wobbly-style.ts           # Arc-length 1D band-limited normal perturbation + smooth cubic spline + round caps/joins
│   ├── extrude/
│   │   ├── shadow3d.ts               # Closed-shape oblique extrusion (analytical Bezier silhouette roots, wall strips, curved shading, strokes)
│   │   └── occlusion.ts              # Concave/hole occlusion (segment-vs-polygon stroke clipping, solid wall polygon difference)
│   ├── renderers/
│   │   ├── path-string.ts            # Fast buffered SVG `d` serializer (scale-round optimization, compact separators)
│   │   ├── canvas.ts                 # RoughCanvas (direct typed-array draw + 2nd-draw WeakMap Path2D cache + prepare())
│   │   └── svg.ts                    # RoughSVG (DOM SVGGElement) + headless toSVGString()
│   ├── context2d/
│   │   ├── index.ts                  # Subpath export `roughjs/context2d`
│   │   ├── rough-context2d.ts        # Full CanvasRenderingContext2D adapter (path state, CTM stack, DPR scaling, frame seed control)
│   │   └── rough-path2d.ts           # Optional inspectable RoughPath2D companion class
│   └── migrate/
│       └── index.ts                  # Subpath export `roughjs/migrate` (migrateV4Drawable, migrateV4Options)
├── tests/
│   ├── unit/                         # Vitest unit & mathematical property-invariant tests
│   ├── snapshots/                    # Seeded SVG geometry snapshot regression tests
│   └── visual/                       # Playwright + Pixelmatch visual & Canvas-vs-SVG parity tests
├── benchmarks/
│   ├── baselines/
│   │   └── rough-v4.6.6.esm.js       # Frozen self-contained v4.6.6 ESM bundle captured BEFORE Phase 1 refactor (excluded from npm publish)
│   ├── v4-vs-v5.bench.ts             # Vitest/tinybench head-to-head CPU comparison (v4.6.6 vs. v5)
│   ├── v5-features.bench.ts          # Vitest/tinybench tracking v5-only features (marker, wobbly, serpentine, shadow3d, getBounds)
│   ├── memory.mjs                    # `node --expose-gc` heap retention & transient allocation comparison (v4 vs. v5)
│   ├── browser.html                  # Vanilla browser Canvas2D (direct vs. Path2D) & SVG DOM v4-vs-v5 benchmark page
│   └── run-browser-bench.mjs         # Optional Playwright runner that executes browser.html headlessly & prints v4-vs-v5 speedup table
├── demos/                            # Zero-framework vanilla HTML5 + ES module interactive explorer
│   ├── index.html                    # Main multi-panel interactive workbench
│   ├── styles.html                   # 4-style showcase (normal / sketch / marker / wobbly + mixed fill/stroke styles)
│   ├── fillers.html                  # All 7 fillers (including zigzag vs. serpentine & nonzero vs. evenodd)
│   ├── shadow3d.html                 # 3D pie charts, ellipses, boxes, concave stars, and donuts
│   ├── bounds.html                   # Live exact bounding box inspector across all styles & 3D shadows
│   ├── context2d.html                # Drop-in CanvasRenderingContext2D live 1-line toggle demo
│   └── map.html                      # Stress-test US map (using existing visual-tests/canvas/us.json)
├── docs/
│   └── llms-full.md                  # Complete token-efficient API reference for LLMs & coding agents
├── skills/
│   └── roughjs/
│       └── SKILL.md                  # Portable Agent Skill (agentskills.io format) with v5 patterns & v4->v5 migration rules
├── AGENTS.md                         # Repository instructions for coding agents working on Rough.js
└── llms.txt                          # Concise top-level index for LLM ingestion
```

---

## 2. Detailed Component & Algorithm Specifications

### 2.1 Core Types, Typed Command Buffer & PRNG (`src/core/`)

1. **`OpCode` & `OpBufferBuilder` (`op-buffer.ts`)**:
   - `const enum OpCode { MOVE = 0, LINE = 1, QUAD = 2, CUBIC = 3, CLOSE = 4 }`
   - Coordinate arities: `[2, 2, 4, 6, 0]`.
   - `OpBufferBuilder` maintains growable `Uint8Array` (initial 32) and `Float64Array` (initial 128), doubling on capacity overflow, and produces tightly sized `.slice(0, count)` views on `build()` so finalized `DrawLayer` objects hold zero slack bytes.
   - `DrawLayer`:
     ```ts
     export type LayerRole = 'shadow-fill' | 'shadow-stroke' | 'fill' | 'stroke';
     export type LayerMode = 'fill' | 'stroke';
     export type Paint = string | CanvasGradient | CanvasPattern;

     export interface LayerStyle {
       color: Paint;
       width?: number;
       fillRule?: 'nonzero' | 'evenodd';
       lineCap?: CanvasLineCap;
       lineJoin?: CanvasLineJoin;
       dash?: number[];
       dashOffset?: number;
     }

     export interface DrawLayer {
       readonly role: LayerRole;
       readonly mode: LayerMode;
       readonly ops: Uint8Array;
       readonly coords: Float64Array;
       readonly style: LayerStyle;
     }

     export interface Drawable {
       readonly version: 5;
       readonly shape: ShapeKind;
       readonly seed: number;
       readonly layers: readonly DrawLayer[];
       readonly options: ResolvedOptions;
     }
     ```
2. **PRNG (`prng.ts`)**:
   - **Mulberry32** generator (`next(): number` in `[0, 1)`, `range(min, max)`, `signed(amp)`, `gaussian()` via lightweight Irwin-Hall 3-sample sum for natural bell-curve noise without `Math.log`/`Math.cos` overhead).
   - **SplitMix32** hash mixer `fork(salt: number): PRNG` for deterministic, completely uncorrelated sub-streams (`strokePass2 = prng.fork(1)`, `fillStream = prng.fork(2)`, `shadowStream = prng.fork(3)`).
   - `seed: 0` is a **valid deterministic seed**; only `seed === undefined` draws a fresh random 32-bit seed.
3. **Zero-Dependency SVG Path Parser (`path-parser.ts`)**:
   - Single-pass character-code scanner (`charCodeAt` index cursor — O(N), zero `.substr()` / regex allocations).
   - Full SVG 1.1 & 2.0 compliance: `M/m`, `L/l`, `H/h`, `V/v`, `C/c`, `S/s`, `Q/q`, `T/t`, `A/a` (explicit 1-bit flag parsing for `largeArcFlag` & `sweepFlag`, fixing compact paths like `A10 10 0 0120 20`), `Z/z`, implicit repeated parameters, scientific notation, leading decimals (`.5.5` -> `0.5, 0.5`), negative sign delimiters (`10-20` -> `10, -20`).
   - Normalizes to absolute `M`, `L`, `Q`, `C`, `Z` (converting `A` via W3C center-parameterized arc-to-cubic with max $90^\circ$ angular segments for tighter accuracy than v4's $120^\circ$).
   - Parsed **once** per `path()` call and converted directly into `CanonicalPath`.
4. **Adaptive Flattening & Simplification (`flatten.ts`)**:
   - Exact cubic flatness check (`max(ux, vx) + max(uy, vy) <= 16 * tol * tol`) and quadratic flatness check using an **iterative explicit stack** (zero recursive call stack overflow on pathological paths).
   - Iterative Ramer-Douglas-Peucker (`simplifyPolyline`) applied when `options.simplification` is specified.
5. **Canonical Shape IR (`canonical.ts`)**:
   - Every primitive normalizes into exact `CanonicalShape`:
     - Preserves exact shape metadata (`ellipse` keeps `cx, cy, rx, ry` so `sketch`/`marker`/`wobbly` know it's an ellipse and `normal` emits exact 4-cubic Bezier with $\kappa = \frac{4}{3}(\sqrt{2}-1)$).
     - `closed: boolean` flag distinguishes closed shapes (`rectangle`, `ellipse`, `circle`, `polygon`, closed `arc`, closed `path`) from open shapes (`line`, `linearPath`, open `arc`, open `curve`, open `path`).
     - Supports `curve(points | points[])` with both single and multi-subpath Catmull-Rom-to-cubic conversion (preserving v4's multi-curve support).
     - Keeps all 9 core primitives (`line`, `rectangle`, `ellipse`, `circle`, `linearPath`, `polygon`, `arc`, `curve`, `path`) with optional `roundRect(x, y, w, h, radii, options)`.

### 2.2 Options Model & Plugin Registries (`src/core/types.ts`, `registry.ts`)

```ts
export interface FillOptions {
  angle?: number;          // degrees, default -41
  gap?: number;            // spacing, default derived from strokeWidth * 4
  dashLength?: number;     // for 'dashed'
  dashGap?: number;        // for 'dashed'
  [key: string]: unknown;  // extensible for custom Filler plugins
}

export interface StyleOptions {
  // 'sketch' overrides
  strokes?: 1 | 2;
  bowing?: number;
  // 'marker' overrides
  thinning?: number;       // default 0.35 (0 = uniform, 0.7 = dramatic calligraphic)
  taperStart?: number | boolean;
  taperEnd?: number | boolean;
  // 'wobbly' overrides
  wavelength?: number;     // default ~32px
  // extensible for custom RenderStyle plugins
  [key: string]: unknown;
}

export interface Shadow3DOptions {
  depth: number;           // extrusion length in px (0 disables)
  angle?: number;          // degrees, default 90 (straight down, matching pie1/pie2)
  fill?: Paint;            // default: stroke color or darkened fill
  fillStyle?: FillerName | Filler;         // default: 'hachure' (aligned to extrusion angle!)
  fillRenderStyle?: RenderStyleName | RenderStyle;
  fillWeight?: number;
  fillOptions?: FillOptions;
  stroke?: Paint;          // default: inherits shape stroke
  strokeWidth?: number;
  curvedShading?: boolean; // default: true (foreshortened curved-wall vertical hatch density)
}
```

- **Registries (`registry.ts`)**:
  - `registerStyle(style: RenderStyle): void` / `getStyle(nameOrImpl)`
  - `registerFiller(filler: Filler): void` / `getFiller(nameOrImpl)`
  - Both built-in string names (`'sketch'`, `'hachure'`) AND inline plugin objects (`style: myCustomStyle`, `fillStyle: myCustomFiller`) work cleanly — enabling tree-shaking in `roughjs/core`.

### 2.3 Analytical Scanline Engine & All 7 Fillers (`src/fillers/`)

1. **Analytical Scanline Sweeper (`scanline.ts`)**:
   - Input: `contours: Float64Array[]` (packed `[x0, y0, x1, y1, ...]`), `gap`, `angleDeg`, `fillRule: 'nonzero' | 'evenodd'`, optional `excludeContours?: Float64Array[]` (for 3D wall occlusion).
   - Rotates contours by `-angleRad` into a flat scratch `Float64Array` (zero mutation of inputs).
   - Builds flat edge records `{ ymin, ymax, x0, islope, dir, contourId, isExclude }` skipping horizontal edges (`y1 === y2`). Sorts once by `ymin`.
   - Sweeps `y = minY + gap * 0.5` incrementing directly by `gap`:
     - Advances `edgeIdx` cursor while `edges[edgeIdx].ymin <= y`, skipping edges where `ymax <= y`, initializing exact `x = x0 + (y - ymin) * islope` on entry.
     - Compacts AET in-place (`writeIdx`) removing `ymax <= y`, advancing surviving edges by `x += gap * islope`.
     - Insertion-sorts AET by `x` (O(A) typical due to scanline coherence).
     - Emits interior spans `(xL, xR, leftEdgeId, rightEdgeId)` using:
       - `nonzero`: `winding += edge.dir`, active while `winding !== 0`
       - `evenodd`: `parity ^= 1`, active while `parity === 1`
       - If `excludeContours` provided: track separate `exclState` and emit only where `mainActive && !exclActive`.
   - Rotates span endpoints back by `+angleRad` (zero `Math.round` quantization).
2. **Monotone-Chain Tracker (`monotone-chains.ts`)**:
   - Consumes scanline rows `SpanRow[]` in rotated space.
   - Matches spans on row $k$ to open monotone chains on row $k-1$ via greedy interval-overlap 1-to-1 matching + segment-in-interior safety guard (ensuring no connector ever crosses an intervening hole or concave notch).
   - Powers BOTH:
     - **`zigzag` (`zigzag-filler.ts`)**: Sweeps at `stepY = gap / 2`, emitting alternating diagonal vertices `(xL_0, y_0) -> (xR_1, y_1) -> (xL_2, y_2) -> (xR_3, y_3) ...` rotated back to world space as continuous `{ kind: 'polyline', points, closed: false }` primitives.
     - **`serpentine` (`serpentine-filler.ts`)**: Sweeps at `stepY = gap`, alternating scan direction (`L -> R` on even rows, `R -> L` on odd rows) and connecting consecutive rows smoothly along the shared boundary walls `(xR_k, y_k) -> (xR_{k+1}, y_{k+1})`, emitting continuous `{ kind: 'polyline', points, closed: false }` primitives.
3. **Remaining 5 Built-in Fillers**:
   - **`solid` (`solid-filler.ts`)**: Preserves exact analytical subpaths (cubic/quad curves, not degraded to polygons) so `normal` solid fills are mathematically exact and `sketch`/`wobbly`/`marker` can subtly perturb the fill contour cleanly (respecting `fillRule`).
   - **`hachure` (`hachure-filler.ts`)**: Emits `{ kind: 'line' }` segments from `scanline.ts`.
   - **`cross-hatch` (`cross-hatch-filler.ts`)**: Runs two scanline passes at `angle` and `angle + 90` (customizable via `fillOptions.crossAngle`).
   - **`dots` (`dot-filler.ts`)**: Runs `scanline.ts` at row spacing `gap * Math.SQRT3 / 2` along `angle`, places dots at alternating `0.5 * gap` phase along each interior span, applies deterministic seeded jitter bounded by `±0.35 * gap * clamp(roughness, 0, 1)` (zero jitter at `roughness === 0`, keeping dots safely inside/near spans), emits `{ kind: 'ellipse', cx, cy, rx, ry }` primitives.
   - **`dashed` (`dashed-filler.ts`)**: Slices scanline segments along unit direction `(ux, uy)` with `dashLength` and `dashGap` (zero `Math.atan` calls, handles vertical/arbitrary angles cleanly).

### 2.4 The 4 Built-in Rendering Styles (`src/styles/`)

1. **`normal` (`normal-style.ts`)**:
   - Single pass, zero PRNG calls.
   - Emits exact `L` for lines/rects/polygons, exact 4-cubic Bezier for ellipses/circles, exact cubic arcs, exact normalized `M/L/Q/C/Z` for SVG paths.
   - `mode: 'stroke'` for outlines & pattern lines, `mode: 'fill'` for solid fills & filled dots.
2. **`sketch` (`sketch-style.ts`)**:
   - When `roughness <= 0`: delegates directly to `normal`.
   - **Smooth Line Math**:
     - Jitter amplitude: $\sigma(L) = r \cdot A_{\max} \cdot \frac{L}{L + L_0}$ (with $L_0 = 80$, $A_{\max} = 2.0 \cdot \max(1, \sqrt{w}/1.5)$).
     - Bowing amplitude: $b(L) = r \cdot \text{bowingScale} \cdot \sqrt{L} \cdot \frac{L}{L + 40}$ (smooth, physically grounded, never explodes on long lines).
     - Lines $> 400$px split smoothly into 2 $C^1$-joined cubic Beziers for natural long-stroke feel.
     - 2 passes by default (overrideable via `styleOptions.strokes: 1`). Respects `preserveVertices`.
   - **Natural Harmonic Ellipses**:
     - Adaptive steps from Ramanujan's perimeter formula.
     - Radial modulation via 3 seeded Fourier harmonics ($k = 1, 2, 3$) + small smooth drift.
     - Start angle near $-\frac{\pi}{2} \pm 0.5$ rad.
     - `closeShape: true` $\rightarrow$ smooth $C^1$ closed periodic spline (zero notch).
     - `closeShape: false` (default) $\rightarrow$ natural seeded mix of subtle tangential overlap ($+0.05\text{–}0.22$ rad with gentle $\pm 3\%$ radial drift, no inward `0.9` kink) or subtle natural gap ($-0.04\text{–}0.12$ rad).
   - **Curves & SVG Paths**: Perturbs cubic/quadratic control points scaled smoothly by segment chord length (never exploding on tiny segments), preserving endpoints when `preserveVertices: true`.
3. **`marker` (`marker-style.ts`)**:
   - Always emits **`mode: 'fill'`, `fillRule: 'nonzero'`** closed variable-width contours using **$C^1$ quadratic midpoint Beziers (`OpCode.QUAD`)**.
   - **At `roughness === 0`**:
     - Zero centerline wobble, zero pressure noise, exact corners/curves.
     - Smooth deterministic pressure envelope: gentle entry/exit taper (`taperStart`/`taperEnd` on open strokes; seamless continuous pressure on closed shapes), subtle curvature-coupled thickening (governed by `styleOptions.thinning`, default `0.35`).
   - **At `roughness > 0`**:
     - `roughness` smoothly drives 4 physical ink behaviors:
       1. Low-frequency 1D gradient noise centerline lateral drift (scaled by hyperbolic length curve),
       2. 1D smooth pressure/width modulation along arc length (organic hand pressure variation),
       3. Subtle organic corner softening & slight natural overshoot/undershoot (unless `preserveVertices: true`),
       4. Slight start/end taper asymmetry & subtle left/right edge micro-texture at higher roughness (`> 1.5`).
   - **Robust Sharp-Corner Offset Algorithm** (prevents `perfect-freehand` corner bowties/spikes on geometric shapes like rectangles & pie wedges):
     - Detect sharp turns where $\mathbf{T}_1 \cdot \mathbf{T}_2 < \cos(45^\circ)$.
     - Outer side: insert 3–4 point smooth circular arc of radius $r_i$ from $\mathbf{N}_1$ to $\mathbf{N}_2$ (authentic rounded marker nib turn, matching [pie2.jpg](./idea-samples/pie2.jpg)).
     - Inner side: exact clamped miter intersection ($\le \min(L_1, L_2)$) or bevel, completely preventing inner self-intersection loops.
   - **Open End Caps / Tapers**: Rounded semicircular cap when untapered, smooth cosine/quadratic ease to point when tapered.
   - **Dashed Strokes & Pattern Fills Fast Path**:
     - Splits centerlines by `strokeDash` before outlining so every dash becomes an individual crisp marker tick.
     - For pattern-fill lines (e.g., 100+ hachure lines), uses an optimized 5–7 sample tapered ink builder so hatched marker shapes remain 60fps-fast.
4. **`wobbly` (`wobbly-style.ts`)**:
   - When `roughness <= 0`: delegates directly to `normal`.
   - Single clean stroke (`mode: 'stroke'`, `lineCap: 'round'`, `lineJoin: 'round'`).
   - Arc-length-parameterized resampling across every continuous contour/stroke (so short adjacent segments and long edges share identical spatial wiggle frequency).
   - Displaces samples strictly along unit curve normals $\mathbf{N}(s)$ using **2-octave 1D smooth gradient noise** (quintic Hermite fade) with mild seeded wavelength jitter ($\lambda \approx 32\text{px} \pm 25\%$, configurable via `styleOptions.wavelength`) so it never looks like a repeating sine wave.
   - Smoothly tapers displacement near exact vertices when `preserveVertices: true`.
   - Fits a compact **Catmull-Rom cubic Bezier spline** through displaced points (giving smooth organic ink wobble with far fewer SVG commands than dense polylines).

### 2.5 3D Shadow / Extrusion Engine (`src/extrude/`)

Applies strictly to **closed shapes** (`rectangle`, `ellipse`, `circle`, `polygon`, closed `arc`, closed `path`) when `options.shadow3d?.depth > 0`:

1. **Contour Orientation & Exact Silhouette Splitting (`shadow3d.ts`)**:
   - Extrusion vector $\vec{v} = (d \cos\alpha, d \sin\alpha)$, default $\alpha = 90^\circ \Rightarrow (0, d)$.
   - Classify outer contours vs. holes using signed area + containment parity under `fillRule`; normalize so outer contours have outward normals pointing out and holes have outward normals pointing into the hole.
   - For every cubic Bezier $B(t)$ (and quadratic promoted or solved directly), solve $B'_x(t) v_y - B'_y(t) v_x = 0$ (closed-form quadratic formula, $\le 2$ roots in $(0, 1)$) and split via De Casteljau.
   - Every resulting segment is strictly front-facing ($\vec{N} \cdot \vec{v} > 0$) or back-facing ($\vec{N} \cdot \vec{v} \le 0$).
2. **Side-Wall Strip Generation & Shading**:
   - Group contiguous front-facing segments into wall strips (and track sharp convex corner vertices where adjacent front-facing edges meet at an angle $> 25^\circ$ for vertical crease strokes).
   - Each wall strip forms a closed 2D region: `[top curve] -> [drop to +v] -> [reversed bottom curve +v] -> [return drop]`.
   - **Wall Fill**:
     - Default: extrusion-aligned `hachure` (`angle = shadow3d.angle`).
     - When `curvedShading !== false` and `fillStyle === 'hachure'` on curved wall segments: sample vertical shading ticks at uniform curve arc-length (or cosine-foreshortened spacing), naturally compressing lines near curved silhouettes like [pie1.jpg](./idea-samples/pie1.jpg) & [pie2.jpg](./idea-samples/pie2.jpg).
     - Configurable to **any fill style** (`solid`, `cross-hatch`, `zigzag`, `serpentine`, `dots`, `dashed`, or custom `Filler`) and any `fillRenderStyle`.
   - **Wall Outlines**: Bottom projected rim ($C + \vec{v}$), silhouette drop segments at strip endpoints, and vertical crease lines at sharp convex corners, rendered via the active outline `RenderStyle` (role `'shadow-stroke'`).
3. **Depth Ordering & Concave/Hole Self-Occlusion (`occlusion.ts`)**:
   - Sort wall strips back-to-front by projection onto $\vec{v}$.
   - **Convex Fast Path** (rectangles, ellipses, circles, convex polygons, convex arcs $\le 180^\circ$): zero self-occlusion is mathematically possible — skip occlusion clipping completely.
   - **Concave & Hole Occlusion Path** (stars, L/C-shapes, $>180^\circ$ pie wedges, donuts/holes):
     - Pattern wall fills: pass `excludeContours = topFace` to `scanline.ts` (`wallInside && !topInside`).
     - Wall strokes (bottom rim + drop/crease lines): clip strokes against `topFace` polygon, emitting only visible exterior sub-segments.
     - Solid wall fills (when top face is unfilled or non-solid/translucent): subtract `topFace` from wall polygons via lightweight 2D polygon clipping so walls never bleed through transparent tops.
   - Final layer z-order in `Drawable.layers`: `shadow-fill` $\rightarrow$ `shadow-stroke` $\rightarrow$ `fill` $\rightarrow$ `stroke`.

### 2.6 Exact Bounding Box & Utilities (`src/core/bounds.ts`, `serialize.ts`)

- **`getBounds(drawable, options?)`**:
  - `options?: { includeShadow?: boolean; includeFill?: boolean; includeStroke?: boolean; includeStrokeWidth?: boolean }` (all default `true`).
  - Iterates flat `ops` & `coords` with zero allocations:
    - `MOVE`/`LINE`: direct min/max.
    - `QUAD`: convex-hull fast skip; if control point lies outside current bounds, solve $t = \frac{P_0 - P_1}{P_0 - 2P_1 + P_2} \in (0, 1)$.
    - `CUBIC`: convex-hull fast skip (skips >80% of solves); otherwise exact quadratic derivative roots $a t^2 + b t + c = 0$ in $(0, 1)$.
  - Applies exact half-width padding (`layer.style.width / 2`) ONLY on `mode: 'stroke'` layers (`mode: 'fill'` layers including `marker` contours already encode exact outer geometry $\rightarrow$ padding `0`).
  - Memoized via `WeakMap<Drawable, Bounds>` for default options.
- **`serializeDrawable(d)` / `deserializeDrawable(json)`**: Converts typed arrays to compact plain arrays for lossless JSON persistence and reconstructs full typed-array `Drawable` instances.
- **`hitTest(drawable, x, y)`**: Fast bounding-box reject $\rightarrow$ exact winding/parity test on fill layers or distance-to-curve test on stroke layers.

### 2.7 Renderers & Backends (`src/renderers/`)

1. **`RoughCanvas` (`canvas.ts`)**:
   - Accepts `HTMLCanvasElement | OffscreenCanvas` (enabling Web Worker rendering).
   - **2nd-Draw Lazy `Path2D` Promotion**:
     - 1st `draw(drawable)`: renders directly from `layer.ops`/`coords` into `ctx` (zero `Path2D` allocation for one-shot draws) and marks layer in a `WeakSet`.
     - 2nd+ `draw(drawable)`: lazily builds `Path2D`, caches in `WeakMap<DrawLayer, Path2D>`, calls `ctx.fill(p, fillRule)` / `ctx.stroke(p)` (~5–15× faster redraws).
     - Exposes `rc.prepare(drawable)` for eager `Path2D` pre-compilation.
   - Minimizes `ctx.save()`/`ctx.restore()` overhead, supports `CanvasGradient`/`CanvasPattern` paints, sets `lineCap`/`lineJoin`/`setLineDash`/`lineDashOffset` faithfully.
2. **`RoughSVG` & Headless `toSVGString` (`svg.ts`, `path-string.ts`)**:
   - Fast `layerToPathData(layer, precision)`: pre-allocated chunk array + `.join('')`, numeric rounding via `Math.round(v * scale) / scale` (8–10× faster than `toFixed()`), compact commands (`M10 20L30 40Q...C...Z`).
   - Sets `fill-rule` explicitly whenever `'evenodd'` (fixing v4's missing `path` fill-rule bug), sets `stroke-linecap` / `stroke-linejoin` when specified (e.g., `'round'` for `wobbly`).
   - `toSVGString(drawable, svgAttrs?)` works headlessly in Node.js, Deno, Bun, Cloudflare Workers, and SSR with zero DOM.

### 2.8 Drop-in `CanvasRenderingContext2D` Adapter (`src/context2d/`)

- Subpath export `roughjs/context2d` (also accessible via `rough.context2d(ctx, options)`).
- Explicit TypeScript class implementing `CanvasRenderingContext2D`:
  - Full Canvas2D path state machine (`beginPath`, `moveTo`, `lineTo`, `bezierCurveTo`, `quadraticCurveTo`, `arc`, `arcTo`, `ellipse`, `rect`, `roundRect`, `closePath`) converting directly to `CanonicalPath`.
  - Immediate shapes: `fillRect`, `strokeRect`, native `clearRect`.
  - Synchronized `save()`/`restore()` stack storing Rough options + 2×3 affine CTM (`translate`, `scale`, `rotate`, `transform`, `setTransform`, `resetTransform`), using CTM average scale to keep roughness & curve flatness visually consistent under `ctx.scale(dpr, dpr)` and zooms.
  - Full `CanvasGradient` / `CanvasPattern` passthrough.
  - Native delegation for `clip`, `fillText`, `strokeText`, `measureText`, `drawImage`, `getImageData`, `putImageData`, `createImageData`, `create*Gradient`, `createPattern`.
  - **Animation Stability**: `setSeed(seed)` & `resetFrameSeed()` (auto-incrementing deterministic seed per draw call within a frame) prevent frame-to-frame line-boil flicker in `requestAnimationFrame` loops.
  - **`RoughPath2D`**: Optional inspectable `Path2D`-compatible helper; opaque native `Path2D` falls back gracefully to native `ctx.fill(path)`/`ctx.stroke(path)`.

### 2.9 Backwards Compatibility & Migration (`src/migrate/`)

- Subpath export `roughjs/migrate`:
  - `migrateV4Drawable(v4Drawable)` $\rightarrow$ converts v4 `Drawable` (`OpSet[]` with `move`/`lineTo`/`bcurveTo`) into v5 `Drawable` (`DrawLayer[]` with `Uint8Array` + `Float64Array`).
  - `migrateV4Options(v4Options)` $\rightarrow$ maps deprecated flat options (`bowing`, `hachureAngle`, `hachureGap`, `dashOffset`, `dashGap`, `disableMultiStroke`, `fixedDecimalPlaceDigits`, etc.) into v5 `RoughOptions` with clean nested `styleOptions` / `fillOptions`.

---

## 3. Build Toolchain, Testing, Benchmarks, Demos & Agent Docs

### 3.1 Modern Build & Package Exports
- Upgrade to **TypeScript 5.x** (`strict: true`, `noUncheckedIndexedAccess: true`), **Rollup 4** (`@rollup/plugin-typescript`, `@rollup/plugin-terser`), ESLint 9 flat config.
- `package.json` `exports` map with ESM + CJS + `.d.ts` + browser IIFE (`bundled/rough.js`):
  - `"."` $\rightarrow$ full library (`roughjs`)
  - `"./core"` $\rightarrow$ lean core (`roughjs/core`)
  - `"./context2d"` $\rightarrow$ `RoughContext2D` & `RoughPath2D`
  - `"./migrate"` $\rightarrow$ v4 migration helpers
- Target bundle sizes (gzipped): lean core `< 6 kB`, full default entry (all 4 styles + 7 fillers + 3D extrusion + bounds) `< 14 kB`, zero external dependencies.

### 3.2 4-Tier Verification & Benchmark Strategy
1. **Tier 1 — Vitest Unit & Property Invariants** (`tests/unit/*.test.ts`):
   - Bit-exact determinism for any `seed` (including `seed: 0`) and stream independence across passes.
   - `roughness: 0` analytical exactness (`sketch`/`wobbly`/`normal` match exact geometry within `1e-9`; `marker` has zero centerline wobble and non-zero symmetric width).
   - `getBounds()` soundness & tightness: densely sample every emitted segment ($N=64$ per curve) $\rightarrow$ 100% of samples inside bounds AND max distance to each box edge `< 1e-3`.
   - Scanline engine invariants: convex, concave, self-intersecting 5-point star, nested donut holes (`nonzero` vs `evenodd`), fractional gaps (`0.25`, `2.5`), micro-scale (`0..1` viewBox), vertical/0°/90°/45° angles — verify every emitted span midpoint satisfies exact point-in-polygon under the chosen rule.
   - Monotone-chain invariants (`zigzag` & `serpentine`): verify no connecting segment leaves a concave shape or crosses an interior hole.
   - 3D Extrusion invariants: exact silhouette points on circles/ellipses, wall orientation, bottom rim offset `=== (dx, dy)`, concave/donut occlusion, bounds containment.
   - SVG path parser spec tests: all commands, compact arc flags (`A10 10 0 0120 20`), scientific notation, relative/implicit coords.
   - `RoughContext2D` state stack, CTM, path builder, and frame-seed determinism tests.
   - `serializeDrawable` round-trip & `migrateV4Drawable` tests.
2. **Tier 2 — Seeded Golden Geometry Snapshots** (`tests/snapshots/*.test.ts`):
   - Snapshot rounded SVG `d` strings for every primitive × style (`normal`, `sketch`, `marker`, `wobbly`) × filler (all 7) × `shadow3d` combination with fixed seeds. Runs in `< 1s` with zero OS/GPU flakiness.
3. **Tier 3 — Visual Regression & Canvas/SVG Parity** (`tests/visual/*.spec.ts`):
   - Playwright headless Chromium + Pixelmatch rendering every demo matrix in Canvas AND SVG side-by-side, checking against golden baselines and verifying Canvas-vs-SVG visual parity.
4. **Tier 4 — v4.6.6 vs. v5 Benchmark Suite** (`benchmarks/`):
   - **Baseline Capture (Step 0 of Phase 1 — before modifying `src/`):**
     - Build the current v4.6.6 repo via existing `npm run build` and copy the self-contained Rollup bundle (`bundled/rough.esm.js`, which already inlines `hachure-fill`, `path-data-parser`, `points-on-curve`, and `points-on-path`) to `benchmarks/baselines/rough-v4.6.6.esm.js`.
     - Zero extra `package.json` dependencies, works 100% offline in both Node (`vitest bench`) and browsers (`<script type="module">`), excluded from npm publish via `package.json` `files`, and reproducible at any time from git tag/commit `v4.6.6`.
   - **Apples-to-Apples Workload Parity:**
     - Match equivalent configurations across both engines (`roughness: 1`, identical fixed `seed`, v4 default vs. v5 `style: 'sketch'`, identical `hachureGap`/`fillOptions.gap` and `hachureAngle`/`fillOptions.angle`) so comparisons measure true algorithmic & IR gains.
   - **Headless CPU Comparison (`benchmarks/v4-vs-v5.bench.ts` via `vitest bench` / `tinybench`):**
     - *Primitives (stroke only)*: 1,000 `line`, 1,000 `rectangle`, 500 `ellipse`, 500 `polygon` (8-gon), 500 `arc`, 500 `curve`.
     - *Fill algorithms*: 200 filled rectangles & ellipses per shared fill style (`hachure`, `solid`, `cross-hatch`, `zigzag`, `dots`, `dashed`) at both standard (`gap: 4`) and dense/large (`gap: 1`, `800×800`) stress workloads.
     - *Real-world complex SVG paths*: Full US map ([us.json](./visual-tests/canvas/us.json), 50+ multi-polygon states) with `hachure` and `solid` fills (exercises tokenizer, single- vs. triple-parsing, and scanline hatching).
     - *SVG `d` path string serialization*: `toPaths` / `layerToPathData` with and without decimal precision rounding (`fixedDecimalPlaceDigits` vs. `precision`).
   - **v5-Specific Feature Benchmarks (`benchmarks/v5-features.bench.ts`):**
     - Track throughput for `marker`, `wobbly`, `serpentine`, `shadow3d` (convex pie charts + concave stars/donuts), `getBounds()`, `serializeDrawable()`/`deserializeDrawable()`, and `RoughContext2D`.
   - **Memory & GC Allocation Comparison (`benchmarks/memory.mjs`, run with `node --expose-gc`):**
     - Measures retained heap (`heapUsed` delta for 1,000 retained `Drawable` objects: v4 `Op[]` objects vs. v5 `Uint8Array`/`Float64Array` buffers) and transient GC pressure across 10,000 shape generations.
   - **Browser Canvas & SVG Benchmarks (`benchmarks/browser.html` + `benchmarks/run-browser-bench.mjs`):**
     - Loads `benchmarks/baselines/rough-v4.6.6.esm.js` and v5 `bundled/rough.esm.js` side-by-side in the same page:
       - *Canvas immediate mode*: generate + draw 1,000 shapes per frame (v4 vs. v5).
       - *Canvas retained mode*: redraw 1,000 cached `Drawable` objects × 60 frames (v4 replay vs. v5 direct typed-array vs. v5 2nd-draw lazy `Path2D` cache).
       - *SVG DOM*: build & mount 500 rough shapes (`rough.svg()`), comparing JS creation ms, browser layout/paint frame ms, and total SVG `d` string byte size (v4 vs. v5).
     - Outputs side-by-side ops/sec, mean/p95 ms, speedup multipliers (`v5 vs. v4`), and exportable JSON results.
   - **Scripts**: `npm run bench` (CPU v4-vs-v5 + v5 features), `npm run bench:memory`, `npm run bench:browser`.

### 3.3 Framework-Free Interactive Demos (`demos/`)
All built with pure HTML5, CSS, and native ES modules (zero frameworks, zero build step to inspect):
- **`demos/index.html`**: Master interactive playground with live controls (`roughness`, `seed`, `style`, `fillRenderStyle`, `fillStyle`, `fillRule`, `strokeWidth`, `fillWeight`, `closeShape`, `preserveVertices`, `shadow3d.depth/angle/fillStyle`, Canvas vs. SVG side-by-side toggle, live `getBounds()` wireframe overlay, render timing in ms).
- **`demos/styles.html`**: Side-by-side visual matrix of `normal`, `sketch`, `marker`, `wobbly` across roughness `0, 0.5, 1, 2, 3` + mixed outline/fill styles.
- **`demos/fillers.html`**: All 7 fillers including direct **`zigzag` vs. `serpentine`** comparison across convex, concave (star/C-shape), and holed (donut) polygons under both `nonzero` and `evenodd`.
- **`demos/shadow3d.html`**: Exploded 3D pie charts (inspired by [pie1.jpg](./idea-samples/pie1.jpg) & [pie2.jpg](./idea-samples/pie2.jpg) in both `sketch` and `marker` styles), 3D boxes, circles, concave stars, and donuts with interactive depth/angle/fill-style sliders.
- **`demos/bounds.html`**: Visual verification of exact `getBounds()` across high-roughness strokes, thick `marker` contours, and angled 3D extrusions.
- **`demos/context2d.html`**: Complex vanilla Canvas2D scene (chart + diagram + transforms + gradients + text) with a single checkbox swapping native `ctx` $\leftrightarrow$ `RoughContext2D`.
- **`demos/map.html`**: Interactive US map stress test ([us.json](./visual-tests/canvas/us.json)) with style/filler/simplification sliders and live ms counter.

### 3.4 Coding Agent Ergonomics
- **`AGENTS.md`**: Concise (<120 lines) repo guide with exact build/test/bench/lint commands and architectural invariants.
- **`llms.txt`** + **`docs/llms-full.md`**: Clean, structured, token-efficient v5 documentation index & full API/recipe reference.
- **`skills/roughjs/SKILL.md`**: Portable `agentskills.io` skill containing canonical v5 usage examples, custom `RenderStyle`/`Filler` plugin recipes, `RoughContext2D` usage, and explicit v4 $\rightarrow$ v5 migration warnings (preventing agents from emitting removed v4 options like `bowing` or `disableMultiStroke`).

---

## 4. Phased Implementation Roadmap

Each phase ends with passing unit/invariant tests and a working visual demo so aesthetic quality can be evaluated early and iterated cleanly:

| Phase | Scope | Key Deliverables | Verification Gate |
| :---: | :--- | :--- | :--- |
| **Phase 1** | **v4 Baseline Capture, Toolchain & Zero-Dep Core** | **First:** build & freeze `benchmarks/baselines/rough-v4.6.6.esm.js` from current HEAD before editing `src/`. Then TS 5 + Rollup 4 + Vitest setup; `types.ts`, `op-buffer.ts`, `prng.ts`, `geometry.ts`, `path-parser.ts`, `flatten.ts`, `canonical.ts`, `bounds.ts`, `serialize.ts`, `registry.ts`. | Frozen v4.6.6 ESM baseline verified importable in Node & browser; unit tests for PRNG, SVG parser (incl. compact arcs), flattening, exact `getBounds()`, typed buffer ops & serialization. |
| **Phase 2** | **Backends, Generator, `normal` + `sketch` Styles & Initial v4-vs-v5 Benchmarks** | `path-string.ts`, `canvas.ts` (lazy `Path2D` cache), `svg.ts` (`RoughSVG` + `toSVGString`), `generator.ts`, `normal-style.ts`, `sketch-style.ts` (new line saturation & harmonic ellipses); initial `benchmarks/v4-vs-v5.bench.ts` (primitives + SVG `d`), `benchmarks/memory.mjs`, `benchmarks/browser.html`. | `roughness: 0` exactness tests; determinism tests; `demos/index.html` & `demos/bounds.html` live visually; Canvas vs. SVG parity; initial v4-vs-v5 stroke/memory/redraw benchmark numbers recorded. |
| **Phase 3** | **Analytical Scanline Engine & All 7 Fillers** | `scanline.ts` (`nonzero` + `evenodd` + exclusion), `region.ts`, `monotone-chains.ts`, `solid`, `hachure`, `cross-hatch`, `zigzag`, `serpentine`, `dots`, `dashed`; expand `v4-vs-v5.bench.ts` with all shared fillers + US map (`us.json`). | Scanline & monotone-chain invariant tests (stars, donuts, fractional gaps, micro-scale); `demos/fillers.html` (`zigzag` vs. `serpentine` visual review); verified v5 filler & US map speedup over v4.6.6. |
| **Phase 4** | **`marker` & `wobbly` Rendering Styles** | `noise.ts`, `marker-style.ts` (variable-width `nonzero` contour, corner arcs/miters, `roughness: 0` crisp marker, fast fill strokes), `wobbly-style.ts` (arc-length band-limited normal wobble + round caps/joins); add `v5-features.bench.ts`. | Style & mixed fill/outline style tests; `demos/styles.html` live visual tuning across roughness `0..3`; marker/wobbly perf targets verified. |
| **Phase 5** | **3D Shadow / Extrusion (`shadow3d`)** | `shadow3d.ts` (analytical Bezier silhouette roots, wall strips, curved foreshortened shading, rim/drop/crease strokes) + `occlusion.ts` (concave/hole stroke & wall clipping). | Silhouette, offset, occlusion & bounds tests; `demos/shadow3d.html` recreating `pie1.jpg`/`pie2.jpg` style 3D charts + stars/donuts. |
| **Phase 6** | **`RoughContext2D` & v4 Migration** | `rough-context2d.ts`, `rough-path2d.ts`, `migrate/index.ts` (`migrateV4Drawable`, `migrateV4Options`). | Canvas2D spec/CTM/state-stack/seed-stability tests; v4 migration round-trip tests (validated directly against Drawables produced by `rough-v4.6.6.esm.js`!); `demos/context2d.html`. |
| **Phase 7** | **Visual Regression, Full v4-vs-v5 Benchmark Report, Packaging & Agent Docs** | Golden SVG snapshots, Playwright + Pixelmatch visual suite, full v4-vs-v5 CPU + memory + Playwright browser benchmark report (`run-browser-bench.mjs`), `demos/map.html`, bundle size audit, `README.md`, `AGENTS.md`, `llms.txt`, `docs/llms-full.md`, `skills/roughjs/SKILL.md`. | Full CI green (lint, typecheck, unit, snapshots, visual tests), published v4.6.6-vs-v5 benchmark report showing speed & memory gains, bundle size within budget. |

---

## 5. Risks & Mitigations

1. **Aesthetic Feel Needs Human Eye Tuning (`marker`, `wobbly`, `sketch` ellipses, `zigzag` vs. `serpentine`)**:
   - *Mitigation*: Every phase ships an interactive vanilla HTML demo with live parameter sliders so you can visually evaluate and dial in exact constants (e.g., marker thinning curve, wobbly wavelength, ellipse seam blend, curved 3D wall shading) before freezing golden snapshots in Phase 7.
2. **Concave 3D Extrusion Solid-Wall Self-Occlusion**:
   - *Mitigation*: Convex shapes take an O(N) zero-clipping fast path; pattern fills use the scanline engine's built-in `excludeContours` (`wallInside && !topInside`); strokes use exact 2D segment clipping; only unfilled/transparent-top concave shapes with *solid* 3D walls invoke the polygon-difference clipper, keeping both code size and runtime minimal.
3. **Bundle Size Creep**:
   - *Mitigation*: Zero external dependencies, shared primitives (`noise.ts` shared by `marker` & `wobbly`, `monotone-chains.ts` shared by `zigzag` & `serpentine`, `scanline.ts` shared by 6 fillers + 3D occlusion), subpath exports (`roughjs/core`, `roughjs/context2d`, `roughjs/migrate`), and automated gzipped size checks in the build script.
4. **LLM / Agent Hallucination of v4 Options Post-Release**:
   - *Mitigation*: Ship `llms.txt`, `docs/llms-full.md`, and `skills/roughjs/SKILL.md` explicitly mapping deprecated v4 options to v5 equivalents, backed by strict TypeScript types + TSDoc.
