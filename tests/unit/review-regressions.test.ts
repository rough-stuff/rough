import { describe, expect, it } from 'vitest';
import rough, {
  deserializeDrawable,
  getBounds,
  hitTest,
  layerToPathData,
  OpCode,
  RoughContext2D,
  RoughPath2D,
  serializeDrawable,
} from '../../src/index.js';
import { parseSVGPath } from '../../src/core/path-parser.js';
import { scanlineRows, scanlineSegments } from '../../src/fillers/scanline.js';
import { canonicalArc } from '../../src/core/canonical.js';

describe('Code-review regression suite', () => {
  it('terminates cleanly on malformed SVG path tokens without infinite loops', () => {
    const malformed = [
      'A 10 10 0 2 1 20 20',
      'M 0 0 A 10 10 0 0 9 20 20 L 30 30',
      'M 10 .',
      'M 0 0 L 10 -',
      'M 0 0 C 1 2',
      'M 0 0 Q 10',
      'M 0 0 L 10 10 @@@ Z',
    ];
    for (const d of malformed) {
      expect(() => parseSVGPath(d)).not.toThrow();
    }
  });

  it('merges coincident-x edges of abutting polygons without zero-width cracks', () => {
    const sq1 = Float64Array.from([0, 0, 50, 0, 50, 50, 0, 50]);
    const sq2 = Float64Array.from([50, 0, 100, 0, 100, 50, 50, 50]);

    for (const rule of ['nonzero', 'evenodd'] as const) {
      const { rows } = scanlineRows([sq1, sq2], 10, 0, rule);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.spans.length).toBe(1);
        expect(row.spans[0]!.x1).toBeCloseTo(0, 6);
        expect(row.spans[0]!.x2).toBeCloseTo(100, 6);
      }
      const segs = scanlineSegments([sq1, sq2], 10, 0, rule);
      expect(segs.length).toBe(rows.length * 4);
    }
  });

  it('emits a single continuous corner-preserving closed path for wobbly solid fills', () => {
    const gen = rough.generator();
    const d = gen.rectangle(10, 20, 120, 80, {
      style: 'wobbly',
      fill: '#3b82f6',
      fillStyle: 'solid',
      roughness: 1.5,
      preserveVertices: true,
      seed: 42,
    });
    const fillLayer = d.layers.find((l) => l.role === 'fill');
    expect(fillLayer).toBeDefined();
    let moveCount = 0;
    let closeCount = 0;
    for (let i = 0; i < fillLayer!.ops.length; i++) {
      if (fillLayer!.ops[i] === OpCode.MOVE) moveCount++;
      if (fillLayer!.ops[i] === OpCode.CLOSE) closeCount++;
    }
    expect(moveCount).toBe(1);
    expect(closeCount).toBe(1);

    // Degenerate zero-length polygon edges should not emit stray CLOSE or invalid commands
    const degen = gen.polygon([[10, 10], [10, 10], [10, 10]], {
      style: 'wobbly',
      fill: '#f00',
      fillStyle: 'solid',
      seed: 1,
    });
    for (const layer of degen.layers) {
      if (layer.ops.length > 0) {
        expect(layer.ops[0]).toBe(OpCode.MOVE);
      }
    }
  });

  it('renders high-roughness closed marker outlines seamlessly with valid bounds and zero-alloc hatch lines', () => {
    const gen = rough.generator();
    const d = gen.circle(100, 100, 120, {
      style: 'marker',
      roughness: 2.0,
      strokeWidth: 3,
      fill: '#f97316',
      fillStyle: 'hachure',
      fillOptions: { gap: 8 },
      seed: 99,
    });
    const strokeLayer = d.layers.find((l) => l.role === 'stroke');
    const fillLayer = d.layers.find((l) => l.role === 'fill');
    expect(strokeLayer?.mode).toBe('fill');
    expect(fillLayer?.mode).toBe('fill');
    const b = getBounds(d);
    expect(b.width).toBeGreaterThan(115);
    expect(b.width).toBeLessThan(145);
    expect(b.height).toBeGreaterThan(115);
    expect(b.height).toBeLessThan(145);

    // Re-running with same seed produces bit-identical typed buffers
    const d2 = gen.circle(100, 100, 120, {
      style: 'marker',
      roughness: 2.0,
      strokeWidth: 3,
      fill: '#f97316',
      fillStyle: 'hachure',
      fillOptions: { gap: 8 },
      seed: 99,
    });
    expect(Array.from(d2.layers[0]!.coords)).toEqual(Array.from(d.layers[0]!.coords));
  });

  it('guards non-finite shadow3d depths and avoids overcrowding grazing straight walls', () => {
    const gen = rough.generator();
    const nanShadow = gen.rectangle(10, 10, 100, 60, {
      seed: 1,
      shadow3d: { depth: Number.NaN },
    });
    expect(nanShadow.layers.some((l) => l.role.startsWith('shadow'))).toBe(false);

    const infShadow = gen.rectangle(10, 10, 100, 60, {
      seed: 1,
      shadow3d: { depth: Number.POSITIVE_INFINITY },
    });
    expect(infShadow.layers.some((l) => l.role.startsWith('shadow'))).toBe(false);

    // Grazing 88-degree rectangle: bottom edge is 100px wide, right sliver is only ~3.5px perpendicular
    const grazing = gen.rectangle(0, 0, 100, 100, {
      style: 'normal',
      roughness: 0,
      seed: 1,
      shadow3d: { depth: 20, angle: 88, fillOptions: { gap: 6 } },
    });
    const shadowFill = grazing.layers.find((l) => l.role === 'shadow-fill');
    expect(shadowFill).toBeDefined();
    let lineCount = 0;
    for (let i = 0; i < shadowFill!.ops.length; i++) {
      if (shadowFill!.ops[i] === OpCode.MOVE) lineCount++;
    }
    // ~16 lines on the 100px bottom face + at most 2-3 lines on the 3.5px sliver (NOT 32!)
    expect(lineCount).toBeGreaterThanOrEqual(15);
    expect(lineCount).toBeLessThanOrEqual(21);
  });

  it('avoids IEEE-754 double-rounding tails in layerToPathData(precision)', () => {
    const ops = new Uint8Array([OpCode.MOVE, OpCode.LINE, OpCode.LINE]);
    const coords = new Float64Array([0.3, 0.6, 11.87, 68.32, -0.0001, 102.82]);
    const d1 = layerToPathData({ ops, coords }, 1);
    const d2 = layerToPathData({ ops, coords }, 2);
    expect(d1).toBe('M0.3 0.6L11.9 68.3L0 102.8');
    expect(d2).toBe('M0.3 0.6L11.87 68.32L0 102.82');
    expect(d2).not.toMatch(/\d{7,}/);
  });

  it('preserves shadow3d in serializeDrawable, validates malformed layers, and skips none layers in hitTest', () => {
    const gen = rough.generator();
    const d = gen.rectangle(20, 20, 100, 80, {
      seed: 11,
      fill: '#10b981',
      fillStyle: 'solid',
      shadow3d: { depth: 16, angle: 80, fill: '#333', fillOptions: { gap: 5 } },
    });
    const restored = deserializeDrawable(JSON.stringify(serializeDrawable(d)));
    expect(restored.options.shadow3d?.depth).toBe(16);
    expect(restored.options.shadow3d?.angle).toBe(80);
    expect(restored.options.shadow3d?.fillOptions?.gap).toBe(5);

    expect(() =>
      deserializeDrawable({
        version: 5,
        shape: 'rectangle',
        seed: 1,
        layers: [{} as never],
        options: {},
      }),
    ).toThrow(/Malformed serialized layer/);

    // Layer with color 'none' should not hit-test
    const ghost = {
      ...d,
      layers: d.layers.map((l) => ({ ...l, style: { ...l.style, color: 'none' } })),
    };
    expect(hitTest(ghost, 60, 60)).toBe(false);
  });

  it('handles huge negative and non-finite arc angles in O(1)', () => {
    const huge = canonicalArc(50, 50, 100, 100, -1e8, -1e8 + Math.PI, false);
    expect(huge.subpaths.length).toBe(1);
    const bad = canonicalArc(50, 50, 100, 100, Number.NEGATIVE_INFINITY, Math.PI, false);
    expect(bad.subpaths.length).toBe(0);
  });

  it('connects mixed-CTM arc/ellipse to open subpaths and preserves subpath order in RoughPath2D.addPath', () => {
    const opsRecorded: Array<{ op: string; args: unknown[] }> = [];
    const mockCtx = {
      canvas: { width: 200, height: 200 },
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 2,
      lineCap: 'butt',
      lineJoin: 'miter',
      save() {},
      restore() {},
      translate() {},
      setTransform() {},
      beginPath() { opsRecorded.push({ op: 'beginPath', args: [] }); },
      moveTo(x: number, y: number) { opsRecorded.push({ op: 'moveTo', args: [x, y] }); },
      lineTo(x: number, y: number) { opsRecorded.push({ op: 'lineTo', args: [x, y] }); },
      quadraticCurveTo(...a: unknown[]) { opsRecorded.push({ op: 'quad', args: a }); },
      bezierCurveTo(...a: unknown[]) { opsRecorded.push({ op: 'cubic', args: a }); },
      arc() {},
      ellipse() {},
      closePath() { opsRecorded.push({ op: 'closePath', args: [] }); },
      stroke() { opsRecorded.push({ op: 'stroke', args: [] }); },
      fill() { opsRecorded.push({ op: 'fill', args: [] }); },
      setLineDash() {},
    } as unknown as CanvasRenderingContext2D;

    const rctx = new RoughContext2D(mockCtx, { style: 'normal', roughness: 0, seed: 5 });
    rctx.beginPath();
    rctx.moveTo(0, 0);
    rctx.translate(50, 10);
    rctx.arc(0, 0, 20, 0, Math.PI);
    opsRecorded.length = 0;
    rctx.stroke();

    // Must be ONE continuous subpath: single moveTo(0,0), lineTo(70,10), then cubics
    const moves = opsRecorded.filter((c) => c.op === 'moveTo');
    const lines = opsRecorded.filter((c) => c.op === 'lineTo');
    const cubics = opsRecorded.filter((c) => c.op === 'cubic');
    expect(moves.length).toBe(1);
    expect(moves[0]!.args).toEqual([0, 0]);
    expect(lines.length).toBe(1);
    expect((lines[0]!.args[0] as number)).toBeCloseTo(70, 5);
    expect((lines[0]!.args[1] as number)).toBeCloseTo(10, 5);
    expect(cubics.length).toBe(2);

    // RoughPath2D.addPath flushes open subpath first so ordering is preserved
    const p = new RoughPath2D();
    p.moveTo(1, 2);
    p.lineTo(3, 4);
    const other = new RoughPath2D('M 10 20 L 30 40 Z');
    p.addPath(other);
    const sps = p.getSubpaths();
    expect(sps.length).toBe(2);
    expect(sps[0]!.coords[0]).toBe(1);
    expect(sps[1]!.coords[0]).toBe(10);
  });
});
