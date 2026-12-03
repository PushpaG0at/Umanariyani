/**
 * UMANARAYNI AYURVEDA — RESPONSIVE WEBP VARIANT GENERATOR SERVICE
 * Non-destructively generates -400w.webp and -800w.webp sidecars alongside uploaded
 * or static PNG/JPEG images without altering or overwriting original assets.
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { spawn, execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const RASTER_EXTS = new Set(['.jpg', '.jpeg', '.png']);
const TARGET_WIDTHS = [
  { width: 400, suffix: '-400w.webp', quality: 80 },
  { width: 800, suffix: '-800w.webp', quality: 82 }
];

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean);

function isWebpBuffer(buf) {
  if (!buf || buf.length < 12) return false;
  return (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  );
}

function isEligibleRasterImage(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const ext = path.extname(filePath).toLowerCase();
  if (!RASTER_EXTS.has(ext)) return false;
  const base = path.basename(filePath, ext);
  if (/-(400w|800w)$/i.test(base) || /qr/i.test(base)) return false;
  return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
}

function getVariantPaths(filePath) {
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);
  return TARGET_WIDTHS.map((spec) => ({
    ...spec,
    outPath: path.join(dir, `${base}${spec.suffix}`)
  }));
}

function writeAtomicWebp(outPath, buf) {
  if (!isWebpBuffer(buf)) {
    throw new Error(`Invalid WebP output buffer for ${path.basename(outPath)}`);
  }
  const tmpPath = `${outPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, buf);
  fs.renameSync(tmpPath, outPath);
}

function tryLoadSharp() {
  try {
    return require('sharp');
  } catch (_) {
    return null;
  }
}

function hasBinary(cmd, versionArg = '-version') {
  try {
    execFileSync(cmd, [versionArg], { stdio: 'ignore', timeout: 2000 });
    return true;
  } catch (_) {
    return false;
  }
}

function findChromeExecutable() {
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function detectEncoder() {
  const sharp = tryLoadSharp();
  if (sharp) return { type: 'sharp', sharp };
  if (hasBinary('cwebp', '-version')) return { type: 'cwebp' };
  if (hasBinary('ffmpeg', '-version')) return { type: 'ffmpeg' };
  const isProduction = String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
  if (!isProduction) {
    const chromePath = findChromeExecutable();
    if (chromePath) return { type: 'chrome', chromePath };
  }
  return { type: 'none' };
}

async function encodeWithSharp(sharp, srcPath, targets) {
  const resolvedSrc = path.resolve(srcPath);
  for (const t of targets) {
    const buf = await sharp(resolvedSrc)
      .rotate()
      .resize({ width: t.width, withoutEnlargement: true })
      .webp({ quality: t.quality })
      .toBuffer();
    writeAtomicWebp(t.outPath, buf);
  }
}

async function encodeWithCwebp(srcPath, targets) {
  const resolvedSrc = path.resolve(srcPath);
  for (const t of targets) {
    const resolvedTmp = path.resolve(`${t.outPath}.${process.pid}.tmp`);
    await execFileAsync(
      'cwebp',
      ['-q', String(t.quality), '-resize', String(t.width), '0', '--', resolvedSrc, '-o', resolvedTmp],
      { timeout: 15000 }
    );
    const buf = fs.readFileSync(resolvedTmp);
    if (!isWebpBuffer(buf)) {
      try { fs.unlinkSync(resolvedTmp); } catch (_) {}
      throw new Error('cwebp produced non-WebP output');
    }
    fs.renameSync(resolvedTmp, t.outPath);
  }
}

async function encodeWithFfmpeg(srcPath, targets) {
  const resolvedSrc = path.resolve(srcPath);
  const resolvedFilter = (w) => `scale='min(${Number(w)},iw)':-2`;
  for (const t of targets) {
    const resolvedTmp = path.resolve(`${t.outPath}.${process.pid}.tmp.webp`);
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', resolvedSrc, '-vf', resolvedFilter(t.width), '-q:v', String(t.quality), resolvedTmp],
      { timeout: 15000 }
    );
    const buf = fs.readFileSync(resolvedTmp);
    if (!isWebpBuffer(buf)) {
      try { fs.unlinkSync(resolvedTmp); } catch (_) {}
      throw new Error('ffmpeg produced non-WebP output');
    }
    fs.renameSync(resolvedTmp, t.outPath);
  }
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve(JSON.parse(body)));
    }).on('error', reject);
  });
}

async function encodeBatchWithChrome(chromePath, jobs) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'um-webp-'));
  const chromeProc = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--mute-audio',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let ws = null;
  try {
    const cdpWsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Chrome startup timeout')), 15000);
      const onData = (chunk) => {
        const m = chunk.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      chromeProc.stderr.on('data', onData);
      chromeProc.stdout.on('data', onData);
    });

    const pages = await httpGetJson(cdpWsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list'));
    const tab = pages.find((t) => t.type === 'page') || pages[0];
    ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let msgId = 1;
    const evalExpr = (expression) => new Promise((resolve, reject) => {
      const id = msgId++;
      const timer = setTimeout(() => {
        ws.removeEventListener('message', onMsg);
        reject(new Error('Canvas encode timeout'));
      }, 15000);
      const onMsg = (ev) => {
        const msg = JSON.parse(ev.data.toString());
        if (msg.id !== id) return;
        clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        if (msg.error) return reject(new Error(msg.error.message));
        resolve(msg.result);
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true }
      }));
    });

    for (const job of jobs) {
      const ext = path.extname(job.srcPath).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
      const dataUri = `data:${mime};base64,${fs.readFileSync(job.srcPath).toString('base64')}`;
      const targetSpecs = job.targets.map((t) => ({ width: t.width, quality: t.quality / 100 }));

      const res = await evalExpr(`(async () => {
        const img = new Image();
        img.src = ${JSON.stringify(dataUri)};
        await img.decode();
        const nw = img.naturalWidth;
        const nh = img.naturalHeight;
        return ${JSON.stringify(targetSpecs)}.map((spec) => {
          const scale = nw > spec.width ? (spec.width / nw) : 1;
          const w = Math.max(1, Math.round(nw * scale));
          const h = Math.max(1, Math.round(nh * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          return canvas.toDataURL('image/webp', spec.quality);
        });
      })()`);

      const dataUrls = res && res.result && res.result.value;
      if (!Array.isArray(dataUrls) || dataUrls.length !== job.targets.length) {
        throw new Error(`Canvas encode failed for ${path.basename(job.srcPath)}`);
      }
      job.targets.forEach((t, idx) => {
        const b64 = String(dataUrls[idx] || '').split(',')[1] || '';
        writeAtomicWebp(t.outPath, Buffer.from(b64, 'base64'));
      });
    }
  } finally {
    if (ws) try { ws.close(); } catch (_) {}
    try { chromeProc.stderr.destroy(); chromeProc.stdout.destroy(); } catch (_) {}
    if (process.platform === 'win32' && chromeProc.pid) {
      try { execFileSync('taskkill', ['/PID', String(chromeProc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
    } else {
      try { chromeProc.kill('SIGKILL'); } catch (_) {}
    }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

/**
 * Generates missing -400w.webp and -800w.webp variants for a batch of image paths.
 * Never overwrites or deletes originals. Safe no-op if no encoder is present.
 */
async function generateWebpVariantsBatch(filePaths, options = {}) {
  const { overwrite = false, dryRun = false } = options;
  const jobs = [];
  const skipped = [];

  for (const srcPath of filePaths) {
    if (!isEligibleRasterImage(srcPath)) {
      skipped.push({ file: srcPath, reason: 'ineligible' });
      continue;
    }
    const variants = getVariantPaths(srcPath).filter((v) => overwrite || !fs.existsSync(v.outPath));
    if (variants.length === 0) {
      skipped.push({ file: srcPath, reason: 'already_exists' });
      continue;
    }
    jobs.push({ srcPath, targets: variants });
  }

  if (jobs.length === 0 || dryRun) {
    return { encoder: dryRun ? 'dry-run' : 'none', processed: jobs.length, skipped, jobs };
  }

  const encoder = detectEncoder();
  if (encoder.type === 'none') {
    return { encoder: 'none', processed: 0, skipped, warning: 'No WebP encoder available (sharp/cwebp/ffmpeg/chrome)' };
  }

  if (encoder.type === 'chrome') {
    await encodeBatchWithChrome(encoder.chromePath, jobs);
  } else {
    for (const job of jobs) {
      if (encoder.type === 'sharp') await encodeWithSharp(encoder.sharp, job.srcPath, job.targets);
      else if (encoder.type === 'cwebp') await encodeWithCwebp(job.srcPath, job.targets);
      else if (encoder.type === 'ffmpeg') await encodeWithFfmpeg(job.srcPath, job.targets);
    }
  }

  return {
    encoder: encoder.type,
    processed: jobs.length,
    variantsCreated: jobs.reduce((sum, j) => sum + j.targets.length, 0),
    skipped,
    jobs
  };
}

/**
 * Convenience wrapper for Multer req.files inside admin upload routes.
 * Swallows non-fatal encoding errors so original uploads never fail.
 */
async function generateWebpForUploadedFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return { processed: 0 };
  const paths = files.map((f) => f && f.path).filter(Boolean);
  try {
    return await generateWebpVariantsBatch(paths, { overwrite: false });
  } catch (err) {
    console.warn(`[WebP Generator] Non-fatal variant generation skipped: ${err.message}`);
    return { processed: 0, error: err.message };
  }
}

module.exports = {
  RASTER_EXTS,
  TARGET_WIDTHS,
  isWebpBuffer,
  isEligibleRasterImage,
  getVariantPaths,
  detectEncoder,
  generateWebpVariantsBatch,
  generateWebpForUploadedFiles
};
