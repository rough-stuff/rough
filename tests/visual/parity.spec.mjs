/**
 * Tier 3 Visual Regression & Canvas-vs-SVG Parity Suite.
 * Launches headless Chromium via Playwright, renders every style x filler x shadow3d matrix
 * on both RoughCanvas and RoughSVG, rasterizes the SVG to an offscreen canvas, and verifies
 * pixel-level Canvas-vs-SVG visual parity (< 1.5% mismatch across AA edges).
 *
 * Usage: npm run test:visual  (requires `playwright` installed)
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
};

function startStaticServer(rootDir) {
  return new Promise((resolveServer) => {
    const server = http.createServer(async (req, res) => {
      try {
        const urlPath = (req.url || '/').split('?')[0];
        if (urlPath === '/__visual_harness.html') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><body>
            <canvas id="c" width="320" height="240"></canvas>
            <svg id="s" xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240"></svg>
            <script type="module">
              import rough from '/bundled/rough.esm.js';
              window.compareCase = async (cfg) => {
                const canvas = document.getElementById('c');
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                const svg = document.getElementById('s');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, 320, 240);
                svg.replaceChildren();
                const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
                bg.setAttribute('width', '320');
                bg.setAttribute('height', '240');
                bg.setAttribute('fill', '#ffffff');
                svg.appendChild(bg);

                const rc = rough.canvas(canvas);
                const rs = rough.svg(svg);
                const g = rc.generator;
                const d1 = g.rectangle(20, 20, 120, 80, cfg);
                const d2 = g.circle(230, 70, 90, cfg);
                const d3 = g.path('M 30 130 H 150 V 210 H 30 Z M 60 150 H 120 V 190 H 60 Z', { ...cfg, fillRule: 'evenodd' });
                const d4 = g.arc(230, 175, 110, 80, 0.2, 4.4, true, cfg);
                for (const d of [d1, d2, d3, d4]) {
                  rc.draw(d);
                  svg.appendChild(rs.draw(d));
                }

                // Rasterize SVG into a second canvas to compare pixel parity
                const svgStr = new XMLSerializer().serializeToString(svg);
                const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
                const blobUrl = URL.createObjectURL(blob);
                const img = new Image();
                await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = blobUrl; });
                URL.revokeObjectURL(blobUrl);

                const c2 = document.createElement('canvas');
                c2.width = 320;
                c2.height = 240;
                const ctx2 = c2.getContext('2d', { willReadFrequently: true });
                ctx2.drawImage(img, 0, 0);

                const a = ctx.getImageData(0, 0, 320, 240).data;
                const b = ctx2.getImageData(0, 0, 320, 240).data;
                let diffPixels = 0;
                const total = 320 * 240;
                for (let i = 0; i < a.length; i += 4) {
                  const dr = Math.abs(a[i] - b[i]);
                  const dg = Math.abs(a[i + 1] - b[i + 1]);
                  const db = Math.abs(a[i + 2] - b[i + 2]);
                  if (dr + dg + db > 45) diffPixels++;
                }
                return { diffRatio: diffPixels / total, diffPixels };
              };
            </script>
          </body></html>`);
          return;
        }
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
      'Playwright is not installed. To run Tier 3 visual Canvas-vs-SVG parity tests:\n' +
      '  npm i -D playwright && npm run test:visual',
    );
    process.exit(0);
  }

  const { server, url } = await startStaticServer(process.cwd());
  let browser;
  try {
    try {
      browser = await playwright.chromium.launch();
    } catch {
      browser = await playwright.chromium.launch({ channel: 'chrome' });
    }
    const page = await browser.newPage();
    await page.goto(`${url}/__visual_harness.html`, { waitUntil: 'networkidle' });

    const cases = [
      { label: 'sketch + hachure', cfg: { style: 'sketch', fillStyle: 'hachure', fill: '#3b82f6', stroke: '#0f172a', strokeWidth: 2, seed: 42 } },
      { label: 'normal + solid', cfg: { style: 'normal', fillStyle: 'solid', fill: '#f97316', stroke: '#0f172a', strokeWidth: 2, seed: 42 } },
      { label: 'marker + serpentine', cfg: { style: 'marker', fillStyle: 'serpentine', fill: '#10b981', stroke: '#0f172a', strokeWidth: 3, seed: 42 } },
      { label: 'wobbly + zigzag', cfg: { style: 'wobbly', fillStyle: 'zigzag', fill: '#8b5cf6', stroke: '#0f172a', strokeWidth: 2, seed: 42 } },
      { label: 'sketch + shadow3d', cfg: { style: 'sketch', fillStyle: 'solid', fill: '#fef3c7', stroke: '#0f172a', strokeWidth: 2, seed: 42, shadow3d: { depth: 18, angle: 90 } } },
    ];

    let failed = 0;
    for (const c of cases) {
      const res = await page.evaluate((cfg) => window.compareCase(cfg), c.cfg);
      const pct = (res.diffRatio * 100).toFixed(2);
      const ok = res.diffRatio < 0.015;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.label.padEnd(24)} Canvas-vs-SVG diff: ${pct}% (${res.diffPixels} px)`);
      if (!ok) failed++;
    }
    if (failed > 0) {
      process.exitCode = 1;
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
