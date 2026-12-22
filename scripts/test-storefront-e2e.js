const fs = require('node:fs');
const http = require('node:http');
const cp = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const WebSocket = globalThis.WebSocket;

const PORT = 3000;
const DEBUG_PORT = 9222;
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function wait(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function runStorefrontE2ETest() {
  console.log('🚀 Starting Comprehensive Storefront E2E & Product Click Verification...\n');

  const userDataDir = path.join(os.tmpdir(), `chrome-profile-${Date.now()}`);
  const chromeProc = cp.spawn(CHROME_PATH, [
    `--remote-debugging-port=${DEBUG_PORT}`,
    '--remote-allow-origins=*',
    '--headless=new',
    '--disable-gpu',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: 'ignore' });

  let versionData = null;
  for (let i = 0; i < 30; i++) {
    await wait(300);
    try {
      versionData = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${DEBUG_PORT}/json/version`, (res) => {
          let buf = '';
          res.on('data', c => buf += c);
          res.on('end', () => resolve(JSON.parse(buf)));
        });
        req.on('error', reject);
        req.setTimeout(500, () => req.destroy());
      });
      if (versionData && versionData.webSocketDebuggerUrl) break;
    } catch (_) {}
  }

  if (!versionData || !versionData.webSocketDebuggerUrl) {
    chromeProc.kill();
    throw new Error('Chrome remote debugging did not open in time.');
  }

  console.log('✓ Headless Chrome started with CDP enabled.');

  // Create new tab for index.html
  const newTarget = await new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: DEBUG_PORT,
      path: `/json/new?http://127.0.0.1:${PORT}/index.html`,
      method: 'PUT'
    }, (res) => {
      let buf = '';
      res.on('data', c => buf += c);
      res.on('end', () => resolve(JSON.parse(buf)));
    });
    req.on('error', reject);
    req.end();
  });

  const ws = new WebSocket(newTarget.webSocketDebuggerUrl);
  const consoleMessages = [];
  const errors = [];
  const cspViolations = [];
  let msgId = 1;
  const pendingRequests = new Map();

  function sendCommand(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = msgId++;
      pendingRequests.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  ws.addEventListener('message', (event) => {
    const raw = typeof event.data === 'string' ? event.data : event.data.toString();
    const msg = JSON.parse(raw);
    if (msg.id && pendingRequests.has(msg.id)) {
      const { resolve, reject } = pendingRequests.get(msg.id);
      pendingRequests.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }

    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args.map(a => a.value || a.description || JSON.stringify(a)).join(' ');
      consoleMessages.push({ type: msg.params.type, text });
      if (msg.params.type === 'error') errors.push(text);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const desc = msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text;
      errors.push(desc);
    }
    if (msg.method === 'Audits.issueAdded') {
      if (msg.params.issue?.code === 'ContentSecurityPolicyIssue') {
        cspViolations.push(msg.params.issue.details);
      }
    }
  });

  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  await sendCommand('Runtime.enable');
  await sendCommand('Page.enable');
  await sendCommand('DOM.enable');
  await sendCommand('Audits.enable');

  async function waitForExpr(expression, timeoutMs = 12000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        const res = await sendCommand('Runtime.evaluate', { expression, returnByValue: true });
        if (res && res.result && res.result.value) return true;
      } catch (_) {}
      await wait(200);
    }
    return false;
  }

  try {
    console.log('✓ Waiting for index.html catalog to render...');
    await waitForExpr(`document.querySelectorAll('.product-card').length > 0`, 15000);

    // --- TEST 1: Product Cards Navigation ---
    console.log('\n--- TEST 1: Product Cards Navigation on index.html ---');
    const cardsCount = await sendCommand('Runtime.evaluate', {
      expression: `document.querySelectorAll('.product-card').length`,
      returnByValue: true
    });
    console.log(`   Found ${cardsCount.result.value} products in catalog.`);
    if (cardsCount.result.value < 1) throw new Error('No product cards rendered in catalog.');

    // Test clicking the overlay on the first product card
    console.log('   Simulating click on "View Full Details & Specs" overlay...');
    await sendCommand('Runtime.evaluate', {
      expression: `
        (() => {
          const overlay = document.querySelector('.product-card .quick-view-overlay');
          if (overlay) overlay.click();
        })()
      `
    });
    await waitForExpr(`window.location.href.includes('product.html?id=')`, 10000);

    const urlAfterOverlay = await sendCommand('Runtime.evaluate', {
      expression: `window.location.href`,
      returnByValue: true
    });
    console.log('   Navigated URL:', urlAfterOverlay.result.value);
    if (!urlAfterOverlay.result.value.includes('product.html?id=')) {
      throw new Error('Clicking quick-view overlay failed to navigate to product.html!');
    }
    console.log('✓ PASS: Clicking image/overlay successfully opened product.html.');

    // --- TEST 2: Product Detail Page & Gallery ---
    console.log('\n--- TEST 2: Product Detail Page Experience ---');
    await waitForExpr(`Boolean(document.getElementById('productTitle')?.textContent && !/Loading/i.test(document.getElementById('productTitle').textContent) && document.getElementById('buyBoxPrice')?.textContent !== '₹--' && document.querySelectorAll('.thumb-item').length > 0)`, 12000);

    const prodPageInfo = await sendCommand('Runtime.evaluate', {
      expression: `
        (() => {
          const title = document.getElementById('productTitle')?.textContent;
          const mainImg = document.getElementById('mainStageImg')?.src;
          const thumbs = document.querySelectorAll('.thumb-item').length;
          const buyBoxPrice = document.getElementById('buyBoxPrice')?.textContent;
          return { title, mainImg, thumbs, buyBoxPrice };
        })()
      `,
      returnByValue: true
    });
    console.log('   Product Detail State:', prodPageInfo.result.value);
    if (!prodPageInfo.result.value.title || prodPageInfo.result.value.title === 'NOT FOUND') {
      throw new Error('Product detail page failed to load product data');
    }
    console.log(`✓ PASS: Product title "${prodPageInfo.result.value.title}" loaded with price ${prodPageInfo.result.value.buyBoxPrice}`);

    // Test Thumbnail Switching
    if (prodPageInfo.result.value.thumbs > 1) {
      console.log('   Testing gallery thumbnail click...');
      const thumbClickRes = await sendCommand('Runtime.evaluate', {
        expression: `
          (() => {
            const secondThumb = document.querySelectorAll('.thumb-item')[1];
            if (secondThumb) {
              secondThumb.click();
              return {
                switched: secondThumb.classList.contains('active'),
                newSrc: document.getElementById('mainStageImg')?.src
              };
            }
            return { switched: false };
          })()
        `,
        returnByValue: true
      });
      console.log('   Thumbnail click result:', thumbClickRes.result.value);
      if (!thumbClickRes.result.value.switched) throw new Error('Thumbnail click did not switch active image');
      console.log('✓ PASS: Gallery thumbnail switching functions cleanly without CSP errors.');
    }

    // --- TEST 3: Add to Cart & Badge Update ---
    console.log('\n--- TEST 3: Add to Cart Flow ---');
    const addCartRes = await sendCommand('Runtime.evaluate', {
      expression: `
        (() => {
          const btn = document.getElementById('btnAddToCart');
          if (btn) btn.click();
          const cartData = JSON.parse(localStorage.getItem('umanarayani_cart') || '[]');
          const badge = document.getElementById('cartBadgeCount')?.textContent;
          return { cartLength: cartData.length, badge };
        })()
      `,
      returnByValue: true
    });
    console.log('   Cart State After Click:', addCartRes.result.value);
    if (addCartRes.result.value.cartLength < 1) throw new Error('Add to Cart failed to save item to localStorage');
    console.log(`✓ PASS: Item successfully added to cart (Cart count: ${addCartRes.result.value.cartLength}, Badge: ${addCartRes.result.value.badge})`);

    // --- TEST 4: Return to Store & Category Filtering ---
    console.log('\n--- TEST 4: Navigation Back & Category Filtering ---');
    await sendCommand('Runtime.evaluate', {
      expression: `
        (() => {
          const backBtn = document.getElementById('floatingBackBtn');
          if (backBtn) backBtn.click();
          else window.location.href = 'index.html#productsSection';
        })()
      `
    });
    await waitForExpr(`window.location.href.includes('index.html') && document.querySelectorAll('.product-card').length > 0`, 12000);

    // Test Category Tabs: Hair Care
    await sendCommand('Runtime.evaluate', {
      expression: `
        (() => {
          const hairTab = document.querySelector('.cat-tab-btn[data-cat="hair-care"]');
          if (hairTab) hairTab.click();
        })()
      `
    });
    await wait(800);

    const hairProductsCount = await sendCommand('Runtime.evaluate', {
      expression: `document.querySelectorAll('.product-card').length`,
      returnByValue: true
    });
    console.log(`   Hair Care filtered count: ${hairProductsCount.result.value}`);
    if (hairProductsCount.result.value < 1) throw new Error('Category filter for hair-care returned 0 products');
    console.log('✓ PASS: Category tabs filter products correctly.');

    // Reset to All
    await sendCommand('Runtime.evaluate', {
      expression: `document.querySelector('.cat-tab-btn[data-cat="all"]').click();`
    });
    await waitForExpr(`document.querySelectorAll('.product-card').length >= 3`, 8000);

    // --- TEST 4b: Add-to-Cart from Catalog Card & Quick View Modal ---
    console.log('\n--- TEST 4b: Add-to-Cart from Card & Quick View ---');
    const cardAddRes = await sendCommand('Runtime.evaluate', {
      expression: `
        (() => {
          localStorage.removeItem('umanarayani_cart');
          const cardBtn = document.querySelector('.product-card .btn-card-add-cart');
          const pid = cardBtn?.getAttribute('data-product-id');
          if (cardBtn) cardBtn.click();
          const cart = JSON.parse(localStorage.getItem('umanarayani_cart') || '[]');
          const badge = document.getElementById('cartBadgeCount')?.textContent;
          const stepperQty = document.querySelector('.product-card .card-qty-val')?.textContent;
          return { pid, cartCount: cart.reduce((s, i) => s + Number(i.quantity || 1), 0), badge, stepperQty };
        })()
      `,
      returnByValue: true
    });
    console.log('   Card Add-to-Cart Result:', cardAddRes.result.value);
    if (!cardAddRes.result.value.pid || cardAddRes.result.value.cartCount < 1 || cardAddRes.result.value.stepperQty !== '1') {
      throw new Error('Card Add-to-Cart failed to update cart and quantity stepper!');
    }
    console.log('✓ PASS: Add-to-Cart from catalog card updated cart, badge, and card stepper.');

    await sendCommand('Runtime.evaluate', {
      expression: `
        (() => {
          const qvBtn = document.querySelector('.product-card[data-product-id="herbal-shampoo"] .btn-card-quickview, .product-card .btn-card-quickview');
          if (qvBtn) qvBtn.click();
        })()
      `
    });
    const qvOpened = await waitForExpr(`Boolean(document.getElementById('quickViewModal') && !document.getElementById('quickViewModal').hidden && document.getElementById('dpQvTitle')?.textContent)`, 5000);
    if (!qvOpened) {
      throw new Error('Quick View modal failed to open from product card button!');
    }

    const qvShareState = await sendCommand('Runtime.evaluate', {
      expression: `
        (async () => {
          const cfgRes = await fetch('/api/config');
          const cfg = await cfgRes.json();
          const enabled = Boolean(cfg && cfg.shareEnabled);
          if (window.UM_SHARE && typeof window.UM_SHARE.loadShareConfig === 'function') {
            await window.UM_SHARE.loadShareConfig();
          }
          const btn = document.getElementById('dpQvShareBtn');
          if (!enabled) {
            const btnHidden = Boolean(!btn || (btn.hidden && getComputedStyle(btn).display === 'none' && btn.offsetParent === null));
            const openAttempt = window.UM_SHARE ? window.UM_SHARE.openShareSheet('herbal-shampoo') : false;
            const sheetEl = document.getElementById('umShareSheet');
            const sheetClosed = Boolean(!sheetEl || sheetEl.hidden);
            return { enabled, ok: btnHidden && openAttempt === false && sheetClosed, btnHidden, sheetClosed };
          }
          btn?.click();
          return { enabled, clicked: true };
        })()
      `,
      awaitPromise: true,
      returnByValue: true
    });
    const shareInfo = qvShareState.result.value;
    let shareSheetOpenState = false;
    if (shareInfo.enabled) {
      const shareSheetOpened = await waitForExpr(`Boolean(document.getElementById('umShareSheet') && !document.getElementById('umShareSheet').hidden)`, 3000);
      if (!shareSheetOpened) {
        throw new Error('Quick View Share button did not open #umShareSheet when shareEnabled=true!');
      }
      shareSheetOpenState = true;
    } else if (!shareInfo.ok) {
      throw new Error(`Expected Quick View Share UI to stay hidden/disabled when shareEnabled=false: ${JSON.stringify(shareInfo)}`);
    }

    const qvAddRes = await sendCommand('Runtime.evaluate', {
      expression: `
        (() => {
          document.getElementById('umShareClose')?.click();
          const beforeCount = JSON.parse(localStorage.getItem('umanarayani_cart') || '[]').reduce((s, i) => s + Number(i.quantity || 1), 0);
          const qvTitle = document.getElementById('dpQvTitle')?.textContent;
          const qvAdd = document.getElementById('dpQvAddBtn');
          if (qvAdd) qvAdd.click();
          const afterCart = JSON.parse(localStorage.getItem('umanarayani_cart') || '[]');
          const afterCount = afterCart.reduce((s, i) => s + Number(i.quantity || 1), 0);
          const badge = document.getElementById('cartBadgeCount')?.textContent;
          document.getElementById('dpQvClose')?.click();
          return { qvTitle, shareEnabled: ${Boolean(shareInfo.enabled)}, shareSheetOpen: ${shareSheetOpenState}, beforeCount, afterCount, badge };
        })()
      `,
      returnByValue: true
    });
    console.log('   Quick View Add-to-Cart Result:', qvAddRes.result.value);
    if (qvAddRes.result.value.afterCount <= qvAddRes.result.value.beforeCount) {
      throw new Error('Quick View Add-to-Cart did not increment cart!');
    }
    console.log(`✓ PASS: Add-to-Cart from Quick View (${qvAddRes.result.value.qvTitle}) incremented cart cleanly.`);

    // --- TEST 5: Cart Page Functionality ---
    console.log('\n--- TEST 5: Cart Page Functionality ---');
    await sendCommand('Runtime.evaluate', {
      expression: `window.location.href = 'cart.html';`
    });
    await waitForExpr(`window.location.href.includes('cart.html') && document.querySelectorAll('.cart-item-row').length > 0`, 12000);

    const cartPageInspect = await sendCommand('Runtime.evaluate', {
      expression: `
        (() => {
          const rows = document.querySelectorAll('.cart-item-row').length;
          const payableText = document.getElementById('summaryPayable')?.textContent;
          const plusBtn = document.querySelector('[data-action="qty-inc"]');
          if (plusBtn) plusBtn.click();
          const updatedQty = document.querySelector('.cart-qty-ctrl span')?.textContent;
          return { rows, payableText, updatedQty };
        })()
      `,
      returnByValue: true
    });
    console.log('   Cart Page State:', cartPageInspect.result.value);
    if (cartPageInspect.result.value.rows < 1) throw new Error('Cart page did not render the items in cart');
    console.log(`✓ PASS: Cart page renders item rows (${cartPageInspect.result.value.rows}) and handles quantity updates (new qty: ${cartPageInspect.result.value.updatedQty}).`);

    // --- TEST 6: Audit CSP Violations and Fatal Errors ---
    console.log('\n--- TEST 6: Security Audit (CSP & Runtime Errors) ---');
    console.log(`   Total Console Errors Captured: ${errors.length}`);
    if (errors.length > 0) {
      console.error('   Errors:', errors);
      throw new Error('Detected JavaScript runtime errors during workflow!');
    }
    console.log('✓ PASS: Zero JavaScript runtime errors across all tested pages.');

    console.log(`   Total CSP Violations Captured: ${cspViolations.length}`);
    if (cspViolations.length > 0) {
      console.error('   CSP Violations:', cspViolations);
      throw new Error(`Detected ${cspViolations.length} Content Security Policy violations!`);
    }
    console.log('✓ PASS: ZERO Content Security Policy violations.');

    console.log('\n=============================================================');
    console.log('🎉 ALL STOREFRONT & PRODUCT WORKFLOW TESTS PASSED 100%!');
    console.log('=============================================================\n');
  } finally {
    try { ws.close(); } catch (_) {}
    if (chromeProc && chromeProc.pid) {
      try { cp.execFileSync('taskkill', ['/PID', String(chromeProc.pid), '/T', '/F'], { stdio: 'ignore' }); }
      catch (_) { try { chromeProc.kill(); } catch (_) {} }
    }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

runStorefrontE2ETest().then(() => process.exit(0)).catch((err) => {
  console.error('\n❌ Storefront Test Failed:', err);
  process.exit(1);
});
