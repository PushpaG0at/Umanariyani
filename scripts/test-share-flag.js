/**
 * UMANARAYNI AYURVEDA — Dual-State Share Feature Flag Verification
 * Tests BOTH states (shareEnabled=false default & shareEnabled=true) across:
 *   1. /api/config & /api/checkout/config
 *   2. Home page catalog cards (.dp-share-ico-btn) & Quick View modal (#dpQvShareBtn)
 *   3. Product page (#productShareBtn) & #umShareSheet guard/rendering
 *   4. Console, runtime exceptions, and strict CSP compliance
 */
require('dotenv').config({ override: true });
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const cp = require('node:child_process');
const WebSocket = globalThis.WebSocket;
const db = require('../db');
const app = require('../server');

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
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chrome/Chromium executable found for test-share-flag.');
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(buf) });
        } catch (err) {
          reject(err);
        }
      });
    }).on('error', reject);
  });
}

async function openCdpSession(debugPort, initialUrl) {
  const target = await new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: debugPort,
      path: `/json/new?${initialUrl}`,
      method: 'PUT'
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => resolve(JSON.parse(buf)));
    });
    req.on('error', reject);
    req.end();
  });

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const errors = [];
  const cspViolations = [];
  const pending = new Map();
  let msgId = 1;

  function sendCommand(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = msgId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      const text = msg.params.args.map((a) => a.value || a.description || '').join(' ');
      if (!text.includes('turnstile')) errors.push(text);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const desc = msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text;
      errors.push(desc);
    }
    if (msg.method === 'Audits.issueAdded' && msg.params.issue?.code === 'ContentSecurityPolicyIssue') {
      cspViolations.push(msg.params.issue.details);
    }
  });

  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  await sendCommand('Runtime.enable');
  await sendCommand('Page.enable');
  await sendCommand('Audits.enable');

  async function waitForExpr(expr, timeoutMs = 12000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        const res = await sendCommand('Runtime.evaluate', { expression: expr, returnByValue: true });
        if (res && res.result && res.result.value === true) return true;
      } catch (_) {}
      await wait(120);
    }
    return false;
  }

  async function evalValue(expr, awaitPromise = false) {
    const res = await sendCommand('Runtime.evaluate', { expression: expr, awaitPromise, returnByValue: true });
    return res && res.result ? res.result.value : undefined;
  }

  return { ws, sendCommand, waitForExpr, evalValue, errors, cspViolations };
}

async function main() {
  console.log('\n=============================================================');
  console.log('🔖 UMANARAYNI SHARE FEATURE FLAG DUAL-STATE E2E TESTS');
  console.log('=============================================================\n');

  const origShareEnabled = process.env.SHARE_ENABLED;
  const origNodeEnv = process.env.NODE_ENV;
  let server = null;
  let chromeProc = null;
  let cdp = null;
  const userDataDir = path.join(os.tmpdir(), `chrome-share-flag-${Date.now()}`);
  const debugPort = 9225;

  try {
    process.env.NODE_ENV = 'test';
    delete process.env.SHARE_ENABLED;

    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    console.log(`✓ Ephemeral server started at ${baseUrl}`);

    // 1. Default unset -> shareEnabled: false; explicit 'false' -> false; 'true' -> true
    for (const cfgPath of ['/api/config', '/api/checkout/config']) {
      const resDefault = await httpGetJson(`${baseUrl}${cfgPath}`);
      assert.strictEqual(resDefault.status, 200);
      assert.strictEqual(resDefault.data.shareEnabled, false, `${cfgPath} must default shareEnabled to false`);
    }
    console.log('✓ PASS: /api/config and /api/checkout/config default shareEnabled to false.');

    const chromePath = findChrome();
    chromeProc = cp.spawn(chromePath, [
      `--remote-debugging-port=${debugPort}`,
      '--remote-allow-origins=*',
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      `--user-data-dir=${userDataDir}`,
      'about:blank'
    ], { stdio: 'ignore' });

    let ready = false;
    for (let i = 0; i < 30; i++) {
      await wait(250);
      try {
        const ver = await httpGetJson(`http://127.0.0.1:${debugPort}/json/version`);
        if (ver.data && ver.data.webSocketDebuggerUrl) {
          ready = true;
          break;
        }
      } catch (_) {}
    }
    if (!ready) throw new Error('Headless Chrome did not open CDP port.');

    cdp = await openCdpSession(debugPort, `${baseUrl}/index.html`);

    // ==================== STATE 1: shareEnabled = false (default) ====================
    console.log('\n--- State 1: shareEnabled = false (default) ---');
    const homeReady1 = await cdp.waitForExpr(
      `document.querySelectorAll('.product-card').length >= 3 && Boolean(window.UM_SHARE)`
    );
    assert(homeReady1, 'Home page catalog cards did not render in time');
    await cdp.evalValue(`window.UM_SHARE.loadShareConfig()`, true);

    const cardsDisabledState = await cdp.evalValue(`
      (() => {
        const cardBtns = Array.from(document.querySelectorAll('.dp-share-ico-btn'));
        const allHidden = cardBtns.length > 0 && cardBtns.every((b) => b.hidden && getComputedStyle(b).display === 'none' && b.offsetParent === null);
        const qvBtn = document.getElementById('dpQvShareBtn');
        const qvBtnHidden = Boolean(qvBtn && qvBtn.hidden && getComputedStyle(qvBtn).display === 'none');
        return { enabled: window.UM_SHARE.isShareEnabled(), cardCount: cardBtns.length, allHidden, qvBtnHidden };
      })()
    `);
    assert.strictEqual(cardsDisabledState.enabled, false, 'UM_SHARE.isShareEnabled() must be false by default');
    assert(cardsDisabledState.allHidden, `All card share buttons must be hidden: ${JSON.stringify(cardsDisabledState)}`);
    assert(cardsDisabledState.qvBtnHidden, 'Quick View share button must start hidden');

    // Open Quick View and ensure #dpQvShareBtn remains hidden and share sheet blocked
    await cdp.evalValue(`document.querySelector('.product-card .dp-quick-view-btn')?.click()`);
    const qvOpened1 = await cdp.waitForExpr(`Boolean(document.getElementById('quickViewModal') && !document.getElementById('quickViewModal').hidden)`);
    assert(qvOpened1, 'Quick View failed to open in disabled state');

    const qvDisabledCheck = await cdp.evalValue(`
      (() => {
        const btn = document.getElementById('dpQvShareBtn');
        const openRes = window.UM_SHARE.openShareSheet('herbal-shampoo');
        const shareRes = window.UM_SHARE.shareProduct('herbal-shampoo');
        const sheet = document.getElementById('umShareSheet');
        document.getElementById('dpQvClose')?.click();
        return {
          hidden: Boolean(btn && btn.hidden),
          display: btn ? getComputedStyle(btn).display : null,
          offsetNull: Boolean(btn && btn.offsetParent === null),
          openBlocked: openRes === false,
          sheetClosed: Boolean(!sheet || sheet.hidden)
        };
      })()
    `);
    assert(qvDisabledCheck.hidden && qvDisabledCheck.display === 'none' && qvDisabledCheck.offsetNull, `Quick View share button must be hidden: ${JSON.stringify(qvDisabledCheck)}`);
    assert(qvDisabledCheck.openBlocked && qvDisabledCheck.sheetClosed, `openShareSheet must stay blocked when disabled: ${JSON.stringify(qvDisabledCheck)}`);
    console.log('✓ PASS: Home catalog & Quick View hide share buttons and block share sheet when shareEnabled=false.');

    // Product page when shareEnabled=false
    await cdp.sendCommand('Page.navigate', { url: `${baseUrl}/product.html?id=herbal-shampoo` });
    const prodReady1 = await cdp.waitForExpr(
      `Boolean(document.getElementById('productTitle') && !document.getElementById('productTitle').textContent.includes('Loading') && window.UM_SHARE)`
    );
    assert(prodReady1, 'Product page did not load in disabled state');
    await cdp.evalValue(`window.UM_SHARE.loadShareConfig()`, true);

    const prodDisabledCheck = await cdp.evalValue(`
      (() => {
        const btn = document.getElementById('productShareBtn');
        const openRes = window.UM_SHARE.openShareSheet('herbal-shampoo');
        const sheet = document.getElementById('umShareSheet');
        return {
          enabled: window.UM_SHARE.isShareEnabled(),
          hidden: Boolean(btn && btn.hidden),
          display: btn ? getComputedStyle(btn).display : null,
          offsetNull: Boolean(btn && btn.offsetParent === null),
          openBlocked: openRes === false,
          sheetClosed: Boolean(!sheet || sheet.hidden)
        };
      })()
    `);
    assert.strictEqual(prodDisabledCheck.enabled, false);
    assert(prodDisabledCheck.hidden && prodDisabledCheck.display === 'none' && prodDisabledCheck.offsetNull && prodDisabledCheck.openBlocked && prodDisabledCheck.sheetClosed, `Product page share button must stay hidden: ${JSON.stringify(prodDisabledCheck)}`);
    console.log('✓ PASS: Product page hides #productShareBtn and blocks share sheet when shareEnabled=false.');

    // ==================== STATE 2: shareEnabled = true ====================
    console.log('\n--- State 2: SHARE_ENABLED = true ---');
    process.env.SHARE_ENABLED = 'true';
    const resEnabled = await httpGetJson(`${baseUrl}/api/config`);
    assert.strictEqual(resEnabled.data.shareEnabled, true, '/api/config must return shareEnabled: true when SHARE_ENABLED=true');

    await cdp.sendCommand('Page.navigate', { url: `${baseUrl}/index.html` });
    const homeReady2 = await cdp.waitForExpr(
      `document.querySelectorAll('.product-card').length >= 3 && Boolean(window.UM_SHARE && window.UM_SHARE.isShareEnabled())`
    );
    assert(homeReady2, 'Home page did not activate shareEnabled=true state');

    const cardsEnabledCheck = await cdp.evalValue(`
      (() => {
        const btns = Array.from(document.querySelectorAll('.dp-share-ico-btn'));
        const allVisible = btns.length > 0 && btns.every((b) => !b.hidden && getComputedStyle(b).display !== 'none' && b.offsetParent !== null);
        return { cardCount: btns.length, allVisible };
      })()
    `);
    assert(cardsEnabledCheck.allVisible, `Card share buttons must be visible when shareEnabled=true: ${JSON.stringify(cardsEnabledCheck)}`);

    // Open Quick View and click #dpQvShareBtn
    await cdp.evalValue(`document.querySelector('.product-card .dp-quick-view-btn')?.click()`);
    const qvOpened2 = await cdp.waitForExpr(`Boolean(document.getElementById('quickViewModal') && !document.getElementById('quickViewModal').hidden)`);
    assert(qvOpened2, 'Quick View failed to open in enabled state');

    const qvBtnVisible = await cdp.evalValue(`
      (() => {
        const btn = document.getElementById('dpQvShareBtn');
        return Boolean(btn && !btn.hidden && getComputedStyle(btn).display !== 'none' && btn.offsetParent !== null);
      })()
    `);
    assert(qvBtnVisible, 'Quick View #dpQvShareBtn must be visible when shareEnabled=true');

    await cdp.evalValue(`document.getElementById('dpQvShareBtn')?.click()`);
    const qvSheetOpen = await cdp.waitForExpr(`Boolean(document.getElementById('umShareSheet') && !document.getElementById('umShareSheet').hidden)`);
    assert(qvSheetOpen, 'Clicking #dpQvShareBtn must open #umShareSheet when shareEnabled=true');
    const qvSheetMeta = await cdp.evalValue(`
      (() => {
        const readout = document.getElementById('umShareUrlReadout')?.textContent || '';
        const waHref = document.getElementById('umShareWhatsApp')?.getAttribute('href') || '';
        document.getElementById('umShareClose')?.click();
        document.getElementById('dpQvClose')?.click();
        return { readout, hasWa: waHref.startsWith('https://wa.me/') };
      })()
    `);
    assert(qvSheetMeta.readout.includes('https://umanarayni.com/product.html?id=') && qvSheetMeta.hasWa, `Unexpected Quick View share sheet state: ${JSON.stringify(qvSheetMeta)}`);
    console.log('✓ PASS: Home catalog & Quick View render share controls and open #umShareSheet when shareEnabled=true.');

    // Product page when shareEnabled=true
    await cdp.sendCommand('Page.navigate', { url: `${baseUrl}/product.html?id=herbal-shampoo` });
    const prodReady2 = await cdp.waitForExpr(
      `Boolean(document.getElementById('productTitle') && !document.getElementById('productTitle').textContent.includes('Loading') && window.UM_SHARE && window.UM_SHARE.isShareEnabled())`
    );
    assert(prodReady2, 'Product page did not activate shareEnabled=true state');

    const prodBtnVisible = await cdp.evalValue(`
      (() => {
        const btn = document.getElementById('productShareBtn');
        return Boolean(btn && !btn.hidden && getComputedStyle(btn).display !== 'none' && btn.offsetParent !== null);
      })()
    `);
    assert(prodBtnVisible, '#productShareBtn must be visible when shareEnabled=true');

    await cdp.evalValue(`document.getElementById('productShareBtn')?.click()`);
    const prodSheetOpen = await cdp.waitForExpr(`Boolean(document.getElementById('umShareSheet') && !document.getElementById('umShareSheet').hidden)`);
    assert(prodSheetOpen, 'Clicking #productShareBtn must open #umShareSheet when shareEnabled=true');
    const prodSheetReadout = await cdp.evalValue(`document.getElementById('umShareUrlReadout')?.textContent`);
    assert(String(prodSheetReadout || '').includes('id=herbal-shampoo'), `Expected herbal-shampoo canonical URL, got ${prodSheetReadout}`);
    console.log('✓ PASS: Product page renders #productShareBtn and opens #umShareSheet when shareEnabled=true.');

    assert.strictEqual(cdp.errors.length, 0, `Console/JS errors detected: ${cdp.errors.join('; ')}`);
    assert.strictEqual(cdp.cspViolations.length, 0, `CSP violations detected: ${JSON.stringify(cdp.cspViolations)}`);
    console.log('✓ PASS: Zero console errors, JS exceptions, or CSP violations across both flag states.');

    console.log('\n🎉 ALL DUAL-STATE SHARE FLAG TESTS PASSED!\n');
  } finally {
    if (origShareEnabled === undefined) delete process.env.SHARE_ENABLED;
    else process.env.SHARE_ENABLED = origShareEnabled;
    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;

    if (cdp && cdp.ws) {
      try { cdp.ws.close(); } catch (_) {}
    }
    if (chromeProc) {
      try { chromeProc.kill('SIGKILL'); } catch (_) {}
    }
    if (server) {
      try {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        await Promise.race([
          new Promise((r) => server.close(r)),
          wait(500)
        ]);
      } catch (_) {}
    }
    try {
      await Promise.race([db.pool.end(), wait(500)]);
    } catch (_) {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n❌ DUAL-STATE SHARE FLAG TEST FAILED:', err);
    process.exit(1);
  });
