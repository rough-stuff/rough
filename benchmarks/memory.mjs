/**
 * Memory & GC Allocation Comparison: Rough.js v4.6.6 vs v5
 * Run with: node --expose-gc benchmarks/memory.mjs
 */
import roughV4 from './baselines/rough-v4.6.6.esm.js';
import roughV5 from '../bundled/rough.esm.js';

if (typeof globalThis.gc !== 'function') {
  console.error('Run this script with: node --expose-gc benchmarks/memory.mjs');
  process.exit(1);
}

function forceGC() {
  globalThis.gc();
  globalThis.gc();
}

function fmtMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function measureRetained(label, fn) {
  forceGC();
  const before = process.memoryUsage().heapUsed;
  const retained = fn();
  forceGC();
  const after = process.memoryUsage().heapUsed;
  const delta = Math.max(0, after - before);
  // Keep reference alive past measurement
  if (retained.length === -1) console.log(retained.length);
  return { label, delta, perShape: delta / retained.length };
}

function measureTransient(label, count, fn) {
  forceGC();
  const t0 = performance.now();
  let sink = 0;
  for (let i = 0; i < count; i++) {
    sink += fn(i);
  }
  const ms = performance.now() - t0;
  return { label, ms, opsPerSec: Math.round((count / ms) * 1000), sink };
}

const gen4 = roughV4.generator();
const gen5 = roughV5.generator();

console.log('=== Rough.js Memory & Allocation Benchmark (v4.6.6 vs v5) ===\n');

// Test 1: Retained heap for 1,000 filled rectangles (solid)
const retSolid4 = measureRetained('v4.6.6 (1,000 solid rects)', () =>
  Array.from({ length: 1000 }, (_, i) =>
    gen4.rectangle(10, 10, 160, 100, { roughness: 1, seed: i + 1, fill: '#f97316', fillStyle: 'solid' }),
  ),
);
const retSolid5 = measureRetained('v5     (1,000 solid rects)', () =>
  Array.from({ length: 1000 }, (_, i) =>
    gen5.rectangle(10, 10, 160, 100, { roughness: 1, seed: i + 1, fill: '#f97316', fillStyle: 'solid' }),
  ),
);

console.log('1) Retained Heap — 1,000 Solid Rectangles:');
console.log(`   ${retSolid4.label}: ${fmtMB(retSolid4.delta)} (${Math.round(retSolid4.perShape)} B/shape)`);
console.log(`   ${retSolid5.label}: ${fmtMB(retSolid5.delta)} (${Math.round(retSolid5.perShape)} B/shape)`);
if (retSolid5.delta > 0) {
  console.log(`   Reduction: ${(retSolid4.delta / retSolid5.delta).toFixed(2)}x smaller\n`);
}

// Test 2: Retained heap for 500 hachured rectangles (if hachure is registered in v5)
let hasHachure = false;
try {
  gen5.rectangle(0, 0, 20, 20, { fill: '#f00', fillStyle: 'hachure', seed: 1 });
  hasHachure = true;
} catch {
  hasHachure = false;
}

if (hasHachure) {
  const retHach4 = measureRetained('v4.6.6 (500 hachured rects, gap=4)', () =>
    Array.from({ length: 500 }, (_, i) =>
      gen4.rectangle(10, 10, 200, 150, { roughness: 1, seed: i + 1, fill: '#3b82f6', fillStyle: 'hachure', hachureGap: 4 }),
    ),
  );
  const retHach5 = measureRetained('v5     (500 hachured rects, gap=4)', () =>
    Array.from({ length: 500 }, (_, i) =>
      gen5.rectangle(10, 10, 200, 150, { roughness: 1, seed: i + 1, fill: '#3b82f6', fillStyle: 'hachure', fillOptions: { gap: 4 } }),
    ),
  );
  console.log('2) Retained Heap — 500 Hachured Rectangles (200x150, gap=4):');
  console.log(`   ${retHach4.label}: ${fmtMB(retHach4.delta)} (${Math.round(retHach4.perShape)} B/shape)`);
  console.log(`   ${retHach5.label}: ${fmtMB(retHach5.delta)} (${Math.round(retHach5.perShape)} B/shape)`);
  if (retHach5.delta > 0) {
    console.log(`   Reduction: ${(retHach4.delta / retHach5.delta).toFixed(2)}x smaller\n`);
  }
}

// Test 3: Transient throughput over 10,000 shapes
const tr4 = measureTransient('v4.6.6 (10,000 rectangles)', 10000, (i) =>
  gen4.rectangle(10, 10, 160, 100, { roughness: 1, seed: i + 1 }).sets.length,
);
const tr5 = measureTransient('v5     (10,000 rectangles)', 10000, (i) =>
  gen5.rectangle(10, 10, 160, 100, { roughness: 1, seed: i + 1 }).layers.length,
);
console.log('3) Transient Throughput — 10,000 Rectangle Generations:');
console.log(`   ${tr4.label}: ${tr4.ms.toFixed(1)} ms (${tr4.opsPerSec.toLocaleString()} ops/s)`);
console.log(`   ${tr5.label}: ${tr5.ms.toFixed(1)} ms (${tr5.opsPerSec.toLocaleString()} ops/s)`);
console.log(`   Speedup: ${(tr4.ms / tr5.ms).toFixed(2)}x faster`);
