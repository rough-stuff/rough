import { describe, expect, it } from 'vitest';
import roughV4 from '../../benchmarks/baselines/rough-v4.6.6.esm.js';
import rough, { getBounds, OpCode, RoughContext2D, RoughPath2D, toSVGString } from '../../src/index.js';
import { migrateV4Drawable, migrateV4Options, V4Drawable } from '../../src/migrate/index.js';

interface RecordedCall {
  op: string;
  args: unknown[];
}

function createMockCanvas2D(): { ctx: CanvasRenderingContext2D; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const rec = (op: string) => (...args: unknown[]) => {
    calls.push({ op, args });
  };
  const stack: Array<{ fillStyle: unknown; strokeStyle: unknown; lineWidth: number }> = [];
  const mock = {
    canvas: { width: 400, height: 300 },
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    lineDashOffset: 0,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowBlur: 0,
    shadowColor: 'rgba(0,0,0,0)',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    direction: 'inherit',
    filter: 'none',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'low',
    save() {
      stack.push({ fillStyle: mock.fillStyle, strokeStyle: mock.strokeStyle, lineWidth: mock.lineWidth });
      calls.push({ op: 'save', args: [] });
    },
    restore() {
      const s = stack.pop();
      if (s) {
        mock.fillStyle = s.fillStyle as string;
        mock.strokeStyle = s.strokeStyle as string;
        mock.lineWidth = s.lineWidth;
      }
      calls.push({ op: 'restore', args: [] });
    },
    translate: rec('translate'),
    scale: rec('scale'),
    rotate: rec('rotate'),
    transform: rec('transform'),
    setTransform: rec('setTransform'),
    beginPath: rec('beginPath'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    quadraticCurveTo: rec('quadraticCurveTo'),
    bezierCurveTo: rec('bezierCurveTo'),
    arc: rec('arc'),
    arcTo: rec('arcTo'),
    ellipse: rec('ellipse'),
    rect: rec('rect'),
    roundRect: rec('roundRect'),
    closePath: rec('closePath'),
    fill: rec('fill'),
    stroke: rec('stroke'),
    clearRect: rec('clearRect'),
    clip: rec('clip'),
    setLineDash: rec('setLineDash'),
    fillText: rec('fillText'),
    strokeText: rec('strokeText'),
    measureText: () => ({ width: 42 }),
    drawImage: rec('drawImage'),
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  return { ctx: mock as unknown as CanvasRenderingContext2D, calls };
}

describe('Phase 6: RoughPath2D & RoughContext2D', () => {
  it('captures exact path geometry in RoughPath2D (rect, roundRect, arc, arcTo, ellipse, SVG, addPath)', () => {
    const p = new RoughPath2D();
    p.rect(10, 20, 100, 50);
    p.roundRect(10, 90, 80, 40, [10, 5]);
    p.moveTo(200, 20);
    p.arcTo(250, 20, 250, 70, 20);
    p.closePath();

    const sps = p.getSubpaths();
    expect(sps.length).toBe(3);
    expect(sps[0]!.closed).toBe(true);
    expect(sps[1]!.closed).toBe(true);
    expect(Array.from(sps[1]!.ops)).toContain(OpCode.CUBIC);
    expect(Array.from(sps[2]!.ops)).toContain(OpCode.CUBIC);

    // SVG string constructor + addPath with affine transform
    const fromSvg = new RoughPath2D('M 0 0 L 10 0 L 10 10 Z');
    const combined = new RoughPath2D();
    combined.addPath(fromSvg, { a: 2, b: 0, c: 0, d: 2, e: 5, f: 10 });
    const csp = combined.getSubpaths()[0]!;
    expect(csp.coords[0]).toBe(5);
    expect(csp.coords[1]).toBe(10);
    expect(csp.coords[2]).toBe(25);
    expect(csp.coords[3]).toBe(10);
  });

  it('tracks save/restore state stack, CTM transforms, dashes, and animation frame-seed stability', () => {
    const { ctx: native1, calls: calls1 } = createMockCanvas2D();
    const rctx = rough.context2d(native1, { seed: 42, roughness: 1, fillStyle: 'hachure' });

    // Frame 1
    rctx.resetFrameSeed();
    rctx.fillStyle = '#3b82f6';
    rctx.strokeStyle = '#111';
    rctx.lineWidth = 2;
    rctx.fillRect(10, 10, 80, 60);
    rctx.strokeRect(10, 10, 80, 60);
    const frame1Coords = calls1
      .filter((c) => c.op === 'bezierCurveTo' || c.op === 'moveTo')
      .map((c) => c.args);

    // Frame 2 with resetFrameSeed() -> bit-identical coordinates (zero animation boil!)
    calls1.length = 0;
    rctx.resetFrameSeed();
    rctx.fillRect(10, 10, 80, 60);
    rctx.strokeRect(10, 10, 80, 60);
    const frame2Coords = calls1
      .filter((c) => c.op === 'bezierCurveTo' || c.op === 'moveTo')
      .map((c) => c.args);

    expect(frame1Coords.length).toBeGreaterThan(4);
    expect(frame2Coords).toEqual(frame1Coords);

    // save()/restore() restores CTM, roughOptions, and lineDash
    rctx.setLineDash([5, 3]);
    rctx.save();
    rctx.translate(50, 20);
    rctx.scale(2, 2);
    rctx.setRoughOptions({ style: 'wobbly', roughness: 2 });
    rctx.setLineDash([10, 2]);
    expect(rctx.getRoughOptions().style).toBe('wobbly');
    expect(rctx.getLineDash()).toEqual([10, 2]);
    rctx.restore();
    expect(rctx.getRoughOptions().style).toBeUndefined();
    expect(rctx.getLineDash()).toEqual([5, 3]);
  });

  it('supports mixed-CTM paths, RoughPath2D fill/stroke, and native passthroughs', () => {
    const { ctx: native, calls } = createMockCanvas2D();
    const rctx = new RoughContext2D(native, { seed: 7, style: 'marker', fillStyle: 'solid' });

    // Mixed CTM inside a single path -> switches to device space during draw and restores
    rctx.beginPath();
    rctx.moveTo(0, 0);
    rctx.translate(40, 20);
    rctx.lineTo(60, 0);
    rctx.stroke();
    expect(calls.some((c) => c.op === 'setTransform' && c.args[0] === 1 && c.args[4] === 0)).toBe(true);
    expect(calls.some((c) => c.op === 'fill')).toBe(true); // marker outputs mode: 'fill'

    // RoughPath2D direct fill & stroke + fillText passthrough
    calls.length = 0;
    const rp = new RoughPath2D('M 10 10 H 90 V 60 H 10 Z');
    rctx.fillStyle = '#f97316';
    rctx.fill(rp, 'evenodd');
    rctx.fillText('Hello', 20, 40);
    expect(calls.some((c) => c.op === 'fill' && c.args[0] === 'evenodd')).toBe(true);
    expect(calls.some((c) => c.op === 'fillText' && c.args[0] === 'Hello')).toBe(true);
  });
});

describe('Phase 6: v4.6.6 Migration Helpers (migrateV4Options & migrateV4Drawable)', () => {
  it('maps deprecated v4 flat options into v5 RoughOptions accurately', () => {
    const v5Opts = migrateV4Options({
      roughness: 1.5,
      bowing: 2.5,
      stroke: '#222',
      strokeWidth: 3,
      fill: '#f00',
      fillStyle: 'zigzag-line',
      fillWeight: 2,
      hachureAngle: -30,
      hachureGap: 6,
      dashOffset: 8,
      dashGap: 4,
      disableMultiStroke: true,
      strokeLineDash: [4, 2],
      strokeLineDashOffset: 1,
      fillLineDash: [3, 3],
      fillLineDashOffset: 2,
      fixedDecimalPlaceDigits: 2,
      simplification: 0.5,
      seed: 123,
    });

    expect(v5Opts).toEqual({
      roughness: 1.5,
      seed: 123,
      stroke: '#222',
      strokeWidth: 3,
      strokeDash: [4, 2],
      strokeDashOffset: 1,
      fill: '#f00',
      fillStyle: 'zigzag',
      fillWeight: 2,
      fillDash: [3, 3],
      fillDashOffset: 2,
      precision: 2,
      simplification: 2,
      fillOptions: { angle: -60, gap: 6, dashLength: 8, dashGap: 4 },
      styleOptions: { bowing: 2.5, strokes: 1 },
    });

    // v4 hachureAngle (0° = vertical, 90° = horizontal, -41° = -49° from horizontal) converts accurately
    expect(migrateV4Options({ hachureAngle: 0 }).fillOptions?.angle).toBe(90);
    expect(migrateV4Options({ hachureAngle: 90 }).fillOptions?.angle).toBe(0);
    expect(migrateV4Options({ hachureAngle: -41 }).fillOptions?.angle).toBe(-49);
    expect(migrateV4Options({ hachureAngle: 45 }).fillOptions?.angle).toBe(45);

    // v4 sentinel values (-1, seed: 0) are cleaned up
    const clean = migrateV4Options({ hachureGap: -1, fillWeight: -1, seed: 0 });
    expect(clean.seed).toBeUndefined();
    expect(clean.fillWeight).toBeUndefined();
    expect(clean.fillOptions).toBeUndefined();
  });

  it('losslessly migrates real Drawables produced by frozen rough-v4.6.6.esm.js', () => {
    const gen4 = roughV4.generator();
    const v4Shapes: V4Drawable[] = [
      gen4.rectangle(10, 20, 120, 80, { seed: 42, fill: '#f97316', fillStyle: 'hachure', hachureGap: 6 }),
      gen4.ellipse(100, 100, 140, 90, { seed: 43, fill: '#3b82f6', fillStyle: 'solid', strokeWidth: 2 }),
      gen4.polygon([[0, 0], [100, 0], [50, 80]], { seed: 44, fill: '#10b981', fillStyle: 'solid' }),
      gen4.path('M 10 10 L 90 10 L 90 90 L 10 90 Z', { seed: 45, fill: '#8b5cf6', fillStyle: 'cross-hatch' }),
    ];

    for (const old of v4Shapes) {
      const migrated = migrateV4Drawable(old);
      expect(migrated.version).toBe(5);
      expect(migrated.layers.length).toBe(old.sets.length);
      for (let i = 0; i < migrated.layers.length; i++) {
        expect(migrated.layers[i]!.ops).toBeInstanceOf(Uint8Array);
        expect(migrated.layers[i]!.coords).toBeInstanceOf(Float64Array);
        expect(migrated.layers[i]!.ops.length).toBe(old.sets[i]!.ops.length);
      }
      // Works seamlessly with all v5 utilities (getBounds, toSVGString)
      const bounds = getBounds(migrated);
      expect(bounds.width).toBeGreaterThan(50);
      expect(toSVGString(migrated)).toContain('<path');
    }
  });
});
