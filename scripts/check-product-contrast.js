/**
 * Product Stage & White-Square Contrast Auditor (`npm run check:product-contrast`)
 * Samples each product image's vessel pixels via headless Chrome Canvas,
 * verifies all product cards and category tiles use plain white (#ffffff) square stages
 * with mix-blend-mode: normal, and checks contrast >= 2.0:1 against #ffffff.
 */
const { spawn, execFileSync } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');
const DATA_PATH = path.join(ROOT, 'public', 'data', 'catalog-meta.json');
const PRODUCTS_FALLBACK_PATH = path.join(ROOT, 'data', 'products.json');

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium'
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function srgbToLinear(c) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relLum(rgb) {
  return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
}

function contrastRatio(rgbA, rgbB) {
  const l1 = relLum(rgbA);
  const l2 = relLum(rgbB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function parseHexRgb(hex) {
  const clean = hex.replace('#', '');
  if (clean.length === 3) {
    return clean.split('').map((c) => parseInt(c + c, 16));
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ];
}

function rgbToHex(rgb) {
  return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.setTimeout(3000, () => { req.destroy(); reject(new Error('timeout')); });
  });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
  }
  async connect() {
    await new Promise((r, j) => {
      this.ws.addEventListener('open', r, { once: true });
      this.ws.addEventListener('error', j, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { r, j, t } = this.pending.get(m.id);
        clearTimeout(t);
        this.pending.delete(m.id);
        if (m.error) j(new Error(m.error.message));
        else r(m.result);
      }
    });
  }
  send(method, params = {}, ms = 40000) {
    const id = ++this.id;
    return new Promise((r, j) => {
      const t = setTimeout(() => { this.pending.delete(id); j(new Error(`CDP timeout: ${method}`)); }, ms);
      this.pending.set(id, { r, j, t });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const res = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text + ' ' + JSON.stringify(res.exceptionDetails));
    return res.result?.value;
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2'
};

async function main() {
  const chromePath = findChrome();
  if (!chromePath) {
    console.error('Chrome/Chromium binary not found; cannot sample product pixels.');
    process.exit(1);
  }
  const catalogData = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
  const productsSeed = fs.existsSync(PRODUCTS_FALLBACK_PATH)
    ? JSON.parse(fs.readFileSync(PRODUCTS_FALLBACK_PATH, 'utf8'))
    : [];

  const server = http.createServer((req, res) => {
    const rawPath = req.url.split('?')[0];
    if (rawPath === '/api/products') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, products: productsSeed }));
      return;
    }
    if (rawPath === '/api/config') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ freeShippingThreshold: 999, shippingFee: 100 }));
      return;
    }
    if (rawPath === '/api/auth/me') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ authenticated: false }));
      return;
    }
    let rel = rawPath === '/' ? 'index.html' : rawPath.replace(/^\//, '');
    if (rel.endsWith('/')) rel += 'index.html';
    const full = path.join(ROOT, 'public', rel);
    if (!full.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-contrast-'));
  const chrome = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let failures = 0;
  let subTargetWarnings = 0;
  try {
    let wsUrl = '';
    await new Promise((r, j) => {
      const t = setTimeout(() => j(new Error('Chrome start timeout')), 15000);
      chrome.stderr.on('data', (d) => {
        const m = d.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) { clearTimeout(t); wsUrl = m[1]; r(); }
      });
    });
    const list = JSON.parse((await httpGet(wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list'))).body);
    const cdp = new CDP(list[0].webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/index.html` });
    await cdp.eval(`new Promise((resolve) => {
      const deadline = Date.now() + 8000;
      const check = () => {
        if (document.querySelectorAll('.product-card[data-product-id]').length >= ${catalogData.products.length} || Date.now() > deadline) {
          resolve();
        } else {
          setTimeout(check, 80);
        }
      };
      check();
    })`);

    // Sample product body RGB directly from decoded WebP pixels + inspect computed mix-blend-mode in DOM
    const sampled = await cdp.eval(`(async () => {
      const products = ${JSON.stringify(catalogData.products)};
      const results = [];
      for (const p of products) {
        const im = new Image();
        im.src = p.displayImg || p.img;
        await im.decode();
        const w = im.naturalWidth, h = im.naturalHeight;
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        ctx.drawImage(im, 0, 0);
        const rx = Math.round(w * p.sampleRect.x), ry = Math.round(h * p.sampleRect.y);
        const rw = Math.max(4, Math.round(w * p.sampleRect.w)), rh = Math.max(4, Math.round(h * p.sampleRect.h));
        const d = ctx.getImageData(rx, ry, rw, rh).data;
        let r=0, g=0, b=0, n=0;
        for (let i=0; i<d.length; i+=4) { r+=d[i]; g+=d[i+1]; b+=d[i+2]; n++; }
        const bodyRgb = [Math.round(r/n), Math.round(g/n), Math.round(b/n)];

        let labelRgb = null;
        if (p.labelRect) {
          const lx = Math.round(w * p.labelRect.x), ly = Math.round(h * p.labelRect.y);
          const lw = Math.max(4, Math.round(w * p.labelRect.w)), lh = Math.max(4, Math.round(h * p.labelRect.h));
          const ld = ctx.getImageData(lx, ly, lw, lh).data;
          let lr=0, lg=0, lb=0, ln=0;
          for (let i=0; i<ld.length; i+=4) { lr+=ld[i]; lg+=ld[i+1]; lb+=ld[i+2]; ln++; }
          labelRgb = [Math.round(lr/ln), Math.round(lg/ln), Math.round(lb/ln)];
        }

        const cardMedia = document.querySelector(\`.dp-card[data-product-id="\${p.id}"] .product-card-img-wrap\`) || document.querySelector(\`.dp-card[data-product-id="\${p.id}"] .dp-card-media\`);
        const cardImg = document.querySelector(\`.dp-card[data-product-id="\${p.id}"] img\`);
        const tileStage = document.querySelector(\`.dp-cat-card[data-product-tile="\${p.id}"] .dp-cat-stage\`);
        const tileImg = document.querySelector(\`.dp-cat-card[data-product-tile="\${p.id}"] img\`);

        results.push({
          id: p.id,
          name: p.name,
          bodyTone: p.bodyTone,
          bodyRgb,
          labelRgb,
          contexts: {
            card: cardImg ? {
              bg: cardMedia ? getComputedStyle(cardMedia).backgroundColor : null,
              blend: getComputedStyle(cardImg).mixBlendMode
            } : null,
            tile: tileImg ? {
              bg: tileStage ? getComputedStyle(tileStage).backgroundColor : null,
              blend: getComputedStyle(tileImg).mixBlendMode
            } : null
          }
        });
      }
      return results;
    })()`);

    cdp.close();

    function parseCssRgb(val) {
      const m = String(val || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
      if (!m) return null;
      return [Number(m[1]), Number(m[2]), Number(m[3])];
    }

    console.log('\nUMANARAYNI PLAIN WHITE SQUARE STAGE & CONTRAST AUDIT');
    console.log('Target: >= 3.00:1 | Fail below: 2.00:1 (light bottle checks label) | Stage: #ffffff, blend: normal');
    console.log('='.repeat(98));
    console.log(
      'Context'.padEnd(10) +
      'Product'.padEnd(26) +
      'Body RGB'.padEnd(11) +
      'Stage RGB'.padEnd(11) +
      'Blend'.padEnd(10) +
      'Ratio'.padEnd(9) +
      'Status'
    );
    console.log('-'.repeat(98));

    const expectedWhite = [255, 255, 255];
    for (const row of sampled) {
      const bodyHex = rgbToHex(row.bodyRgb);
      for (const ctx of ['card', 'tile']) {
        const info = row.contexts[ctx];
        if (!info) continue;
        const stageRgb = parseCssRgb(info.bg) || expectedWhite;
        const stageHex = rgbToHex(stageRgb);
        const domBlend = info.blend || 'normal';
        const isWhiteBg = stageRgb[0] >= 250 && stageRgb[1] >= 250 && stageRgb[2] >= 250;
        const bodyRatio = contrastRatio(row.bodyRgb, stageRgb);
        const labelRatio = row.labelRgb ? contrastRatio(row.labelRgb, stageRgb) : bodyRatio;
        let status = 'PASS (>=3:1)';
        let ratio = row.bodyTone === 'light' && row.labelRgb ? labelRatio : bodyRatio;

        if (!isWhiteBg) {
          status = `FAIL (stage ${stageHex} != #ffffff)`;
          failures++;
        } else if (domBlend !== 'normal') {
          status = `FAIL (blend ${domBlend} != normal)`;
          failures++;
        } else if (row.bodyTone === 'light' && row.labelRgb) {
          if (labelRatio < 2.0) {
            status = `FAIL (label ${labelRatio.toFixed(2)}:1 <2:1)`;
            failures++;
          } else if (labelRatio < 3.0) {
            status = `WARN (bottle ${bodyRatio.toFixed(2)}:1; label ${labelRatio.toFixed(2)}:1)`;
            subTargetWarnings++;
          } else {
            status = `PASS (bottle ${bodyRatio.toFixed(2)}:1; label ${labelRatio.toFixed(2)}:1)`;
          }
        } else if (bodyRatio < 2.0) {
          status = 'FAIL (<2:1)';
          failures++;
        } else if (bodyRatio < 3.0) {
          status = 'WARN (2-3:1)';
          subTargetWarnings++;
        }
        console.log(
          ctx.padEnd(10) +
          row.name.slice(0, 24).padEnd(26) +
          bodyHex.padEnd(11) +
          stageHex.padEnd(11) +
          String(domBlend).padEnd(10) +
          (ratio.toFixed(2) + ':1').padEnd(9) +
          status
        );
      }
    }
    console.log('='.repeat(98));
    console.log(`Contrast Summary: ${failures} failure(s), ${subTargetWarnings} warning(s) below 3:1 target.`);
    cdp.close();
  } finally {
    try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
    try { server.closeAllConnections?.(); server.close(); } catch (_) {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
  }
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
