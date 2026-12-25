/**
 * Fresh-Clone Home Page Integrity Test (`npm run test:fresh-clone`)
 * Clones the current repository's HEAD commit into an isolated temporary directory
 * (so gitignored/untracked working-tree files cannot mask missing committed assets),
 * boots server.js from that fresh clone, renders /index.html in headless Chrome across
 * mobile (390px) and desktop (1280px, 1920px), and fails on ANY:
 *   - HTTP >= 400 response or failed network request
 *   - Content Security Policy violation or uncaught JS error
 *   - Blank / collapsed / broken hero banner or missing CTA button
 *   - Broken non-lazy images or empty product catalog
 */
require('dotenv').config({ override: true });
const cp = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const WebSocket = globalThis.WebSocket;

const ROOT_DIR = path.resolve(__dirname, '..');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium'
].filter(Boolean);

function findChrome() {
  for (const c of CHROME_CANDIDATES) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('No Chrome/Chromium executable found for test-fresh-clone-home.');
}

function waitHttp(url, timeoutMs = 30000, getEarlyExit = null) {
  const started = Date.now();
  let lastStatus = null;
  let lastError = null;
  return new Promise((resolve, reject) => {
    const formatLast = () => {
      const parts = [];
      if (lastStatus !== null) parts.push(`last HTTP status=${lastStatus}`);
      if (lastError) parts.push(`last error=${lastError}`);
      return parts.length ? ` (${parts.join(', ')})` : '';
    };
    const step = () => {
      const exitInfo = typeof getEarlyExit === 'function' ? getEarlyExit() : null;
      if (exitInfo) {
        return reject(new Error(`Server exited early before ${url} was ready (${exitInfo})${formatLast()}`));
      }
      const req = http.get(url, (res) => {
        lastStatus = res.statusCode;
        lastError = null;
        res.resume();
        if (res.statusCode === 200) return resolve();
        if (Date.now() - started > timeoutMs) {
          return reject(new Error(`Timeout waiting for ${url} after ${timeoutMs}ms${formatLast()}`));
        }
        setTimeout(step, 300);
      });
      req.on('error', (err) => {
        lastError = err.code || err.message || String(err);
        if (Date.now() - started > timeoutMs) {
          return reject(new Error(`Timeout waiting for ${url} after ${timeoutMs}ms${formatLast()}`));
        }
        setTimeout(step, 300);
      });
      req.setTimeout(3000, () => {
        req.destroy(new Error('request timeout'));
      });
    };
    step();
  });
}

function writeIsolatedTestEnv(srcPath, dstPath, port) {
  let content = fs.existsSync(srcPath) ? fs.readFileSync(srcPath, 'utf8') : '';
  const lines = content.split(/\r?\n/);
  const filtered = [];
  let updatedAllowedOrigins = false;
  const originToAdd = `http://127.0.0.1:${port}`;

  for (const line of lines) {
    // Strip PORT and PHONEPE_ENABLED so server.js dotenv({ override: true }) cannot clobber test port/flag
    if (/^\s*(?:export\s+)?PORT\s*=/.test(line)) continue;
    if (/^\s*(?:export\s+)?PHONEPE_ENABLED\s*=/.test(line)) continue;
    if (/^\s*(?:export\s+)?ALLOWED_ORIGINS\s*=/.test(line)) {
      updatedAllowedOrigins = true;
      const eqIdx = line.indexOf('=');
      const val = line.slice(eqIdx + 1).trim();
      const parts = val ? val.split(',').map((s) => s.trim()).filter(Boolean) : [];
      if (!parts.includes(originToAdd)) parts.push(originToAdd);
      filtered.push(`ALLOWED_ORIGINS=${parts.join(',')}`);
      continue;
    }
    filtered.push(line);
  }

  while (filtered.length > 0 && filtered[filtered.length - 1] === '') {
    filtered.pop();
  }
  filtered.push(`PORT=${port}`);
  filtered.push('PHONEPE_ENABLED=false');
  if (!updatedAllowedOrigins) {
    filtered.push(`ALLOWED_ORIGINS=http://localhost:${port},${originToAdd}`);
  }
  fs.writeFileSync(dstPath, filtered.join('\n') + '\n', 'utf8');
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(b)); } catch (err) { reject(err); }
      });
    }).on('error', reject);
  });
}

async function main() {
  console.log('\n=============================================================');
  console.log('🧪 FRESH-CLONE HOME RENDER & ZERO-404 VERIFICATION');
  console.log('=============================================================\n');

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'umanarayani-fresh-'));
  const cloneDir = path.join(tmpBase, 'repo');
  const chromeDataDir = path.join(tmpBase, 'chrome');
  fs.mkdirSync(chromeDataDir, { recursive: true });

  let serverProc = null;
  let chromeProc = null;
  let ws = null;

  try {
    const currentBranch = cp.execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT_DIR }).toString().trim();
    const repoHead = cp.execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT_DIR }).toString().trim();

    if (currentBranch && currentBranch !== 'HEAD') {
      cp.execFileSync('git', ['clone', '--no-hardlinks', '--single-branch', '--branch', currentBranch, ROOT_DIR, cloneDir], { stdio: 'pipe' });
    } else {
      cp.execFileSync('git', ['clone', '--no-hardlinks', ROOT_DIR, cloneDir], { stdio: 'pipe' });
      const fullSha = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT_DIR }).toString().trim();
      cp.execFileSync('git', ['checkout', '--detach', fullSha], { cwd: cloneDir, stdio: 'pipe' });
    }
    const cloneHead = cp.execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: cloneDir }).toString().trim();
    assert.strictEqual(cloneHead, repoHead, `Fresh clone HEAD ${cloneHead} must match repo HEAD ${repoHead}`);
    console.log(`✓ Cloned clean committed tree (${currentBranch} @ ${cloneHead}) into temp dir`);

    // Link node_modules and copy .env only so the fresh clone server can boot
    const nmSrc = path.join(ROOT_DIR, 'node_modules');
    const nmDst = path.join(cloneDir, 'node_modules');
    fs.symlinkSync(nmSrc, nmDst, process.platform === 'win32' ? 'junction' : 'dir');
    const port = 3297;
    const baseUrl = `http://127.0.0.1:${port}`;
    const envSrc = path.join(ROOT_DIR, '.env');
    writeIsolatedTestEnv(envSrc, path.join(cloneDir, '.env'), port);

    serverProc = cp.spawn(process.execPath, ['server.js'], {
      cwd: cloneDir,
      env: { ...process.env, PORT: String(port), PHONEPE_ENABLED: 'false' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let serverOut = '';
    let serverErr = '';
    let earlyExit = null;
    serverProc.stdout.on('data', (d) => { serverOut += d.toString(); });
    serverProc.stderr.on('data', (d) => { serverErr += d.toString(); });
    serverProc.on('exit', (code, signal) => {
      earlyExit = `code=${code}, signal=${signal || 'none'}`;
    });
    await waitHttp(`${baseUrl}/health`, 30000, () => earlyExit).catch((e) => {
      throw new Error(
        `Fresh clone server failed to start: ${e.message}\n` +
        `--- server stdout ---\n${serverOut.trim() || '(empty)'}\n` +
        `--- server stderr ---\n${serverErr.trim() || '(empty)'}`
      );
    });
    console.log(`✓ Fresh-clone Express server healthy at ${baseUrl}`);

    chromeProc = cp.spawn(findChrome(), [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--mute-audio',
      '--remote-debugging-port=0',
      '--remote-allow-origins=*',
      `--user-data-dir=${chromeDataDir}`,
      'about:blank'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const wsUrl = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Chrome startup timeout')), 15000);
      const onData = (c) => {
        const m = c.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) { clearTimeout(t); resolve(m[1]); }
      };
      chromeProc.stderr.on('data', onData);
      chromeProc.stdout.on('data', onData);
    });

    const pages = await httpGetJson(wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list'));
    const tab = pages.find((p) => p.type === 'page') || pages[0];
    ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));

    let msgId = 1;
    const pending = new Map();
    const httpErrors = [];
    const failedRequests = [];
    const cspIssues = [];
    const jsErrors = [];
    const urlByReq = new Map();

    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data.toString());
      if (m.id && pending.has(m.id)) {
        const { res, rej, t } = pending.get(m.id);
        clearTimeout(t);
        pending.delete(m.id);
        m.error ? rej(new Error(m.error.message)) : res(m.result);
        return;
      }
      if (m.method === 'Network.requestWillBeSent') {
        urlByReq.set(m.params.requestId, m.params.request?.url || '');
      } else if (m.method === 'Network.responseReceived') {
        if ((m.params.response?.status || 0) >= 400) {
          httpErrors.push({ url: m.params.response.url, status: m.params.response.status, type: m.params.type });
        }
      } else if (m.method === 'Network.loadingFailed' && !m.params.canceled) {
        failedRequests.push({ url: urlByReq.get(m.params.requestId) || '', error: m.params.errorText, type: m.params.type });
      } else if (m.method === 'Audits.issueAdded' && m.params.issue?.code === 'ContentSecurityPolicyIssue') {
        cspIssues.push(m.params.issue.details);
      } else if (m.method === 'Runtime.exceptionThrown') {
        jsErrors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        const txt = (m.params.args || []).map((a) => a.value || a.description || '').join(' ');
        if (txt) jsErrors.push(txt);
      }
    });

    const send = (method, params = {}, ms = 25000) => new Promise((res, rej) => {
      const id = msgId++;
      const t = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout on ${method}`)); }, ms);
      pending.set(id, { res, rej, t });
      ws.send(JSON.stringify({ id, method, params }));
    });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Audits.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });

    const viewports = [
      { label: 'mobile-390', width: 390, height: 844, mobile: true, dpr: 2 },
      { label: 'desktop-1280', width: 1280, height: 800, mobile: false, dpr: 1 },
      { label: 'desktop-1920', width: 1920, height: 1080, mobile: false, dpr: 1 }
    ];

    for (const vp of viewports) {
      httpErrors.length = 0;
      failedRequests.length = 0;
      cspIssues.length = 0;
      jsErrors.length = 0;

      await send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: vp.dpr,
        mobile: vp.mobile
      });
      await send('Page.navigate', { url: `${baseUrl}/index.html` });

      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const chk = await send('Runtime.evaluate', {
          expression: `(() => {
            const img = document.getElementById('heroBannerImg');
            return document.readyState === 'complete'
              && Boolean(img && img.complete && img.naturalWidth > 0)
              && document.querySelectorAll('#productsGrid .product-card').length > 0;
          })()`,
          returnByValue: true
        });
        if (chk?.result?.value === true) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      await new Promise((r) => setTimeout(r, 350));

      const diagRes = await send('Runtime.evaluate', {
        expression: `(() => {
          const hero = document.getElementById('heroSlider');
          const stage = document.getElementById('dpHeroStage');
          const frame = document.getElementById('heroBannerFrame');
          const img = document.getElementById('heroBannerImg');
          const amb = document.getElementById('heroAmbientImg');
          const cta = document.getElementById('heroCtaLink');
          const hr = hero?.getBoundingClientRect();
          const sr = stage?.getBoundingClientRect();
          const fr = frame?.getBoundingClientRect();
          const ir = img?.getBoundingClientRect();
          const cr = cta?.getBoundingClientRect();
          const stImg = img ? getComputedStyle(img) : null;
          const capW = hero ? (parseFloat(getComputedStyle(hero).getPropertyValue('--hero-cap-w')) || 1280) : 1280;
          const brokenEagerImgs = Array.from(document.images).filter((im) => {
            if (getComputedStyle(im).display === 'none') return false;
            if (im.getAttribute('loading') === 'lazy') return false;
            return !im.complete || im.naturalWidth === 0;
          }).map((im) => im.getAttribute('src') || im.id || 'img');
          return {
            hasHero: Boolean(hero && frame && img && cta),
            heroVisible: Boolean(hr && hr.width > 0 && hr.height > 150),
            bannerComplete: Boolean(img && img.complete && img.naturalWidth > 0),
            bannerNatW: img?.naturalWidth || 0,
            bannerWidth: ir ? Math.round(ir.width) : 0,
            bannerHeight: ir ? Math.round(ir.height) : 0,
            stageWidth: sr ? Math.round(sr.width) : 0,
            capW,
            imgOpacity: stImg ? parseFloat(stImg.opacity) : 0,
            ctaHeight: cr ? Math.round(cr.height) : 0,
            ctaTop: cr ? Math.round(cr.top) : 0,
            bannerBottom: fr ? Math.round(fr.bottom) : 0,
            ambComplete: Boolean(!amb || getComputedStyle(amb).display === 'none' || (amb.complete && amb.naturalWidth > 0)),
            productCount: document.querySelectorAll('#productsGrid .product-card').length,
            brokenEagerImgs
          };
        })()`,
        returnByValue: true
      });
      const d = diagRes.result.value;

      assert.strictEqual(httpErrors.length, 0, `${vp.label}: HTTP >=400 errors: ${JSON.stringify(httpErrors)}`);
      assert.strictEqual(failedRequests.length, 0, `${vp.label}: Failed requests: ${JSON.stringify(failedRequests)}`);
      assert.strictEqual(cspIssues.length, 0, `${vp.label}: CSP violations: ${JSON.stringify(cspIssues)}`);
      assert.strictEqual(jsErrors.length, 0, `${vp.label}: Console/JS errors: ${JSON.stringify(jsErrors)}`);
      assert(d.hasHero && d.heroVisible && d.bannerComplete && d.imgOpacity === 1 && d.bannerHeight >= 150,
        `${vp.label}: Hero rendered blank or incomplete: ${JSON.stringify(d)}`);
      assert(d.bannerWidth <= d.capW + 2, `${vp.label}: Hero width ${d.bannerWidth} exceeds cap ${d.capW}`);
      assert(d.ambComplete, `${vp.label}: Ambient side backdrop image failed to load`);
      assert(d.ctaHeight >= 44 && d.ctaTop >= d.bannerBottom - 1,
        `${vp.label}: CTA button invalid height or overlaps banner: ${JSON.stringify(d)}`);
      assert.strictEqual(d.brokenEagerImgs.length, 0, `${vp.label}: Broken eager images: ${JSON.stringify(d.brokenEagerImgs)}`);
      assert(d.productCount >= 1, `${vp.label}: Product grid empty`);

      console.log(`✓ PASS [${vp.label}]: 0 HTTP/network errors, 0 CSP/JS errors, banner=${d.bannerWidth}x${d.bannerHeight}px (cap=${d.capW}px), CTA=${d.ctaHeight}px, products=${d.productCount}`);
    }

    console.log('\n🎉 FRESH-CLONE HOME RENDER VERIFICATION PASSED!\n');
  } finally {
    if (ws) try { ws.close(); } catch {}
    if (chromeProc?.pid) {
      if (process.platform === 'win32') {
        try { cp.execFileSync('taskkill', ['/PID', String(chromeProc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
      } else {
        try { chromeProc.kill('SIGKILL'); } catch {}
      }
    }
    if (serverProc?.pid) {
      if (process.platform === 'win32') {
        try { cp.execFileSync('taskkill', ['/PID', String(serverProc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
      } else {
        try { serverProc.kill('SIGTERM'); } catch {}
      }
    }
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n❌ FRESH-CLONE HOME TEST FAILED:', err);
    process.exit(1);
  });
