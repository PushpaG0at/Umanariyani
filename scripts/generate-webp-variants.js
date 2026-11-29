/**
 * UMANARAYNI AYURVEDA — One-time Responsive WebP Variant Generator
 * Uses local headless Chromium <canvas> to convert static PNG/JPEG assets in public/images/
 * into -400w.webp and -800w.webp variants without overwriting originals or external tooling.
 * Usage: node scripts/generate-webp-variants.js
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const IMG_DIR = path.join(ROOT_DIR, 'public', 'images');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
].filter(Boolean);

const SKIP_FILES = new Set(['phonepe-qr.jpg', 'qr-code.jpg']);

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chrome/Edge executable found.');
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => resolve(JSON.parse(b)));
    }).on('error', reject);
  });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 1;
    this.pending = new Map();
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
      this.ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data.toString());
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message));
          else res(msg.result);
        }
      });
    });
  }
  eval(expression) {
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true }
      }));
    });
  }
  close() {
    try { this.ws.close(); } catch (_) {}
  }
}

async function run() {
  const files = fs.readdirSync(IMG_DIR)
    .filter((f) => /\.(png|jpe?g)$/i.test(f) && !SKIP_FILES.has(f.toLowerCase()));

  if (files.length === 0) {
    console.log('No source images found.');
    return;
  }

  const chromePath = findChrome();
  const userDataDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'webp-gen-'));
  const chromeProc = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let cdpWsUrl = '';
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Chrome startup timeout')), 15000);
      const onData = (d) => {
        const m = d.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(t);
          cdpWsUrl = m[1];
          resolve();
        }
      };
      chromeProc.stderr.on('data', onData);
      chromeProc.stdout.on('data', onData);
    });

    const targets = await httpGetJson(cdpWsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list'));
    const tab = targets.find((x) => x.type === 'page') || targets[0];
    const cdp = new CDP(tab.webSocketDebuggerUrl);
    await cdp.connect();

    const manifest = {};
    let totalBeforeKB = 0;
    let total400KB = 0;

    for (const file of files) {
      const fullPath = path.join(IMG_DIR, file);
      const ext = path.extname(file).toLowerCase();
      const base = file.slice(0, -ext.length);
      const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
      const origBytes = fs.statSync(fullPath).size;
      const dataUri = `data:${mime};base64,${fs.readFileSync(fullPath).toString('base64')}`;

      const result = await cdp.eval(`(async () => {
        const img = new Image();
        img.src = ${JSON.stringify(dataUri)};
        await img.decode();
        const nw = img.naturalWidth;
        const nh = img.naturalHeight;

        const encode = (maxW, quality) => {
          const scale = nw > maxW ? (maxW / nw) : 1;
          const w = Math.max(1, Math.round(nw * scale));
          const h = Math.max(1, Math.round(nh * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          return {
            w,
            h,
            dataUrl: canvas.toDataURL('image/webp', quality)
          };
        };

        return {
          naturalWidth: nw,
          naturalHeight: nh,
          v400: encode(400, 0.80),
          v800: encode(800, 0.82)
        };
      })()`);

      if (!result || !result.result || !result.result.value) {
        throw new Error(`Failed converting ${file}`);
      }
      const val = result.result.value;
      const buf400 = Buffer.from(val.v400.dataUrl.split(',')[1], 'base64');
      const buf800 = Buffer.from(val.v800.dataUrl.split(',')[1], 'base64');

      fs.writeFileSync(path.join(IMG_DIR, `${base}-400w.webp`), buf400);
      fs.writeFileSync(path.join(IMG_DIR, `${base}-800w.webp`), buf800);

      manifest[file] = {
        origWidth: val.naturalWidth,
        origHeight: val.naturalHeight,
        origKB: Math.round(origBytes / 1024),
        w400KB: Math.round(buf400.length / 1024),
        w800KB: Math.round(buf800.length / 1024)
      };

      totalBeforeKB += origBytes / 1024;
      total400KB += buf400.length / 1024;
      console.log(
        `${file.padEnd(28)} ${String(manifest[file].origKB).padStart(4)}KB -> 400w: ${String(manifest[file].w400KB).padStart(3)}KB | 800w: ${String(manifest[file].w800KB).padStart(3)}KB (${val.naturalWidth}x${val.naturalHeight})`
      );
    }

    fs.writeFileSync(path.join(IMG_DIR, 'webp-manifest.json'), JSON.stringify(manifest, null, 2));
    console.log(`\nConverted ${files.length} images. Total original=${Math.round(totalBeforeKB)}KB -> total 400w=${Math.round(total400KB)}KB`);
    cdp.close();
  } finally {
    try { chromeProc.kill(); } catch (_) {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error('WebP generation failed:', err);
  process.exit(1);
});
