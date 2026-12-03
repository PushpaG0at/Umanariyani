/**
 * ==============================================================================
 * UMANARAYNI AYURVEDA — SOCIAL PROOF REMOVAL & VERIFIED REVIEWS TEST SUITE
 * ==============================================================================
 * Verifies:
 * 1. Seed files (products.json, reviews.json, users.json, seed-products.sql)
 *    contain zero fake ratings/counts, zero Bestseller/Amazon's Choice badges,
 *    zero fake reviews, and zero sample user accounts.
 * 2. New admin-created products start at 0 rating / 0 ratingCount (never 5.0/1),
 *    and admin edits cannot override rating or ratingCount.
 * 3. UI & Structured Data (Chrome CDP): product with 0 reviews renders NO stars
 *    on catalog cards, search dropdown, or product header, shows "No reviews yet"
 *    and "Be the first to review" prompt on the product page ONLY, and emits
 *    Product JSON-LD with ZERO aggregateRating.
 * 4. Review submission gates:
 *    - Rejects unauthenticated users (401)
 *    - Rejects authenticated users without a paid/delivered order for the product (403)
 *    - Rejects users with Pending/Cancelled orders or Paid order for another product (403)
 *    - Enforces 1 review per order item (409 on duplicate)
 *    - Starts pending (hidden from public + 0 aggregate until admin approves)
 *    - Rejects rating edits via moderation endpoint (400)
 *    - Admin approve/reject updates aggregate dynamically & writes admin_audit_logs
 *    - Once approved, product UI displays verified badge + stars + JSON-LD aggregateRating
 * 5. Inflated 1,245+ / Community Patrons counter removed from API & DOM.
 * 6. Cleanup script runs DRY-RUN cleanly by default, aborts on bad confirmation,
 *    and never flags reviews linked to Paid/Delivered orders.
 * ==============================================================================
 */

require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const jwt = require('jsonwebtoken');
const db = require('../db');
const {
  cleanupFakeSocialProof,
  assertValidBackupArtifact,
  classifyReviewCandidate,
  SEED_REVIEW_IDS,
  CONFIRM_PHRASE
} = require('./cleanup-fake-social-proof');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3291;
const CDP_PORT = 9231;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SESSION_SECRET = process.env.SESSION_SECRET || 'umanarayani_sacred_ayurveda_jwt_secret_2026_salt';

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function request(method, reqPath, body = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, BASE_URL);
    const options = {
      method,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...extraHeaders
      }
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, data: json, raw: data });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function stopProc(proc) {
  if (!proc || !proc.pid) return;
  try {
    execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  } catch (_) {
    try { proc.kill('SIGKILL'); } catch (_) {}
  }
}

async function openChrome(cdpPort) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'um-social-test-'));
  const chromeProc = spawn(CHROME_PATH, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: 'ignore' });

  let targets = null;
  for (let i = 0; i < 30; i++) {
    try {
      const r = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${cdpPort}/json/list`, (res) => {
          let buf = '';
          res.on('data', (c) => (buf += c));
          res.on('end', () => {
            try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
          });
        }).on('error', reject);
      });
      if (Array.isArray(r) && r.length > 0) {
        targets = r;
        break;
      }
    } catch (_) {}
    await wait(250);
  }
  if (!targets) throw new Error('Chrome failed to start CDP');

  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const cspIssues = [];
  const runtimeErrors = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Audits.issueAdded' && msg.params?.issue?.code === 'ContentSecurityPolicyIssue') {
      cspIssues.push(msg.params.issue.details);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      runtimeErrors.push(msg.params.exceptionDetails?.text || 'Runtime exception');
    }
  });

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evalJs(expression) {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'Eval error');
    return res.result ? res.result.value : undefined;
  }

  async function waitForEval(expression, timeoutMs = 12000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        if (await evalJs(expression)) return true;
      } catch (_) {}
      await wait(200);
    }
    return false;
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Audits.enable');

  return {
    send,
    evalJs,
    waitForEval,
    cspIssues,
    runtimeErrors,
    close: () => {
      try { ws.close(); } catch (_) {}
      stopProc(chromeProc);
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
    }
  };
}

async function runTests() {
  console.log('======================================================================');
  console.log('🛡️  UMANARAYNI SOCIAL PROOF & VERIFIED REVIEWS TEST SUITE');
  console.log('======================================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`  ✅ PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAIL: ${name} -> ${err.message}`);
      failed++;
    }
  }

  const ts = Date.now();
  const createdProductName = `Test Pure Tulsi Tonic ${ts}`;
  let createdProductId = '';
  const buyerUserId = `usr_buyer_${ts}`;
  const buyerEmail = `verified_buyer_${ts}@umanarayni-test.com`;
  const otherUserId = `usr_unverified_${ts}`;
  const otherEmail = `unverified_${ts}@umanarayni-test.com`;
  const adminEmail = 'admin@umanarayni.com';
  const orderIdsToClean = [];
  const reviewIdsToClean = [];

  const adminToken = jwt.sign(
    { id: 'usr_admin_test', email: adminEmail, role: 'admin', totpVerified: true },
    SESSION_SECRET,
    { expiresIn: '1h' }
  );
  const buyerToken = jwt.sign(
    { id: buyerUserId, name: 'Karan Verified', email: buyerEmail, role: 'user' },
    SESSION_SECRET,
    { expiresIn: '1h' }
  );
  const otherToken = jwt.sign(
    { id: otherUserId, name: 'Ravi Unverified', email: otherEmail, role: 'user' },
    SESSION_SECRET,
    { expiresIn: '1h' }
  );

  let serverProc = null;
  let cdp = null;

  try {
    // 1. Static Seed Integrity Tests
    await test('Seed files contain 0 ratings, 0 fake badges, 0 seed reviews, and 0 sample users', async () => {
      const prods = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'products.json'), 'utf8'));
      for (const p of prods) {
        assert.strictEqual(p.rating, undefined, `data/products.json ${p.id} still has rating`);
        assert.strictEqual(p.ratingCount, undefined, `data/products.json ${p.id} still has ratingCount`);
        assert.ok(!/bestseller|amazon'?s choice/i.test(String(p.badge || '')), `Fake badge on ${p.id}: ${p.badge}`);
      }
      const revs = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'reviews.json'), 'utf8'));
      assert.strictEqual(Object.keys(revs).length, 0, 'data/reviews.json must be empty {}');

      const users = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'users.json'), 'utf8'));
      assert.strictEqual(users.length, 0, 'data/users.json must be empty []');

      const sql = fs.readFileSync(path.join(ROOT, 'scripts', 'seed-products.sql'), 'utf8');
      assert.ok(!sql.includes("'Bestseller'"), 'seed-products.sql must not contain Bestseller badge');
      assert.ok(!sql.includes("Amazon''s Choice"), "seed-products.sql must not contain Amazon's Choice badge");
      assert.ok(!sql.includes("'4.80'") && !sql.includes("'4.90'") && !sql.includes("'4.70'"), 'seed-products.sql must not contain hardcoded ratings');

      const seederSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'seed-initial-data.js'), 'utf8');
      assert.ok(!seederSrc.includes('reviews.json'), 'seed-initial-data.js must not seed reviews.json');
      assert.ok(!seederSrc.includes('p.rating || 5.0'), 'seed-initial-data.js must not default rating to 5.0');
    });

    // Boot server on test port with default production review rate limit (10 per 15 min)
    serverProc = spawn('node', ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT) },
      stdio: 'ignore'
    });
    for (let i = 0; i < 40; i++) {
      try {
        const h = await request('GET', '/health');
        if (h.status === 200) break;
      } catch (_) {}
      await wait(250);
    }

    // Seed temporary test users directly in DB
    await db.query(
      `INSERT INTO users (id, name, email, password, role, is_verified, joinedDate) VALUES
       (?, 'Karan Verified', ?, 'hash', 'user', TRUE, NOW()),
       (?, 'Ravi Unverified', ?, 'hash', 'user', TRUE, NOW())`,
      [buyerUserId, buyerEmail, otherUserId, otherEmail]
    );

    // 2. New admin-created product starts at 0 rating / 0 reviews & ignores tampered ratings
    await test('New admin product starts at rating=0, ratingCount=0 and strips fake badge/rating injection', async () => {
      const res = await request('POST', '/api/products', {
        name: createdProductName,
        subtitle: 'Clean Botanical Formula',
        category: 'Hair Care',
        price: 399,
        mrp: 499,
        rating: 4.9,
        ratingCount: 999,
        badge: 'Bestseller'
      }, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(res.status, 201, `Create failed: ${res.raw}`);
      createdProductId = res.data.product.id;
      assert.strictEqual(res.data.product.rating, 0, 'Expected new product rating = 0');
      assert.strictEqual(res.data.product.ratingCount, 0, 'Expected new product ratingCount = 0');
      assert.strictEqual(res.data.product.badge, '', 'Expected fake Bestseller badge stripped');

      const putRes = await request('PUT', `/api/products/${createdProductId}`, {
        price: 389,
        rating: 5.0,
        ratingCount: 500,
        badge: "Amazon's Choice"
      }, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(putRes.status, 200);
      assert.strictEqual(putRes.data.product.rating, 0, 'Admin PUT must not set rating');
      assert.strictEqual(putRes.data.product.ratingCount, 0, 'Admin PUT must not set ratingCount');
      assert.strictEqual(putRes.data.product.badge, '', "Admin PUT must strip Amazon's Choice badge");
    });

    // 3. Inflated patron counters removed
    await test('Visitor/patron stats never return 1,240+ inflated numbers', async () => {
      const res = await request('GET', '/api/users/active?sessionId=test_social_proof_sess');
      assert.strictEqual(res.status, 200);
      assert.ok(!String(res.data.message).includes('1,24'), 'Must not include 1,24x inflated copy');
      assert.ok(!String(res.data.totalFormatted).endsWith('+'), 'totalFormatted must not append fake +');
      const [uCnt] = await db.query('SELECT COUNT(*) AS cnt FROM users');
      assert.strictEqual(res.data.totalUsers, Number(uCnt[0].cnt), 'totalUsers must equal real registered user count');
    });

    // 4. Zero-review product UI + JSON-LD check via Chrome CDP
    cdp = await openChrome(CDP_PORT);

    await test('Zero-review product shows no stars anywhere, "No reviews yet" on card/header, product-only prompt, and zero JSON-LD aggregateRating', async () => {
      await cdp.send('Page.navigate', { url: `${BASE_URL}/` });
      await cdp.waitForEval(`Boolean(document.querySelector('.product-card[data-product-id="${createdProductId}"]'))`, 15000);

      const homeCheck = await cdp.evalJs(`
        (() => {
          const card = document.querySelector('.product-card[data-product-id="${createdProductId}"]');
          const pill = document.querySelector('.live-users-pill');
          const topText = pill?.textContent || '';
          const pillHidden = !pill || pill.hasAttribute('hidden') || window.getComputedStyle(pill).display === 'none';
          return {
            foundCard: Boolean(card),
            starsInsideCard: card ? card.querySelectorAll('.stars-group').length : -1,
            cardText: card ? card.textContent : '',
            topText,
            pillHidden
          };
        })()
      `);
      assert.strictEqual(homeCheck.foundCard, true, 'New zero-review product card rendered on home');
      assert.strictEqual(homeCheck.starsInsideCard, 0, 'Home card must hide star icons at 0 reviews');
      assert.ok(homeCheck.cardText.includes('No reviews yet'), 'Home card must show "No reviews yet"');
      assert.ok(!homeCheck.cardText.includes('Be the first to review'), '"Be the first to review" must be product page only');
      assert.strictEqual(homeCheck.pillHidden, true, 'Live visitor pill must remain hidden on launch UI');
      assert.ok(!homeCheck.topText.includes('1,245+') && !homeCheck.topText.includes('Community Patrons'), 'Top bar must not show inflated 1,245+ patrons');

      // Search dropdown check on zero-review product
      await cdp.evalJs(`
        (() => {
          const inp = document.getElementById('globalSearchInput');
          if (inp) {
            inp.focus();
            inp.value = 'Tulsi Tonic';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
        })()
      `);
      await cdp.waitForEval(`Boolean(document.getElementById('searchResultsDropdown')?.textContent?.includes('Tulsi Tonic'))`, 6000);
      const searchCheck = await cdp.evalJs(`document.getElementById('searchResultsDropdown')?.textContent || ''`);
      assert.ok(!searchCheck.includes('★'), 'Search dropdown must not show stars for 0-review products');

      // Navigate to product page
      await cdp.send('Page.navigate', { url: `${BASE_URL}/product.html?id=${encodeURIComponent(createdProductId)}` });
      await cdp.waitForEval(`Boolean(document.getElementById('productTitle')?.textContent?.trim()?.length > 0 && document.getElementById('ratingsCountLink')?.textContent?.includes('No reviews yet'))`, 15000);

      const prodZeroCheck = await cdp.evalJs(`
        (() => {
          const starVal = document.getElementById('starRatingText')?.textContent?.trim() || '';
          const starsTxt = document.getElementById('starsContainer')?.textContent?.trim() || '';
          const countLink = document.getElementById('ratingsCountLink')?.textContent || '';
          const overview = document.getElementById('ratingOverviewBox')?.textContent || '';
          const feed = document.getElementById('customerReviewsContainer')?.textContent || '';
          const ldRaw = document.getElementById('productJsonLd')?.textContent || '{}';
          const ld = JSON.parse(ldRaw);
          return {
            starVal,
            starsTxt,
            countLink,
            overview,
            feed,
            ldType: ld['@type'],
            hasAggregateRating: Object.prototype.hasOwnProperty.call(ld, 'aggregateRating')
          };
        })()
      `);
      assert.strictEqual(prodZeroCheck.starVal, '', 'Product header star score must be empty at 0 reviews');
      assert.strictEqual(prodZeroCheck.starsTxt, '', 'Product header stars must be empty at 0 reviews');
      assert.ok(prodZeroCheck.countLink.includes('No reviews yet') && prodZeroCheck.countLink.includes('Be the first to review'), 'Product header must show "No reviews yet" & "Be the first to review"');
      assert.ok(prodZeroCheck.overview.includes('No reviews yet') && prodZeroCheck.overview.includes('Be the first to review'), 'Reviews overview must prompt first review');
      assert.strictEqual(prodZeroCheck.ldType, 'Product', 'JSON-LD @type Product emitted');
      assert.strictEqual(prodZeroCheck.hasAggregateRating, false, 'JSON-LD MUST NOT emit aggregateRating at 0 reviews');
      assert.strictEqual(cdp.cspIssues.length, 0, 'Zero CSP issues allowed');
      assert.strictEqual(cdp.runtimeErrors.length, 0, 'Zero JS runtime errors allowed');
    });

    // 5. Verified purchase gates
    await test('Unauthenticated and unverified users cannot post reviews', async () => {
      // Unauthenticated -> 401
      const noAuth = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Anon',
        rating: 5,
        body: 'This product was great but I did not buy it.'
      });
      assert.strictEqual(noAuth.status, 401, `Expected 401 unauthenticated, got ${noAuth.status}`);

      // Signed-in user with 0 orders -> 403
      const noOrder = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Ravi',
        rating: 5,
        body: 'Attempting to post without any order should fail.'
      }, { Authorization: `Bearer ${otherToken}` });
      assert.strictEqual(noOrder.status, 403, `Expected 403 no order, got ${noOrder.status}`);

      // Create Pending (unpaid) order for otherUser -> still 403
      const pendingOrderId = `ORD_PEND_${ts}`;
      orderIdsToClean.push(pendingOrderId);
      await db.query(
        `INSERT INTO orders (id, userId, customerName, customerEmail, shippingAddress, items, subtotal, total, paymentStatus, orderStatus)
         VALUES (?, ?, 'Ravi', ?, 'Address', ?, 399, 499, 'Pending', 'Pending')`,
        [pendingOrderId, otherUserId, otherEmail, JSON.stringify([{ id: createdProductId, quantity: 1 }])]
      );
      const pendingAttempt = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Ravi',
        rating: 5,
        body: 'Pending unpaid order must not qualify as verified purchase.'
      }, { Authorization: `Bearer ${otherToken}` });
      assert.strictEqual(pendingAttempt.status, 403, `Expected 403 on Pending order, got ${pendingAttempt.status}`);

      // Create Delivered order for DIFFERENT product for otherUser -> still 403
      const diffOrderId = `ORD_DIFF_${ts}`;
      orderIdsToClean.push(diffOrderId);
      await db.query(
        `INSERT INTO orders (id, userId, customerName, customerEmail, shippingAddress, items, subtotal, total, paymentStatus, orderStatus)
         VALUES (?, ?, 'Ravi', ?, 'Address', ?, 649, 749, 'Paid', 'Delivered')`,
        [diffOrderId, otherUserId, otherEmail, JSON.stringify([{ id: 'ayurvedic-hair-oil', quantity: 1 }])]
      );
      const diffProdAttempt = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Ravi',
        rating: 5,
        body: 'Bought a different product, trying to review another.'
      }, { Authorization: `Bearer ${otherToken}` });
      assert.strictEqual(diffProdAttempt.status, 403, `Expected 403 for different product order, got ${diffProdAttempt.status}`);
    });

    // 6. Delivered-only verified purchase gate, 1-per-order-item, moderation (hidden until approved), audit log, & live UI update
    const paidNotDeliveredOrderId = `ORD_PAID_${ts}_1`;
    const deliveredOrderId2 = `ORD_DELIV_${ts}_2`;
    orderIdsToClean.push(paidNotDeliveredOrderId, deliveredOrderId2);

    await test('Paid (not yet Delivered) order is blocked until Delivered; review starts pending, updates aggregate only on admin approval, and logs audit entry', async () => {
      await db.query(
        `INSERT INTO orders (id, userId, customerName, customerEmail, shippingAddress, items, subtotal, total, paymentStatus, orderStatus, city, state)
         VALUES
         (?, ?, 'Karan Verified', ?, 'Addr 1', ?, 399, 499, 'Paid', 'Confirmed', 'Bhopal', 'Madhya Pradesh'),
         (?, ?, 'Karan Verified', ?, 'Addr 2', ?, 399, 499, 'COD', 'Delivered', 'Indore', 'Madhya Pradesh')`,
        [
          paidNotDeliveredOrderId, buyerUserId, buyerEmail, JSON.stringify([{ id: createdProductId, quantity: 1 }]),
          deliveredOrderId2, buyerUserId, buyerEmail, JSON.stringify([{ id: createdProductId, quantity: 1 }])
        ]
      );

      // Explicit Paid + Confirmed order MUST be blocked (only Delivered order #2 is eligible right now)
      const eligBefore = await request('GET', `/api/reviews/${createdProductId}/eligibility`, null, {
        Authorization: `Bearer ${buyerToken}`
      });
      assert.strictEqual(eligBefore.status, 200);
      assert.strictEqual(eligBefore.data.eligibleOrders.some((o) => o.orderId === paidNotDeliveredOrderId), false, 'Paid but non-Delivered order must NOT be eligible');

      const paidOnlyAttempt = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Karan Verified',
        rating: 5,
        body: 'Trying to review a Paid order that has not been Delivered yet.',
        orderId: paidNotDeliveredOrderId
      }, { Authorization: `Bearer ${buyerToken}` });
      assert.strictEqual(paidOnlyAttempt.status, 403, `Expected 403 for Paid-but-Confirmed order, got ${paidOnlyAttempt.status}`);
      assert.strictEqual(paidOnlyAttempt.data?.code, 'VERIFIED_PURCHASE_REQUIRED');

      // Also verify Shipped is still blocked before Delivered
      await db.query("UPDATE orders SET orderStatus = 'Shipped' WHERE id = ?", [paidNotDeliveredOrderId]);
      const shippedAttempt = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Karan Verified',
        rating: 5,
        body: 'Trying to review a Shipped order before delivery.',
        orderId: paidNotDeliveredOrderId
      }, { Authorization: `Bearer ${buyerToken}` });
      assert.strictEqual(shippedAttempt.status, 403, `Expected 403 for Shipped order, got ${shippedAttempt.status}`);

      // Invalid rating 6 & oversized >2000 body rejected cleanly
      const badRating = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Karan',
        rating: 6,
        body: 'Rating above 5 must be rejected cleanly by backend.'
      }, { Authorization: `Bearer ${buyerToken}` });
      assert.strictEqual(badRating.status, 400);

      const overMaxBody = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Karan',
        rating: 5,
        body: 'A'.repeat(2005),
        orderId: paidNotDeliveredOrderId
      }, { Authorization: `Bearer ${buyerToken}` });
      assert.strictEqual(overMaxBody.status, 400, 'Expected 400 when review body exceeds 2000 characters');

      const linkOnlyBody = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Karan',
        rating: 5,
        body: '<script>alert(1)</script> https://evil-phishing.example.com www.promo-spam.in',
        orderId: paidNotDeliveredOrderId
      }, { Authorization: `Bearer ${buyerToken}` });
      assert.strictEqual(linkOnlyBody.status, 400, 'Pure HTML/link injection body must fail min-length after stripping');

      // Mark order #1 as Delivered -> eligibility unlocks cleanly
      await db.query("UPDATE orders SET orderStatus = 'Delivered' WHERE id = ?", [paidNotDeliveredOrderId]);
      const eligAfter = await request('GET', `/api/reviews/${createdProductId}/eligibility`, null, {
        Authorization: `Bearer ${buyerToken}`
      });
      assert.strictEqual(eligAfter.data.eligibleOrders.some((o) => o.orderId === paidNotDeliveredOrderId), true, 'Delivered order must unlock review eligibility');

      // Submit first verified review (linked to now-Delivered order #1)
      const revRes1 = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Karan Verified',
        rating: 5,
        title: 'Clean herbal feel',
        body: 'Pure botanical formula and gentle aroma without greasiness.',
        orderId: paidNotDeliveredOrderId
      }, { Authorization: `Bearer ${buyerToken}` });
      assert.strictEqual(revRes1.status, 201, `Submit rev1 failed: ${revRes1.raw}`);
      assert.strictEqual(revRes1.data.pendingModeration, true);
      assert.strictEqual(revRes1.data.review.verifiedPurchase, true);
      const revId1 = revRes1.data.review.id;
      reviewIdsToClean.push(revId1);

      // Duplicate submission for the SAME order item must fail with 409
      const dupOrderItem = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Karan Verified',
        rating: 4,
        body: 'Trying to review the exact same order item twice.',
        orderId: paidNotDeliveredOrderId
      }, { Authorization: `Bearer ${buyerToken}` });
      assert.strictEqual(dupOrderItem.status, 409, `Expected 409 duplicate order item, got ${dupOrderItem.status}`);

      // Before approval: MUST be hidden from public reviews & product aggregate must remain 0
      const publicBefore = await request('GET', `/api/reviews/${createdProductId}`);
      assert.strictEqual(publicBefore.data.reviews.length, 0, 'Pending review must remain hidden from public GET /api/reviews');
      const prodBefore = await request('GET', `/api/products/${createdProductId}`);
      assert.strictEqual(prodBefore.data.product.rating, 0, 'Product rating must stay 0 before approval');
      assert.strictEqual(prodBefore.data.product.ratingCount, 0, 'Product ratingCount must stay 0 before approval');

      // Admin cannot edit rating/count via moderation endpoint
      const tamperAttempt = await request('POST', `/api/admin/reviews/${revId1}/moderate`, {
        action: 'approve',
        rating: 1,
        ratingCount: 99
      }, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(tamperAttempt.status, 400, 'Admin attempt to tamper rating/ratingCount must fail');

      // Admin approves rev1
      const appRes1 = await request('POST', `/api/admin/reviews/${revId1}/moderate`, {
        action: 'approve',
        note: 'Verified settled order'
      }, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(appRes1.status, 200, `Approve failed: ${appRes1.raw}`);
      assert.strictEqual(appRes1.data.aggregate.rating, 5);
      assert.strictEqual(appRes1.data.aggregate.ratingCount, 1);

      // Submit & approve rev2 on Delivered order #2 with HTML/link injection attempt -> sanitized on backend & safe via textContent
      const revRes2 = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Karan Verified',
        rating: 4,
        title: '<b>Second bottle</b> delivered on time https://spam.example.com',
        body: '<img src=x onerror=alert(1)> Second purchase was delivered safely and works well in summer. www.spam-promo.in',
        orderId: deliveredOrderId2
      }, { Authorization: `Bearer ${buyerToken}` });
      assert.strictEqual(revRes2.status, 201);
      assert.ok(!revRes2.data.review.body.includes('<') && !revRes2.data.review.body.includes('www.'), 'Server must strip HTML tags and links from review body');
      assert.ok(!revRes2.data.review.title.includes('<') && !revRes2.data.review.title.includes('https://'), 'Server must strip HTML tags and links from review title');
      const revId2 = revRes2.data.review.id;
      reviewIdsToClean.push(revId2);

      // Verify BOTH non-admin regular user AND non-TOTP admin token are blocked (403) on all admin review/audit endpoints
      const nonTotpAdminToken = jwt.sign(
        { id: 'usr_admin_nototp', email: adminEmail, role: 'admin' },
        SESSION_SECRET,
        { expiresIn: '1h' }
      );
      for (const [label, tok] of [['non-admin user', otherToken], ['non-TOTP admin', nonTotpAdminToken]]) {
        for (const callSpec of [
          ['GET', '/api/admin/reviews?status=pending', null],
          ['POST', `/api/admin/reviews/${revId2}/moderate`, { action: 'approve' }],
          ['PATCH', `/api/admin/reviews/${revId2}`, { action: 'approve' }],
          ['GET', '/api/admin/audit-logs?resourceType=review', null]
        ]) {
          const blocked = await request(callSpec[0], callSpec[1], callSpec[2], { Authorization: `Bearer ${tok}` });
          assert.strictEqual(blocked.status, 403, `Expected 403 for ${label} on ${callSpec[0]} ${callSpec[1]}, got ${blocked.status}`);
          if (label === 'non-TOTP admin') {
            assert.strictEqual(blocked.data?.code, 'ADMIN_2FA_REQUIRED', `Expected ADMIN_2FA_REQUIRED on ${callSpec[0]} ${callSpec[1]}`);
          }
        }
      }

      const appRes2 = await request('POST', `/api/admin/reviews/${revId2}/moderate`, {
        action: 'approve'
      }, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(appRes2.status, 200);
      assert.strictEqual(appRes2.data.aggregate.rating, 4.5);
      assert.strictEqual(appRes2.data.aggregate.ratingCount, 2);

      // Check audit logs recorded both actions
      const auditRes = await request('GET', '/api/admin/audit-logs?resourceType=review', null, {
        Authorization: `Bearer ${adminToken}`
      });
      assert.strictEqual(auditRes.status, 200);
      const loggedIds = auditRes.data.logs.map((l) => l.resource_id);
      assert.ok(loggedIds.includes(revId1) && loggedIds.includes(revId2), 'Admin audit logs must record moderation actions');

      // Chrome CDP UI now reflects approved verified reviews (4.5, 2 verified reviews, ✓ Verified purchase, JSON-LD aggregateRating)
      await cdp.send('Page.navigate', { url: `${BASE_URL}/product.html?id=${encodeURIComponent(createdProductId)}` });
      await cdp.waitForEval(`Boolean(document.getElementById('starRatingText')?.textContent?.trim() === '4.5' && document.getElementById('customerReviewsContainer')?.innerHTML?.includes('Verified purchase'))`, 15000);
      const prodRatedCheck = await cdp.evalJs(`
        (() => {
          const starVal = document.getElementById('starRatingText')?.textContent?.trim() || '';
          const starsTxt = document.getElementById('starsContainer')?.textContent?.trim() || '';
          const countLink = document.getElementById('ratingsCountLink')?.textContent || '';
          const feedEl = document.getElementById('customerReviewsContainer');
          const feedHtml = feedEl?.innerHTML || '';
          const injectedEls = feedEl ? feedEl.querySelectorAll('.review-text-content *, .review-title-bold *').length : -1;
          const ld = JSON.parse(document.getElementById('productJsonLd')?.textContent || '{}');
          return { starVal, starsTxt, countLink, feedHtml, injectedEls, agg: ld.aggregateRating || null };
        })()
      `);
      assert.strictEqual(prodRatedCheck.starVal, '4.5', 'Header must show 4.5 score');
      assert.ok(prodRatedCheck.starsTxt.includes('★'), 'Header must show star symbols');
      assert.ok(prodRatedCheck.countLink.includes('2 verified reviews'));
      assert.ok(prodRatedCheck.feedHtml.includes('Verified purchase'));
      assert.strictEqual(prodRatedCheck.injectedEls, 0, 'Review text/title must render strictly via textContent with 0 child HTML elements');
      assert.ok(!prodRatedCheck.feedHtml.includes('onerror=') && !prodRatedCheck.feedHtml.includes('spam-promo'), 'Stripped HTML/links must not appear in UI');
      assert.ok(prodRatedCheck.agg && prodRatedCheck.agg['@type'] === 'AggregateRating', 'JSON-LD aggregateRating emitted');
      assert.strictEqual(prodRatedCheck.agg.ratingValue, 4.5);
      assert.strictEqual(prodRatedCheck.agg.reviewCount, 2);

      // Admin rejects rev2 -> aggregate recalculates cleanly back to 5 / 1
      const rejRes2 = await request('POST', `/api/admin/reviews/${revId2}/moderate`, {
        action: 'reject',
        note: 'Test rejection recalculation'
      }, { Authorization: `Bearer ${adminToken}` });
      assert.strictEqual(rejRes2.status, 200);
      assert.strictEqual(rejRes2.data.aggregate.rating, 5);
      assert.strictEqual(rejRes2.data.aggregate.ratingCount, 1);
    });

    // 7. Rate limit enforcement on POST /api/reviews/:productId
    await test('POST /api/reviews/:productId enforces per-user rate limit (429 after max requests)', async () => {
      const rateUserToken = jwt.sign(
        { id: `usr_ratelimit_${ts}`, name: 'Rate Test', email: `ratelimit_${ts}@umanarayni-test.com`, role: 'user' },
        SESSION_SECRET,
        { expiresIn: '1h' }
      );
      let got429 = false;
      for (let i = 0; i < 12; i++) {
        const r = await request('POST', `/api/reviews/${createdProductId}`, {
          author: 'Rate Test',
          rating: 5,
          body: 'Checking rate limiter behavior across repeated submissions.'
        }, { Authorization: `Bearer ${rateUserToken}` });
        if (r.status === 429 && r.data?.code === 'REVIEW_RATE_LIMIT') {
          got429 = true;
          break;
        }
      }
      assert.strictEqual(got429, true, 'Expected 429 REVIEW_RATE_LIMIT after exceeding 10 requests in window');
    });

    // 7. Cleanup script safety & DRY-RUN test
    await test('Cleanup script defaults cleanly to dry-run, rejects bad confirmation, and protects Paid/Delivered-order reviews', async () => {
      // Unit protection check: even if fake name + seed ID criterion could apply, Paid order ALWAYS wins!
      const orderMap = new Map([[paidNotDeliveredOrderId, { id: paidNotDeliveredOrderId, paymentStatus: 'Paid', orderStatus: 'Confirmed' }]]);
      const verdict = classifyReviewCandidate(
        { id: SEED_REVIEW_IDS[0], author: 'Ananya Sharma', orderId: paidNotDeliveredOrderId },
        new Set(),
        orderMap
      );
      assert.strictEqual(verdict.isCandidate, false, 'Real paid-order review must NEVER be candidate for deletion');
      assert.strictEqual(verdict.protectedRealOrder, true);

      // Dry-run CLI exit 0 without --execute
      const dryOut = execFileSync('node', ['scripts/cleanup-fake-social-proof.js'], { cwd: ROOT, encoding: 'utf8' });
      assert.ok(dryOut.includes('DRY RUN COMPLETE: 0 database rows modified'));

      // Wrong confirmation with --execute must fail exit != 0
      let badConfirmFailed = false;
      try {
        execFileSync('node', ['scripts/cleanup-fake-social-proof.js', '--execute', '--confirm=WRONG_PHRASE'], {
          cwd: ROOT,
          stdio: 'pipe'
        });
      } catch (_) {
        badConfirmFailed = true;
      }
      assert.strictEqual(badConfirmFailed, true, 'Cleanup script must abort cleanly on wrong confirmation phrase');

      // Fail-closed SQL backup guard checks (zero DB mutations allowed if backup fails, returns empty, or 0-byte file)
      const backupsDir = path.join(ROOT, 'backups');
      const existingBackups = new Set(fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : []);
      const zeroByteSql = path.join(backupsDir, `empty-test-backup-${ts}.sql`);
      if (!fs.existsSync(backupsDir)) fs.mkdirSync(backupsDir, { recursive: true });
      fs.writeFileSync(zeroByteSql, '');

      try {
        assert.throws(() => assertValidBackupArtifact(null, backupsDir), /invalid or unsuccessful/i);
        assert.throws(() => assertValidBackupArtifact({ success: false }, backupsDir), /invalid or unsuccessful/i);
        assert.throws(() => assertValidBackupArtifact({ filename: `missing-${ts}.sql` }, backupsDir), /does not exist/i);
        assert.throws(() => assertValidBackupArtifact({ filename: path.basename(zeroByteSql), filepath: zeroByteSql }, backupsDir), /empty/i);

        const [revCountBefore] = await db.query('SELECT COUNT(*) AS cnt FROM reviews');
        const [prodBeforeReset] = await db.query('SELECT id, rating, ratingCount FROM products ORDER BY id ASC');

        for (const badBackupFn of [
          async () => { throw new Error('Simulated mysqldump failure'); },
          async () => null,
          async () => ({ success: false }),
          async () => ({ filename: path.basename(zeroByteSql), filepath: zeroByteSql })
        ]) {
          let aborted = false;
          try {
            await cleanupFakeSocialProof({
              argv: ['--execute', `--confirm=${CONFIRM_PHRASE}`],
              runBackupFn: badBackupFn
            });
          } catch (_) {
            aborted = true;
          }
          assert.strictEqual(aborted, true, 'cleanupFakeSocialProof must abort when SQL backup fails or returns empty');
        }

        const [revCountAfter] = await db.query('SELECT COUNT(*) AS cnt FROM reviews');
        const [prodAfterReset] = await db.query('SELECT id, rating, ratingCount FROM products ORDER BY id ASC');
        assert.strictEqual(Number(revCountAfter[0].cnt), Number(revCountBefore[0].cnt), 'Failed backup must leave reviews untouched');
        assert.deepStrictEqual(prodAfterReset, prodBeforeReset, 'Failed backup must leave products untouched');
      } finally {
        try { if (fs.existsSync(zeroByteSql)) fs.unlinkSync(zeroByteSql); } catch (_) {}
        if (fs.existsSync(backupsDir)) {
          for (const f of fs.readdirSync(backupsDir)) {
            if (!existingBackups.has(f) && /^social-proof-precleanup-\d+\.json$/.test(f)) {
              try { fs.unlinkSync(path.join(backupsDir, f)); } catch (_) {}
            }
          }
        }
      }
    });

    // 8. WebP generator production safety checks
    await test('WebP generator disables Chrome fallback in production and uses safe arg arrays', async () => {
      const webpSrc = fs.readFileSync(path.join(ROOT, 'services', 'webpGenerator.js'), 'utf8');
      assert.ok(!/\bexec(Sync)?\s*\(/.test(webpSrc), 'webpGenerator.js must never call child_process.exec/execSync');
      assert.ok(!/shell\s*:\s*true/.test(webpSrc), 'webpGenerator.js must never pass shell: true');
      assert.ok(webpSrc.includes('NODE_ENV') && webpSrc.includes("'production'"), 'webpGenerator.js must check NODE_ENV against production');

      const encoderTypeProd = execFileSync(
        process.execPath,
        ['-e', "const { detectEncoder } = require('./services/webpGenerator'); console.log(detectEncoder().type);"],
        {
          cwd: ROOT,
          env: { ...process.env, NODE_ENV: 'production', PATH: '' },
          encoding: 'utf8'
        }
      ).trim();
      assert.notStrictEqual(encoderTypeProd, 'chrome', 'Production detectEncoder() must NEVER select chrome fallback');
      assert.ok(['sharp', 'cwebp', 'ffmpeg', 'none'].includes(encoderTypeProd), `Unexpected encoder type in production: ${encoderTypeProd}`);
    });

    // 9. Review sanitizer false-positive & XSS/link-stripping parity checks
    await test('Review sanitizer preserves realistic decimals, titles & punctuation while stripping HTML and real links', async () => {
      const vm = require('node:vm');
      const productJsSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'product.js'), 'utf8');
      const fnMatch = productJsSrc.match(/function sanitizeReviewInputText\([\s\S]*?\n\}/);
      assert.ok(fnMatch, 'Could not locate sanitizeReviewInputText in public/js/product.js');
      const clientCtx = {};
      vm.runInNewContext(`${fnMatch[0]}\nthis.sanitizeReviewInputText = sanitizeReviewInputText;`, clientCtx);
      const clientSanitize = clientCtx.sanitizeReviewInputText;
      const serverApp = require('../server');
      const serverSanitize = serverApp.sanitizeReviewField;
      assert.strictEqual(typeof serverSanitize, 'function', 'server.js must export sanitizeReviewField');

      const realisticInputs = [
        'Used for 2.5 months, ₹500 well spent',
        'Dr. Rao recommended it',
        'Rs. 500 value.Great smell',
        'Pure oil.In summer it feels light.Me and family use it.'
      ];
      for (const sample of realisticInputs) {
        assert.strictEqual(clientSanitize(sample), sample, `Client sanitizer mangled realistic review: ${sample}`);
        assert.strictEqual(serverSanitize(sample), sample, `Server sanitizer mangled realistic review: ${sample}`);
      }

      const maliciousInputs = [
        { input: 'Great <script>alert(1)</script> oil', mustExclude: ['<script', '</script>'] },
        { input: '<img src=x onerror=alert(1)> Good hair oil https://spam.example.com/deal', mustExclude: ['<img', 'onerror', 'https://', 'spam.example.com'] },
        { input: 'Visit www.spam-promo.in or bit.ly/3x9 or EVIL.COM', mustExclude: ['www.spam-promo.in', 'bit.ly', 'EVIL.COM'] }
      ];
      for (const { input, mustExclude } of maliciousInputs) {
        for (const [label, fn] of [['client', clientSanitize], ['server', serverSanitize]]) {
          const cleaned = fn(input);
          for (const bad of mustExclude) {
            assert.ok(!cleaned.includes(bad), `${label} sanitizer failed to strip "${bad}" from "${input}"`);
          }
        }
      }

      // Integration round-trip via POST /api/reviews/:productId
      const sanOrderId = `ORD_SAN_${ts}`;
      orderIdsToClean.push(sanOrderId);
      await db.query(
        `INSERT INTO orders (id, userId, customerName, customerEmail, city, state, shippingAddress, items, subtotal, total, paymentStatus, orderStatus)
         VALUES (?, ?, 'Karan Verified', ?, 'Indore', 'Madhya Pradesh', 'Indore, MP', ?, 389, 489, 'Paid', 'Delivered')`,
        [sanOrderId, buyerUserId, buyerEmail, JSON.stringify([{ id: createdProductId, quantity: 1 }])]
      );
      const safeCombined = 'Used for 2.5 months, ₹500 well spent. Dr. Rao recommended it. Rs. 500 value.Great smell';
      const sanPost = await request('POST', `/api/reviews/${createdProductId}`, {
        author: 'Dr. Rao',
        rating: 5,
        title: 'Rs. 500 value.Great smell',
        body: safeCombined,
        orderId: sanOrderId
      }, { Authorization: `Bearer ${buyerToken}` });
      assert.strictEqual(sanPost.status, 201, `Sanitizer integration POST failed: ${sanPost.raw}`);
      reviewIdsToClean.push(sanPost.data.review.id);
      assert.strictEqual(sanPost.data.review.author, 'Dr. Rao');
      assert.strictEqual(sanPost.data.review.title, 'Rs. 500 value.Great smell');
      assert.strictEqual(sanPost.data.review.body, safeCombined);
    });

  } finally {
    if (cdp) cdp.close();
    stopProc(serverProc);
    try {
      if (reviewIdsToClean.length > 0) {
        await db.query('DELETE FROM reviews WHERE id IN (?)', [reviewIdsToClean]);
        await db.query("DELETE FROM admin_audit_logs WHERE resource_type = 'review' AND resource_id IN (?)", [reviewIdsToClean]);
      }
      if (orderIdsToClean.length > 0) {
        await db.query('DELETE FROM orders WHERE id IN (?)', [orderIdsToClean]);
      }
      if (createdProductId) {
        await db.query('DELETE FROM products WHERE id = ?', [createdProductId]);
        await db.query("DELETE FROM admin_audit_logs WHERE resource_type = 'product' AND resource_id = ?", [createdProductId]);
      }
      await db.query('DELETE FROM users WHERE id IN (?)', [[buyerUserId, otherUserId]]);
    } catch (cleanErr) {
      console.warn('Warning cleaning temporary test rows:', cleanErr.message);
    }
    await db.pool.end().catch(() => {});
  }

  console.log('\n======================================================================');
  console.log(`SOCIAL PROOF TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================================\n');
  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((err) => {
  console.error('Fatal test suite error:', err);
  process.exit(1);
});
