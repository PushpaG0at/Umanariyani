/**
 * Build Hero Banner WebP Variants & Pre-Blurred Wide-Screen Backdrop
 * Usage: node scripts/build-hero-banner.js
 *
 * Looks for the newest hero master in public/design-preview/source/:
 *   1. hero-1-desktop-v5.(png|jpe?g|webp)  (when supplied)
 *   2. hero-1-desktop-v4.(png|jpe?g|webp)  (current master)
 *
 * Generates (without upscaling past native width):
 *   - Desktop WebP widths <= nativeWidth (e.g., 640w, 960w, 1024w; or 1280/1600/2000 for larger masters)
 *   - Centered mobile 18%..82% crop WebP widths <= mobile crop width
 *   - Tiny pre-blurred darkened ambient WebP (240w) for seamless side extension above 1.25x nativeWidth
 *   - Updates public/data/hero-slides.json single hero config with nativeWidth & maxDisplayWidth
 */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const cp = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_DIR = path.join(ROOT, 'public', 'design-preview', 'source');
const HERO_OUT_DIR = path.join(ROOT, 'public', 'images', 'hero');
const CONFIG_PATH = path.join(ROOT, 'public', 'data', 'hero-slides.json');

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean);

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chrome/Chromium binary found for image processing.');
}

function findMasterFile() {
  const versions = [
    { versionTag: 'v5', prefix: 'hero-1-desktop-v5' },
    { versionTag: 'v4', prefix: 'hero-1-desktop-v4' }
  ];
  const exts = ['.png', '.jpg', '.jpeg', '.webp'];
  for (const v of versions) {
    for (const ext of exts) {
      const candidate = path.join(SOURCE_DIR, `${v.prefix}${ext}`);
      if (fs.existsSync(candidate)) {
        return { versionTag: v.versionTag, filePath: candidate };
      }
    }
  }
  throw new Error(`No hero master found in ${SOURCE_DIR} (expected hero-1-desktop-v5.* or hero-1-desktop-v4.*)`);
}

function computeTargetWidths(maxNativeWidth, candidates) {
  const set = new Set();
  for (const w of candidates) {
    if (w < maxNativeWidth) set.add(w);
  }
  set.add(maxNativeWidth);
  return Array.from(set).sort((a, b) => a - b);
}

async function main() {
  const master = findMasterFile();
  fs.mkdirSync(HERO_OUT_DIR, { recursive: true });
  const mime = master.filePath.endsWith('.png')
    ? 'image/png'
    : (master.filePath.endsWith('.webp') ? 'image/webp' : 'image/jpeg');

  const server = http.createServer((req, res) => {
    if (req.url === '/master') {
      res.writeHead(200, { 'Content-Type': mime });
      fs.createReadStream(master.filePath).pipe(res);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body></body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hero-build-'));
  const chrome = cp.spawn(findChrome(), [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let ws;
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Chrome startup timeout')), 15000);
      const onData = (c) => {
        const m = c.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) { clearTimeout(t); resolve(m[1]); }
      };
      chrome.stderr.on('data', onData);
      chrome.stdout.on('data', onData);
    });

    const pages = await new Promise((res, rej) => http.get(
      wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list'),
      (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => res(JSON.parse(b))); }
    ).on('error', rej));
    ws = new WebSocket(pages[0].webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));

    let mid = 1;
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = mid++;
      const onMsg = (ev) => {
        const msg = JSON.parse(ev.data.toString());
        if (msg.id === id) {
          ws.removeEventListener('message', onMsg);
          msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
        }
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 300));

    const dimsRes = await send('Runtime.evaluate', {
      expression: `(async () => {
        const img = new Image();
        img.src = '/master';
        await img.decode();
        window.__heroMasterImg = img;
        return { w: img.naturalWidth, h: img.naturalHeight };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const { w: nativeWidth, h: nativeHeight } = dimsRes.result.value;
    const maxDisplayWidth = Math.round(nativeWidth * 1.25);

    const desktopWidths = computeTargetWidths(nativeWidth, [640, 960, 1280, 1600, 2000]);
    const mobileCropW = Math.max(2, Math.round((nativeWidth * 0.64) / 2) * 2);
    const mobileCropX = Math.round((nativeWidth - mobileCropW) / 2);
    const mobileWidths = computeTargetWidths(mobileCropW, [480, 720, 960]);

    const encodeVariant = async (sx, sy, sw, sh, outW, outH, quality, filterCss = '') => {
      const evalRes = await send('Runtime.evaluate', {
        expression: `(() => {
          const img = window.__heroMasterImg;
          const c = document.createElement('canvas');
          c.width = ${outW};
          c.height = ${outH};
          const ctx = c.getContext('2d');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ${filterCss ? `
          // Draw stretched clamp-edge first so blur never introduces transparent fringes
          const temp = document.createElement('canvas');
          temp.width = ${outW};
          temp.height = ${outH};
          const tctx = temp.getContext('2d');
          tctx.drawImage(img, ${sx}, ${sy}, ${sw}, ${sh}, 0, 0, ${outW}, ${outH});
          ctx.filter = ${JSON.stringify(filterCss)};
          ctx.drawImage(temp, -12, -12, ${outW + 24}, ${outH + 24});
          ctx.filter = 'none';
          // Edge-safe subtle darkening vignette toward far left/right
          const grad = ctx.createLinearGradient(0, 0, ${outW}, 0);
          grad.addColorStop(0, 'rgba(6, 22, 8, 0.42)');
          grad.addColorStop(0.24, 'rgba(6, 22, 8, 0.16)');
          grad.addColorStop(0.76, 'rgba(6, 22, 8, 0.16)');
          grad.addColorStop(1, 'rgba(6, 22, 8, 0.42)');
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, ${outW}, ${outH});
          ` : `
          ctx.drawImage(img, ${sx}, ${sy}, ${sw}, ${sh}, 0, 0, ${outW}, ${outH});
          `}
          return c.toDataURL('image/webp', ${quality});
        })()`,
        returnByValue: true
      });
      const dataUrl = evalRes.result.value;
      return Buffer.from(dataUrl.split(',')[1], 'base64');
    };

    // Clean old generated hero files of matching or older versions if regenerating v5
    const written = [];
    for (const tw of desktopWidths) {
      const th = Math.round((nativeHeight / nativeWidth) * tw);
      const quality = tw >= 1600 ? 0.82 : 0.84;
      const buf = await encodeVariant(0, 0, nativeWidth, nativeHeight, tw, th, quality);
      const name = `hero-1-${master.versionTag}-desktop-${tw}w.webp`;
      fs.writeFileSync(path.join(HERO_OUT_DIR, name), buf);
      written.push({ file: name, w: tw, h: th, kb: Number((buf.length / 1024).toFixed(2)) });
    }

    for (const mw of mobileWidths) {
      const mh = Math.round((nativeHeight / mobileCropW) * mw);
      const buf = await encodeVariant(mobileCropX, 0, mobileCropW, nativeHeight, mw, mh, 0.84);
      const name = `hero-1-${master.versionTag}-mobile-${mw}w.webp`;
      fs.writeFileSync(path.join(HERO_OUT_DIR, name), buf);
      written.push({ file: name, w: mw, h: mh, kb: Number((buf.length / 1024).toFixed(2)) });
    }

    // Tiny pre-blurred darkened wide-screen side backdrop (<= 4 KB)
    const ambW = 240;
    const ambH = Math.round((nativeHeight / nativeWidth) * ambW);
    const ambBuf = await encodeVariant(0, 0, nativeWidth, nativeHeight, ambW, ambH, 0.72, 'blur(12px) brightness(0.76) saturate(0.95)');
    const ambName = `hero-1-${master.versionTag}-ambient.webp`;
    fs.writeFileSync(path.join(HERO_OUT_DIR, ambName), ambBuf);
    written.push({ file: ambName, w: ambW, h: ambH, kb: Number((ambBuf.length / 1024).toFixed(2)) });

    // Update hero-slides.json single hero config
    const existingCfg = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {};
    const nextCfg = {
      version: '2.0',
      editorialSlots: Array.isArray(existingCfg.editorialSlots) ? existingCfg.editorialSlots : [],
      reels: Array.isArray(existingCfg.reels) ? existingCfg.reels : [],
      hero: {
        id: 'brand-hero-trio',
        versionTag: master.versionTag,
        alt: 'Umanarayni herbal: Ayurvedic shampoo, orange face wash and hair oil on a stone podium with aloe leaves and green hills',
        desktopImage: {
          base: `/images/hero/hero-1-${master.versionTag}-desktop`,
          nativeWidth,
          nativeHeight,
          maxDisplayWidth,
          widths: desktopWidths,
          format: 'webp',
          ambient: `/images/hero/${ambName}`
        },
        mobileImage: {
          base: `/images/hero/hero-1-${master.versionTag}-mobile`,
          nativeWidth: mobileCropW,
          nativeHeight,
          widths: mobileWidths,
          format: 'webp'
        },
        button: {
          label: 'Shop formulations',
          href: '#productsSection'
        }
      }
    };
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(nextCfg, null, 2) + '\n');

    // Remove stale differently-rounded mobile variant of the same version tag if any
    for (const f of fs.readdirSync(HERO_OUT_DIR)) {
      const m = f.match(new RegExp(`^hero-1-${master.versionTag}-mobile-(\\d+)w\\.webp$`));
      if (m && !mobileWidths.includes(Number(m[1]))) {
        fs.unlinkSync(path.join(HERO_OUT_DIR, f));
      }
      const md = f.match(new RegExp(`^hero-1-${master.versionTag}-desktop-(\\d+)w\\.webp$`));
      if (md && !desktopWidths.includes(Number(md[1]))) {
        fs.unlinkSync(path.join(HERO_OUT_DIR, f));
      }
    }

    // Sync server HTML LCP preload & banner picture tags when markers exist
    const indexPath = path.join(ROOT, 'public', 'index.html');
    if (fs.existsSync(indexPath)) {
      let html = fs.readFileSync(indexPath, 'utf8');
      const dSrcset = desktopWidths.map((w) => `/images/hero/hero-1-${master.versionTag}-desktop-${w}w.webp ${w}w`).join(', ');
      const mSrcset = mobileWidths.map((w) => `/images/hero/hero-1-${master.versionTag}-mobile-${w}w.webp ${w}w`).join(', ');
      const dDefault = `/images/hero/hero-1-${master.versionTag}-desktop-${desktopWidths[desktopWidths.length - 1]}w.webp`;
      const mDefault = `/images/hero/hero-1-${master.versionTag}-mobile-${mobileWidths[mobileWidths.length - 1]}w.webp`;
      const desktopSizes = `(min-width: ${maxDisplayWidth + 1}px) ${maxDisplayWidth}px, 100vw`;

      const preloadBlock = `<!-- HERO_PRELOAD_START -->\n  <link rel="preload" as="image" href="${dDefault}" imagesrcset="${dSrcset}" imagesizes="${desktopSizes}" media="(min-width: 540px)">\n  <link rel="preload" as="image" href="${mDefault}" imagesrcset="${mSrcset}" imagesizes="100vw" media="(max-width: 539px)">\n  <!-- HERO_PRELOAD_END -->`;
      const pictureBlock = `<!-- HERO_PICTURE_START -->\n        <img src="/images/hero/${ambName}" alt="" class="dp-banner-ambient" id="heroAmbientImg" width="${ambW}" height="${ambH}" aria-hidden="true" decoding="async">\n        <div class="dp-banner-frame" id="heroBannerFrame">\n          <picture class="dp-banner-picture" id="heroBannerPicture">\n            <source media="(min-width: 540px)" srcset="${dSrcset}" sizes="${desktopSizes}" width="${nativeWidth}" height="${nativeHeight}">\n            <img src="${mDefault}" srcset="${mSrcset}" sizes="100vw" alt="${nextCfg.hero.alt}" class="dp-banner-img" id="heroBannerImg" width="${mobileCropW}" height="${nativeHeight}" fetchpriority="high" decoding="sync">\n          </picture>\n        </div>\n        <!-- HERO_PICTURE_END -->`;

      html = html.replace(/<!-- HERO_PRELOAD_START -->[\s\S]*?<!-- HERO_PRELOAD_END -->/, preloadBlock);
      html = html.replace(/<!-- HERO_PICTURE_START -->[\s\S]*?<!-- HERO_PICTURE_END -->/, pictureBlock);
      fs.writeFileSync(indexPath, html);
    }

    console.log(JSON.stringify({
      master: path.relative(ROOT, master.filePath),
      versionTag: master.versionTag,
      nativeDimensions: `${nativeWidth}x${nativeHeight}`,
      maxDisplayWidth,
      mobileCropRect: { x: mobileCropX, y: 0, w: mobileCropW, h: nativeHeight },
      written
    }, null, 2));
  } finally {
    if (ws) try { ws.close(); } catch {}
    if (chrome.pid) {
      if (process.platform === 'win32') {
        try { cp.execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
      } else {
        try { chrome.kill('SIGKILL'); } catch {}
      }
    }
    try { server.closeAllConnections?.(); server.close(); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
