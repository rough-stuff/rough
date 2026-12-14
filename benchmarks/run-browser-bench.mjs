/**
 * Headless Playwright runner for benchmarks/browser.html.
 * Serves the repository root on an ephemeral local port, executes window.runBenchmarks(),
 * and prints a formatted v4.6.6 vs. v5 Canvas2D & SVG speedup table.
 *
 * Usage: npm run bench:browser  (requires `playwright` installed as a devDependency or globally)
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

function startStaticServer(rootDir) {
  return new Promise((resolveServer) => {
    const server = http.createServer(async (req, res) => {
      try {
        const urlPath = (req.url || '/').split('?')[0];
        const filePath = resolve(rootDir, '.' + urlPath);
        if (!filePath.startsWith(rootDir + sep) && filePath !== rootDir) {
          res.writeHead(403).end('Forbidden');
          return;
        }
        const data = await readFile(filePath);
        res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404).end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function main() {
  let playwright;
  try {
    playwright = await import('playwright');
  } catch {
    console.log(
      'Playwright is not installed. To run headless browser benchmarks:\n' +
      '  npm i -D playwright && npm run bench:browser\n' +
      'Or run interactively in your browser via:\n' +
      '  npm run demo  (then open /benchmarks/browser.html)',
    );
    process.exit(0);
  }

  const rootDir = process.cwd();
  const { server, url } = await startStaticServer(rootDir);
  let browser;
  try {
    try {
      browser = await playwright.chromium.launch();
    } catch {
      browser = await playwright.chromium.launch({ channel: 'chrome' });
    }
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.goto(`${url}/benchmarks/browser.html`, { waitUntil: 'networkidle' });
    const results = await page.evaluate(() => window.runBenchmarks());

    console.log('\n=== Rough.js v4.6.6 vs. v5 Headless Browser Benchmark ===\n');
    console.log(
      'Workload'.padEnd(46) +
      'v4.6.6 (ms)'.padStart(13) +
      'v5 (ms)'.padStart(11) +
      'Speedup'.padStart(10) +
      '  Notes',
    );
    console.log('-'.repeat(100));
    for (const r of results) {
      console.log(
        r.name.padEnd(46) +
        r.v4Ms.toFixed(2).padStart(13) +
        r.v5Ms.toFixed(2).padStart(11) +
        `${r.speedup.toFixed(2)}x`.padStart(10) +
        `  ${r.notes}`,
      );
    }
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
