import { OpCode, OpCodeValue } from './types.js';

export { OpCode };
export type { OpCodeValue };

/** Number of Float64 coordinates consumed by each OpCode. */
export const OP_ARITY: readonly number[] = [2, 2, 4, 6, 0];

export interface OpBuffer {
  readonly ops: Uint8Array;
  readonly coords: Float64Array;
}

/**
 * Growable typed-array command buffer builder.
 * Emits tightly sliced Uint8Array + Float64Array views with zero slack bytes on build().
 */
export class OpBufferBuilder {
  private ops: Uint8Array;
  private coords: Float64Array;
  private opLen = 0;
  private coordLen = 0;

  constructor(initialOps = 32, initialCoords = 128) {
    this.ops = new Uint8Array(initialOps);
    this.coords = new Float64Array(initialCoords);
  }

  get isEmpty(): boolean {
    return this.opLen === 0;
  }

  get opCount(): number {
    return this.opLen;
  }

  get coordCount(): number {
    return this.coordLen;
  }

  private ensureOps(extra: number): void {
    const needed = this.opLen + extra;
    if (needed <= this.ops.length) {
      return;
    }
    let nextCap = this.ops.length * 2;
    while (nextCap < needed) {
      nextCap *= 2;
    }
    const next = new Uint8Array(nextCap);
    next.set(this.ops.subarray(0, this.opLen));
    this.ops = next;
  }

  private ensureCoords(extra: number): void {
    const needed = this.coordLen + extra;
    if (needed <= this.coords.length) {
      return;
    }
    let nextCap = this.coords.length * 2;
    while (nextCap < needed) {
      nextCap *= 2;
    }
    const next = new Float64Array(nextCap);
    next.set(this.coords.subarray(0, this.coordLen));
    this.coords = next;
  }

  moveTo(x: number, y: number): this {
    this.ensureOps(1);
    this.ensureCoords(2);
    this.ops[this.opLen++] = OpCode.MOVE;
    this.coords[this.coordLen++] = x;
    this.coords[this.coordLen++] = y;
    return this;
  }

  lineTo(x: number, y: number): this {
    this.ensureOps(1);
    this.ensureCoords(2);
    this.ops[this.opLen++] = OpCode.LINE;
    this.coords[this.coordLen++] = x;
    this.coords[this.coordLen++] = y;
    return this;
  }

  quadTo(cx: number, cy: number, x: number, y: number): this {
    this.ensureOps(1);
    this.ensureCoords(4);
    this.ops[this.opLen++] = OpCode.QUAD;
    const c = this.coords;
    let i = this.coordLen;
    c[i++] = cx;
    c[i++] = cy;
    c[i++] = x;
    c[i++] = y;
    this.coordLen = i;
    return this;
  }

  cubicTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): this {
    this.ensureOps(1);
    this.ensureCoords(6);
    this.ops[this.opLen++] = OpCode.CUBIC;
    const c = this.coords;
    let i = this.coordLen;
    c[i++] = c1x;
    c[i++] = c1y;
    c[i++] = c2x;
    c[i++] = c2y;
    c[i++] = x;
    c[i++] = y;
    this.coordLen = i;
    return this;
  }

  closePath(): this {
    this.ensureOps(1);
    this.ops[this.opLen++] = OpCode.CLOSE;
    return this;
  }

  append(ops: Uint8Array, coords: Float64Array): this {
    if (ops.length === 0) {
      return this;
    }
    this.ensureOps(ops.length);
    this.ensureCoords(coords.length);
    this.ops.set(ops, this.opLen);
    this.coords.set(coords, this.coordLen);
    this.opLen += ops.length;
    this.coordLen += coords.length;
    return this;
  }

  reset(): void {
    this.opLen = 0;
    this.coordLen = 0;
  }

  build(): OpBuffer {
    return {
      ops: this.opLen === this.ops.length ? this.ops : this.ops.slice(0, this.opLen),
      coords: this.coordLen === this.coords.length ? this.coords : this.coords.slice(0, this.coordLen),
    };
  }
}

export function validateOpBuffer(ops: Uint8Array, coords: Float64Array): boolean {
  let expectedCoords = 0;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op > OpCode.CLOSE) {
      return false;
    }
    expectedCoords += OP_ARITY[op]!;
  }
  return expectedCoords === coords.length;
}

/** Structural subset of CanvasRenderingContext2D / OffscreenCanvasRenderingContext2D / Path2D. */
export interface CanvasPathTarget {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  closePath(): void;
}

/** Replay a packed OpCode + Float64Array command buffer into any Canvas2D context or Path2D. */
export function replayOpsToPath(target: CanvasPathTarget, ops: Uint8Array, coords: Float64Array): void {
  let ci = 0;
  for (let i = 0; i < ops.length; i++) {
    switch (ops[i]) {
      case OpCode.MOVE:
        target.moveTo(coords[ci++]!, coords[ci++]!);
        break;
      case OpCode.LINE:
        target.lineTo(coords[ci++]!, coords[ci++]!);
        break;
      case OpCode.QUAD:
        target.quadraticCurveTo(coords[ci++]!, coords[ci++]!, coords[ci++]!, coords[ci++]!);
        break;
      case OpCode.CUBIC:
        target.bezierCurveTo(
          coords[ci++]!,
          coords[ci++]!,
          coords[ci++]!,
          coords[ci++]!,
          coords[ci++]!,
          coords[ci++]!,
        );
        break;
      case OpCode.CLOSE:
        target.closePath();
        break;
    }
  }
}
