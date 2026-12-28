import { normalizePathData } from '../src/path-normalize';

function check(actual: string, expected: string, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

check(normalizePathData('M       10 10'), 'M 10 10', 'collapses repeated spaces');
check(normalizePathData('M0\t0\r\nL 10   10'), 'M0 0 L 10 10', 'collapses tabs and CRLF');
check(normalizePathData('L 10 - 5'), 'L 10 -5', 'removes whitespace after a minus sign');
check(normalizePathData('M0 0 L/(ss)/g 10 10'), 'M0 0 L/(ss)/g 10 10', 'does not remove literal text');

console.log('path normalization tests passed');
