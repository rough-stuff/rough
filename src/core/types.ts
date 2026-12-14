export const SVGNS = 'http://www.w3.org/2000/svg';

export type Point = readonly [number, number];

export type Paint = string | CanvasGradient | CanvasPattern;

export const OpCode = {
  MOVE: 0,
  LINE: 1,
  QUAD: 2,
  CUBIC: 3,
  CLOSE: 4,
} as const;

export type OpCodeValue = (typeof OpCode)[keyof typeof OpCode];

export type LayerRole = 'shadow-fill' | 'shadow-stroke' | 'fill' | 'stroke';
export type LayerMode = 'fill' | 'stroke';
export type FillRule = 'nonzero' | 'evenodd';

export type ShapeKind =
  | 'line'
  | 'rectangle'
  | 'roundRect'
  | 'ellipse'
  | 'circle'
  | 'linearPath'
  | 'polygon'
  | 'arc'
  | 'curve'
  | 'path';

export type RenderStyleName = 'sketch' | 'normal' | 'marker' | 'wobbly' | (string & {});
export type FillerName =
  | 'hachure'
  | 'solid'
  | 'cross-hatch'
  | 'zigzag'
  | 'serpentine'
  | 'dots'
  | 'dashed'
  | (string & {});

export interface FillOptions {
  /** Pattern angle in degrees (default: -41). */
  angle?: number;
  /** Spacing between hatch/pattern lines or dots (default: strokeWidth * 4). */
  gap?: number;
  /** Secondary angle offset in degrees for cross-hatch (default: 90). */
  crossAngle?: number;
  /** Dash length in px for 'dashed' fill (default: gap). */
  dashLength?: number;
  /** Gap length between dashes in px for 'dashed' fill (default: gap). */
  dashGap?: number;
  /** Dot radius in px for 'dots' fill (default: derived from fillWeight). */
  dotRadius?: number;
  /** Extensible options bag for custom Filler plugins. */
  [key: string]: unknown;
}

export interface StyleOptions {
  /** Number of stroke passes for 'sketch' style (default: 2). */
  strokes?: 1 | 2;
  /** Bowing multiplier for 'sketch' style (default: 1). */
  bowing?: number;
  /** Pressure thinning factor for 'marker' style (default: 0.35; 0 = uniform, 0.7 = dramatic). */
  thinning?: number;
  /** Start taper for 'marker' open strokes (boolean or length in px). */
  taperStart?: number | boolean;
  /** End taper for 'marker' open strokes (boolean or length in px). */
  taperEnd?: number | boolean;
  /** Average spatial wavelength in px for 'wobbly' style (default: 32). */
  wavelength?: number;
  /** Extensible options bag for custom RenderStyle plugins. */
  [key: string]: unknown;
}

export interface Shadow3DOptions {
  /** Extrusion length in px (0 disables). */
  depth: number;
  /** Extrusion angle in degrees (default: 90, straight down). */
  angle?: number;
  /** Fill paint for side walls (default: stroke color). */
  fill?: Paint;
  /** Fill style for side walls (default: 'hachure'). */
  fillStyle?: FillerName | Filler;
  /** Rendering style for side-wall fill (default: inherits fillRenderStyle). */
  fillRenderStyle?: RenderStyleName | RenderStyle;
  /** Stroke/line weight for side-wall fill pattern. */
  fillWeight?: number;
  /** Fill options for side walls. */
  fillOptions?: FillOptions;
  /** Outline stroke paint for side walls (default: inherits shape stroke). */
  stroke?: Paint;
  /** Outline stroke width for side walls (default: inherits strokeWidth). */
  strokeWidth?: number;
  /** Foreshortened vertical hatch density on curved walls (default: true). */
  curvedShading?: boolean;
}

export interface RoughOptions {
  /** Hand-drawn roughness factor (default: 1; 0 = clean/exact). */
  roughness?: number;
  /** Deterministic PRNG seed (undefined = random; 0 is a valid deterministic seed). */
  seed?: number;
  /** Rendering style for outlines (default: 'sketch'). */
  style?: RenderStyleName | RenderStyle;
  /** Rendering style for fills (defaults to `style`). */
  fillRenderStyle?: RenderStyleName | RenderStyle;

  /** Stroke paint or 'none' (default: '#000'). */
  stroke?: Paint;
  /** Stroke width in px (default: 1). */
  strokeWidth?: number;
  /** Dash pattern for strokes. */
  strokeDash?: number[];
  /** Dash offset for strokes. */
  strokeDashOffset?: number;

  /** Fill paint or 'none' (default: undefined / no fill). */
  fill?: Paint;
  /** Fill pattern style (default: 'hachure'). */
  fillStyle?: FillerName | Filler;
  /** Stroke weight for pattern fills (default: strokeWidth / 2). */
  fillWeight?: number;
  /** Polygon winding rule (default: 'nonzero'). */
  fillRule?: FillRule;
  /** Dash pattern for pattern fill strokes. */
  fillDash?: number[];
  /** Dash offset for pattern fill strokes. */
  fillDashOffset?: number;

  /** Force clean closure on hand-drawn ellipses/closed curves (default: false). */
  closeShape?: boolean;
  /** Pin shared vertices so adjacent shapes meet cleanly (default: false). */
  preserveVertices?: boolean;
  /** Optional Ramer-Douglas-Peucker simplification tolerance for dense SVG paths. */
  simplification?: number;
  /** Optional decimal precision for SVG path serialization. */
  precision?: number;

  /** Scoped fill configuration options. */
  fillOptions?: FillOptions;
  /** Scoped style configuration options. */
  styleOptions?: StyleOptions;
  /** Optional 3D extrusion shadow configuration (closed shapes only). */
  shadow3d?: Shadow3DOptions;
}

export interface ResolvedFillOptions {
  readonly angle: number;
  readonly gap: number;
  readonly crossAngle: number;
  readonly dashLength: number;
  readonly dashGap: number;
  readonly dotRadius?: number;
  readonly [key: string]: unknown;
}

export interface ResolvedOptions {
  readonly roughness: number;
  readonly seed: number;
  readonly style: RenderStyleName | RenderStyle;
  readonly fillRenderStyle: RenderStyleName | RenderStyle;
  readonly stroke: Paint;
  readonly strokeWidth: number;
  readonly strokeDash?: readonly number[];
  readonly strokeDashOffset?: number;
  readonly fill?: Paint;
  readonly fillStyle: FillerName | Filler;
  readonly fillWeight: number;
  readonly fillRule: FillRule;
  readonly fillDash?: readonly number[];
  readonly fillDashOffset?: number;
  readonly closeShape: boolean;
  readonly preserveVertices: boolean;
  readonly simplification?: number;
  readonly precision?: number;
  readonly fillOptions: ResolvedFillOptions;
  readonly styleOptions: Readonly<StyleOptions>;
  readonly shadow3d?: Readonly<Shadow3DOptions>;
}

export interface Config {
  options?: RoughOptions;
}

export interface LayerStyle {
  readonly color: Paint;
  readonly width?: number;
  readonly fillRule?: FillRule;
  readonly lineCap?: CanvasLineCap;
  readonly lineJoin?: CanvasLineJoin;
  readonly dash?: readonly number[];
  readonly dashOffset?: number;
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

export interface SerializedDrawLayer {
  readonly role: LayerRole;
  readonly mode: LayerMode;
  readonly ops: number[];
  readonly coords: number[];
  readonly style: {
    readonly color: string;
    readonly width?: number;
    readonly fillRule?: FillRule;
    readonly lineCap?: CanvasLineCap;
    readonly lineJoin?: CanvasLineJoin;
    readonly dash?: number[];
    readonly dashOffset?: number;
  };
}

export interface SerializedDrawable {
  readonly version: 5;
  readonly shape: ShapeKind;
  readonly seed: number;
  readonly layers: SerializedDrawLayer[];
  readonly options: Record<string, unknown>;
}

export interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly width: number;
  readonly height: number;
}

export interface BoundsOptions {
  includeShadow?: boolean;
  includeFill?: boolean;
  includeStroke?: boolean;
  includeStrokeWidth?: boolean;
}

export interface PathInfo {
  readonly d: string;
  readonly role: LayerRole;
  readonly mode: LayerMode;
  readonly stroke: string;
  readonly strokeWidth: number;
  readonly fill: string;
  readonly fillRule?: FillRule;
  readonly lineCap?: CanvasLineCap;
  readonly lineJoin?: CanvasLineJoin;
  readonly dash?: readonly number[];
  readonly dashOffset?: number;
}

export interface EllipseGeometry {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
}

export interface ArcGeometry {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  readonly start: number;
  readonly stop: number;
  readonly closed: boolean;
}

export interface CanonicalSubpath {
  readonly ops: Uint8Array;
  readonly coords: Float64Array;
  readonly closed: boolean;
}

export interface CanonicalShape {
  readonly kind: ShapeKind;
  readonly closed: boolean;
  readonly subpaths: readonly CanonicalSubpath[];
  readonly ellipse?: EllipseGeometry;
  readonly arc?: ArcGeometry;
}

export type FillPrimitive =
  | {
    readonly kind: 'line';
    readonly x1: number;
    readonly y1: number;
    readonly x2: number;
    readonly y2: number;
  }
  | {
    readonly kind: 'polyline';
    /** Flat packed coordinates [x0, y0, x1, y1, ...]. */
    readonly points: Float64Array;
    readonly closed: boolean;
  }
  | {
    readonly kind: 'ellipse';
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly filled: boolean;
  }
  | {
    readonly kind: 'region';
    readonly subpaths: readonly CanonicalSubpath[];
  };

export interface ScanlineSpan {
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
}

export interface ScanlineRow {
  readonly y: number;
  readonly spans: readonly ScanlineSpan[];
}

export interface FillRegion {
  readonly subpaths: readonly CanonicalSubpath[];
  readonly fillRule: FillRule;
  readonly excludeContours?: readonly Float64Array[];
  /** Lazily flattened contours [x0, y0, x1, y1, ...]. */
  getContours(flatness?: number): readonly Float64Array[];
  /** Run the analytical scanline sweeper returning world-space line segments [x1, y1, x2, y2, ...]. */
  scanlineSegments(gap: number, angleDeg: number): Float64Array;
  /** Run the analytical scanline sweeper returning rotated-space span rows + rotation angle. */
  scanlineRows(gap: number, angleDeg: number): { readonly rows: readonly ScanlineRow[]; readonly angleRad: number };
}

export interface PRNGHandle {
  next(): number;
  range(min: number, max: number): number;
  signed(amp: number): number;
  gaussian(): number;
  fork(salt: number): PRNGHandle;
}

export interface FillContext {
  readonly options: ResolvedOptions;
  readonly fillOptions: ResolvedFillOptions;
  readonly prng: PRNGHandle;
  readonly weight: number;
}

export interface Filler {
  readonly name: string;
  generate(region: FillRegion, ctx: FillContext): FillPrimitive[];
}

export interface StyleRenderContext {
  readonly options: ResolvedOptions;
  readonly prng: PRNGHandle;
  readonly role: LayerRole;
  readonly color: Paint;
  readonly width: number;
  readonly fillRule: FillRule;
  readonly dash?: readonly number[];
  readonly dashOffset?: number;
}

export interface RenderStyle {
  readonly name: string;
  renderOutline(shape: CanonicalShape, ctx: StyleRenderContext): DrawLayer[];
  renderFill(primitives: readonly FillPrimitive[], ctx: StyleRenderContext): DrawLayer[];
}
