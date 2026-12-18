/**
 * UMANARAYNI AYURVEDA — KYC READINESS, SHIPPING RULE & ORDER PII PROTECTION TESTS
 * Tests:
 * 1. PHONEPE_ENABLED feature toggle (case-insensitive, default false in production, 503 guard, public /api/config)
 * 2. Single source of truth shipping rule (orders >= ₹999 free, < ₹999 flat ₹100) across unit & server endpoints
 * 3. GET /api/orders/:id & GET /api/orders PII authorization (owner JWT, email-match owner, admin JWT, HMAC orderResultToken)
 */

require('dotenv').config({ override: true });
const http = require('node:http');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const db = require('../db');
const app = require('../server');
const { isPhonePeEnabled } = require('../services/phonepe');
const { calculateShippingFee, getShippingConfig } = require('../services/shippingConfig');
const { signOrderResultToken, verifyOrderResultToken } = require('../services/orderTokenService');
const { signHumanVerificationToken } = require('../services/humanVerificationService');
const { sanitizeFallbackText, normalizeForComparison } = require('./sync-compliant-products');

const SESSION_SECRET = process.env.SESSION_SECRET || 'umanarayani_sacred_ayurveda_jwt_secret_2026_salt';

function makeRequest(baseUrl, path, method = 'GET', body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const req = http.request({
      method,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      headers: {
        'Content-Type': 'application/json',
        ...headers
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ statusCode: res.statusCode, headers: res.headers, data: json, raw: data });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function buildTestAddress(fullName, email) {
  return {
    fullName,
    mobile: '9876543210',
    email,
    addressLine1: 'Home No. 131, Old Shiv Nagar, Anand Nagar',
    city: 'Bhopal',
    state: 'Madhya Pradesh',
    pincode: '462022'
  };
}

function assertNoOrderPii(rawBody) {
  const lower = String(rawBody || '').toLowerCase();
  assert(!lower.includes('customeremail'), 'Response must not expose customerEmail');
  assert(!lower.includes('customerphone'), 'Response must not expose customerPhone');
  assert(!lower.includes('shippingaddress'), 'Response must not expose shippingAddress');
  assert(!lower.includes('kyc_user_a@example.com'), 'Response must not expose owner email');
  assert(!lower.includes('kyc_guest@example.com'), 'Response must not expose guest email');
}

async function main() {
  console.log('\n=============================================================');
  console.log('🛡️  UMANARAYNI KYC READINESS, SHIPPING & PII PROTECTION TESTS');
  console.log('=============================================================\n');

  const origPhonePeEnabled = process.env.PHONEPE_ENABLED;
  const origShareEnabled = process.env.SHARE_ENABLED;
  const origNodeEnv = process.env.NODE_ENV;
  const createdOrderIds = [];
  const tempProductId = `kyc_test_998_${Date.now()}`;
  const trackedProducts = ['ayurvedic-hair-oil', 'ayurvedic-ubtan', 'ayurvedic-mehndi'];
  const stockSnapshot = new Map();

  let testServer = null;
  let passed = 0;
  let failed = 0;

  async function runTest(name, fn) {
    try {
      await fn();
      console.log(`  [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`  [FAIL] ${name}: ${err.message}`);
      failed++;
    }
  }

  function restoreEnv() {
    if (origPhonePeEnabled === undefined) delete process.env.PHONEPE_ENABLED;
    else process.env.PHONEPE_ENABLED = origPhonePeEnabled;

    if (origShareEnabled === undefined) delete process.env.SHARE_ENABLED;
    else process.env.SHARE_ENABLED = origShareEnabled;

    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;
  }

  try {
    // Save product stock counts before test mutations
    const [existingRows] = await db.query(
      'SELECT id, stockCount, inStock FROM products WHERE id IN (?, ?, ?)',
      trackedProducts
    );
    for (const row of existingRows) {
      stockSnapshot.set(row.id, { stockCount: Number(row.stockCount), inStock: Boolean(row.inStock) });
      // Ensure sufficient stock for clean boundary testing, restored afterwards
      if (Number(row.stockCount) < 20) {
        await db.query('UPDATE products SET stockCount = 20, inStock = TRUE WHERE id = ?', [row.id]);
      }
    }

    // Create temporary ₹998 active product for exact 998 vs 999 threshold testing
    await db.query(
      `INSERT INTO products (id, name, subtitle, tagline, category, price, volume, image, inStock, stockCount, shortDescription, description)
       VALUES (?, 'KYC Test Pack 998', 'Boundary test pack', 'Pure Nature, Pure Care.', 'Hair Care', 998.00, '200ml', 'images/hair-oil.jpg', TRUE, 20, 'Boundary test', 'Boundary test')`,
      [tempProductId]
    );

    process.env.NODE_ENV = 'test';
    testServer = await new Promise(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${testServer.address().port}`;
    const humanCookie = `human_verified=${signHumanVerificationToken()}`;

    // ==================== 1. PHONEPE_ENABLED FEATURE TOGGLE ====================
    console.log('--- 1. Testing PHONEPE_ENABLED Feature Toggle ---');

    await runTest('isPhonePeEnabled respects case-insensitive flags and production default false', async () => {
      process.env.PHONEPE_ENABLED = 'false';
      assert.strictEqual(isPhonePeEnabled(), false);
      process.env.PHONEPE_ENABLED = 'FALSE';
      assert.strictEqual(isPhonePeEnabled(), false);
      process.env.PHONEPE_ENABLED = 'true';
      assert.strictEqual(isPhonePeEnabled(), true);
      process.env.PHONEPE_ENABLED = 'TRUE';
      assert.strictEqual(isPhonePeEnabled(), true);

      delete process.env.PHONEPE_ENABLED;
      process.env.NODE_ENV = 'production';
      assert.strictEqual(isPhonePeEnabled(), false, 'Unset in production must default to false');

      process.env.NODE_ENV = 'test';
      assert.strictEqual(isPhonePeEnabled(), true, 'Unset in test must allow sandbox testing');
    });

    await runTest('GET /api/config & /api/checkout/config expose safe checkout flags and zero secrets', async () => {
      process.env.PHONEPE_ENABLED = 'false';
      delete process.env.SHARE_ENABLED;
      for (const ep of ['/api/config', '/api/checkout/config']) {
        const res = await makeRequest(baseUrl, ep, 'GET');
        assert.strictEqual(res.statusCode, 200);
        assert.strictEqual(res.data.success, true);
        assert.strictEqual(res.data.phonepeEnabled, false);
        assert.strictEqual(res.data.shareEnabled, false);
        assert.strictEqual(res.data.freeShippingThreshold, 999);
        assert.strictEqual(res.data.shippingFee, 100);
        assert(!('PHONEPE_SALT_KEY' in res.data) && !('saltKey' in res.data));
        assert(!('SESSION_SECRET' in res.data) && !('turnstileSecretKey' in res.data));
      }
      process.env.PHONEPE_ENABLED = 'true';
      process.env.SHARE_ENABLED = 'true';
      const enabledRes = await makeRequest(baseUrl, '/api/config', 'GET');
      assert.strictEqual(enabledRes.statusCode, 200);
      assert.strictEqual(enabledRes.data.phonepeEnabled, true);
      assert.strictEqual(enabledRes.data.shareEnabled, true);
      process.env.SHARE_ENABLED = 'false';
      const disabledRes = await makeRequest(baseUrl, '/api/config', 'GET');
      assert.strictEqual(disabledRes.data.shareEnabled, false);
    });

    await runTest('POST /api/payment/initiate-payment & create-order return 503 when PHONEPE_ENABLED=false or prod unset', async () => {
      const payload = {
        items: [{ id: 'ayurvedic-hair-oil', quantity: 1 }],
        deliveryAddress: buildTestAddress('PhonePe Toggle Check', 'toggle@example.com')
      };

      for (const caseSetup of [
        () => { process.env.NODE_ENV = 'test'; process.env.PHONEPE_ENABLED = 'false'; },
        () => { process.env.NODE_ENV = 'test'; process.env.PHONEPE_ENABLED = 'FALSE'; },
        () => { delete process.env.PHONEPE_ENABLED; process.env.NODE_ENV = 'production'; }
      ]) {
        caseSetup();
        for (const ep of ['/api/payment/initiate-payment', '/api/payment/create-order']) {
          const res = await makeRequest(baseUrl, ep, 'POST', payload, { Cookie: humanCookie });
          assert.strictEqual(res.statusCode, 503, `Expected 503 for ${ep}, got ${res.statusCode}`);
          assert.strictEqual(res.data.success, false);
          assert.strictEqual(res.data.code, 'PHONEPE_DISABLED');
        }
      }
      process.env.NODE_ENV = 'test';
      delete process.env.PHONEPE_ENABLED;
    });

    // ==================== 2. SINGLE SOURCE OF TRUTH SHIPPING RULE (999 / 100) ====================
    console.log('\n--- 2. Testing Shipping Calculation Rule (₹999 threshold / ₹100 fee) ---');

    await runTest('Unit calculateShippingFee handles 0, 998, 999, and 1500 accurately', async () => {
      const cfg = getShippingConfig();
      assert.strictEqual(cfg.freeShippingThreshold, 999);
      assert.strictEqual(cfg.shippingFee, 100);
      assert.strictEqual(calculateShippingFee(0), 0);
      assert.strictEqual(calculateShippingFee(998), 100);
      assert.strictEqual(calculateShippingFee(999), 0);
      assert.strictEqual(calculateShippingFee(1500), 0);
    });

    await runTest('POST /api/orders applies ₹100 shipping for subtotal ₹998 (ignoring client tamper)', async () => {
      const res = await makeRequest(baseUrl, '/api/orders', 'POST', {
        customerName: 'Boundary 998 User',
        customerEmail: 'b998@example.com',
        customerPhone: '9876543210',
        deliveryAddress: buildTestAddress('Boundary 998 User', 'b998@example.com'),
        items: [{ id: tempProductId, quantity: 1, price: 1 }],
        shippingFee: 0,
        total: 1,
        paymentMethod: 'WhatsApp_Order'
      }, { Cookie: humanCookie });

      assert.strictEqual(res.statusCode, 201, `Expected 201, got ${res.statusCode}: ${res.raw}`);
      createdOrderIds.push(res.data.orderId);
      assert.strictEqual(res.data.subtotal, 998);
      assert.strictEqual(res.data.shippingFee, 100);
      assert.strictEqual(res.data.total, 1098);

      const [rows] = await db.query('SELECT subtotal, shippingFee, total FROM orders WHERE id = ?', [res.data.orderId]);
      assert.strictEqual(Number(rows[0].shippingFee), 100);
      assert.strictEqual(Number(rows[0].total), 1098);
    });

    await runTest('POST /api/orders applies ₹0 shipping for exact boundary ₹999 (649 + 350)', async () => {
      const res = await makeRequest(baseUrl, '/api/orders', 'POST', {
        customerName: 'Boundary 999 User',
        customerEmail: 'b999@example.com',
        customerPhone: '9876543210',
        deliveryAddress: buildTestAddress('Boundary 999 User', 'b999@example.com'),
        items: [
          { id: 'ayurvedic-hair-oil', quantity: 1 },
          { id: 'ayurvedic-ubtan', quantity: 1 }
        ],
        paymentMethod: 'WhatsApp_Order'
      }, { Cookie: humanCookie });

      assert.strictEqual(res.statusCode, 201, `Expected 201, got ${res.statusCode}: ${res.raw}`);
      createdOrderIds.push(res.data.orderId);
      assert.strictEqual(res.data.subtotal, 999);
      assert.strictEqual(res.data.shippingFee, 0);
      assert.strictEqual(res.data.total, 999);
    });

    await runTest('POST /api/orders applies ₹0 shipping for subtotal ₹1500 (6 × ₹250)', async () => {
      const res = await makeRequest(baseUrl, '/api/orders', 'POST', {
        customerName: 'Boundary 1500 User',
        customerEmail: 'b1500@example.com',
        customerPhone: '9876543210',
        deliveryAddress: buildTestAddress('Boundary 1500 User', 'b1500@example.com'),
        items: [{ id: 'ayurvedic-mehndi', quantity: 6 }],
        paymentMethod: 'WhatsApp_Order'
      }, { Cookie: humanCookie });

      assert.strictEqual(res.statusCode, 201, `Expected 201, got ${res.statusCode}: ${res.raw}`);
      createdOrderIds.push(res.data.orderId);
      assert.strictEqual(res.data.subtotal, 1500);
      assert.strictEqual(res.data.shippingFee, 0);
      assert.strictEqual(res.data.total, 1500);
    });

    await runTest('POST /api/payment/verify-qr enforces ₹100 shipping for ₹998 subtotal and issues orderResultToken', async () => {
      const testUtr = '998000' + Date.now().toString().slice(-6);
      const qrRes = await makeRequest(baseUrl, '/api/payment/verify-qr', 'POST', {
        transactionId: testUtr,
        customerName: 'QR Boundary User',
        customerEmail: 'qr998@example.com',
        customerPhone: '9876543210',
        deliveryAddress: buildTestAddress('QR Boundary User', 'qr998@example.com'),
        items: [{ id: tempProductId, quantity: 1, price: 1 }],
        amount: 1
      }, { Cookie: humanCookie });

      assert.strictEqual(qrRes.statusCode, 201, `Expected 201, got ${qrRes.statusCode}: ${qrRes.raw}`);
      createdOrderIds.push(qrRes.data.orderId);
      assert.strictEqual(qrRes.data.shippingFee, 100);
      assert.strictEqual(qrRes.data.amount, 1098);
      assert(qrRes.data.orderResultToken, 'Expected signed orderResultToken on verify-qr response');
    });

    // ==================== 3. ORDER PII LOCKDOWN TESTS ====================
    console.log('\n--- 3. Testing GET /api/orders & GET /api/orders/:id PII Lockdown ---');

    const userAToken = jwt.sign({ id: 'kyc_user_a', email: 'kyc_user_a@example.com', role: 'user' }, SESSION_SECRET, { expiresIn: '1h' });
    const userBToken = jwt.sign({ id: 'kyc_user_b', email: 'kyc_user_b@example.com', role: 'user' }, SESSION_SECRET, { expiresIn: '1h' });
    const emailMatchGuestToken = jwt.sign({ id: 'kyc_different_id', email: 'kyc_guest@example.com', role: 'user' }, SESSION_SECRET, { expiresIn: '1h' });
    const adminToken = jwt.sign({ id: 'kyc_admin', email: 'admin@umanarayni.com', role: 'admin' }, SESSION_SECRET, { expiresIn: '1h' });

    let ownerOrderId = '';
    let ownerOrderToken = '';
    let guestOrderId = '';
    let guestOrderToken = '';

    await runTest('Create owner order and guest order returning valid HMAC orderResultTokens', async () => {
      const ownerRes = await makeRequest(baseUrl, '/api/orders', 'POST', {
        customerName: 'KYC Owner A',
        customerEmail: 'kyc_user_a@example.com',
        customerPhone: '9876543210',
        deliveryAddress: buildTestAddress('KYC Owner A', 'kyc_user_a@example.com'),
        items: [{ id: 'ayurvedic-hair-oil', quantity: 1 }],
        paymentMethod: 'WhatsApp_Order'
      }, { Cookie: `umanarayni_auth=${userAToken}; ${humanCookie}` });

      assert.strictEqual(ownerRes.statusCode, 201);
      ownerOrderId = ownerRes.data.orderId;
      ownerOrderToken = ownerRes.data.orderResultToken;
      createdOrderIds.push(ownerOrderId);
      assert.strictEqual(verifyOrderResultToken(ownerOrderToken, ownerOrderId).valid, true);

      const guestRes = await makeRequest(baseUrl, '/api/orders', 'POST', {
        customerName: 'KYC Guest',
        customerEmail: 'kyc_guest@example.com',
        customerPhone: '9876543210',
        deliveryAddress: buildTestAddress('KYC Guest', 'kyc_guest@example.com'),
        items: [{ id: 'ayurvedic-hair-oil', quantity: 1 }],
        paymentMethod: 'WhatsApp_Order'
      }, { Cookie: humanCookie });

      assert.strictEqual(guestRes.statusCode, 201);
      guestOrderId = guestRes.data.orderId;
      guestOrderToken = guestRes.data.orderResultToken;
      createdOrderIds.push(guestOrderId);
    });

    await runTest('Unauthenticated GET /api/orders/:id returns 401 and leaks zero PII', async () => {
      const res = await makeRequest(baseUrl, `/api/orders/${ownerOrderId}`, 'GET');
      assert.strictEqual(res.statusCode, 401);
      assertNoOrderPii(res.raw);
    });

    await runTest('Invalid or cross-order token on GET /api/orders/:id returns 403 and leaks zero PII', async () => {
      const resInvalid = await makeRequest(baseUrl, `/api/orders/${ownerOrderId}?t=invalid.sig`, 'GET');
      assert.strictEqual(resInvalid.statusCode, 403);
      assertNoOrderPii(resInvalid.raw);

      const resCrossOrder = await makeRequest(baseUrl, `/api/orders/${ownerOrderId}`, 'GET', null, {
        'x-order-token': guestOrderToken
      });
      assert.strictEqual(resCrossOrder.statusCode, 403);
      assertNoOrderPii(resCrossOrder.raw);
    });

    await runTest('Different non-admin authenticated user on GET /api/orders/:id returns 403 and leaks zero PII', async () => {
      const res = await makeRequest(baseUrl, `/api/orders/${ownerOrderId}`, 'GET', null, {
        Cookie: `umanarayni_auth=${userBToken}`
      });
      assert.strictEqual(res.statusCode, 403);
      assertNoOrderPii(res.raw);
    });

    await runTest('Authorized owner (userId / email), admin, and valid signed token can view order (200)', async () => {
      const resOwner = await makeRequest(baseUrl, `/api/orders/${ownerOrderId}`, 'GET', null, {
        Cookie: `umanarayni_auth=${userAToken}`
      });
      assert.strictEqual(resOwner.statusCode, 200);
      assert.strictEqual(resOwner.data.order.id, ownerOrderId);

      const resEmailOwner = await makeRequest(baseUrl, `/api/orders/${guestOrderId}`, 'GET', null, {
        Cookie: `umanarayni_auth=${emailMatchGuestToken}`
      });
      assert.strictEqual(resEmailOwner.statusCode, 200);
      assert.strictEqual(resEmailOwner.data.order.id, guestOrderId);

      const resTokenQuery = await makeRequest(baseUrl, `/api/orders/${guestOrderId}?t=${encodeURIComponent(guestOrderToken)}`, 'GET');
      assert.strictEqual(resTokenQuery.statusCode, 200);
      assert.strictEqual(resTokenQuery.data.order.id, guestOrderId);

      const resTokenHeader = await makeRequest(baseUrl, `/api/orders/${guestOrderId}`, 'GET', null, {
        'x-order-token': guestOrderToken
      });
      assert.strictEqual(resTokenHeader.statusCode, 200);

      const resAdmin = await makeRequest(baseUrl, `/api/orders/${guestOrderId}`, 'GET', null, {
        Cookie: `umanarayni_auth=${adminToken}`
      });
      assert.strictEqual(resAdmin.statusCode, 200);
      assert.strictEqual(resAdmin.data.order.id, guestOrderId);
    });

    await runTest('GET /api/orders requires auth (401) and scopes non-admin users strictly to own orders', async () => {
      const unauthList = await makeRequest(baseUrl, '/api/orders', 'GET');
      assert.strictEqual(unauthList.statusCode, 401);

      const userAList = await makeRequest(baseUrl, '/api/orders?email=kyc_guest@example.com', 'GET', null, {
        Cookie: `umanarayni_auth=${userAToken}`
      });
      assert.strictEqual(userAList.statusCode, 200);
      const ids = (userAList.data.orders || []).map(o => o.id);
      assert(ids.includes(ownerOrderId), 'Owner should see own order');
      assert(!ids.includes(guestOrderId), 'Non-admin must NOT view another customer order even with email query param');
    });

    console.log('\n--- 4. Testing Compliant Copy Sanitizer & Conditional check:env ---');

    await runTest('sanitizeFallbackText removes medical claims and preserves Ayurvedic branding', async () => {
      const sample = 'Anti-Bacterial Pimple Defense clears acne-causing bacteria, controls dandruff, prevents premature graying, and cures sunburn to reduce hair fall.';
      const cleaned = sanitizeFallbackText(sample).toLowerCase();
      assert(!cleaned.includes('anti-bacterial'), 'anti-bacterial must be replaced');
      assert(!cleaned.includes('acne-causing bacteria'), 'acne-causing bacteria must be replaced');
      assert(!cleaned.includes('dandruff'), 'dandruff must be replaced');
      assert(!cleaned.includes('premature graying'), 'premature graying must be replaced');
      assert(!cleaned.includes('sunburn'), 'sunburn must be replaced');
      assert(!cleaned.includes('hair fall'), 'hair fall must be replaced');
      assert.strictEqual(
        normalizeForComparison([{ q: 'Q1', a: 'A1' }]),
        normalizeForComparison(JSON.stringify([{ a: 'A1', q: 'Q1' }])),
        'normalizeForComparison must ignore MySQL JSON object key ordering'
      );
    });

    await runTest('check:env passes when PHONEPE_ENABLED=false with unset PhonePe keys, and rejects true without keys', async () => {
      const checkEnvPath = path.join(__dirname, 'check-env.js');
      const passEnv = {
        ...process.env,
        NODE_ENV: 'production',
        PHONEPE_ENABLED: 'false',
        PHONEPE_MERCHANT_ID: '',
        PHONEPE_SALT_KEY: '',
        PHONEPE_SALT_INDEX: '',
        PHONEPE_BASE_URL: '',
        PHONEPE_CLIENT_ID: '',
        PHONEPE_CLIENT_SECRET: '',
        SESSION_SECRET: 'ci_valid_generated_secret_at_least_32_characters_alpha',
        OTP_HMAC_SECRET: 'ci_valid_generated_secret_at_least_32_characters_beta',
        RESET_TOKEN_SECRET: 'ci_valid_generated_secret_at_least_32_characters_gamma',
        HUMAN_VERIFY_SECRET: 'ci_valid_generated_secret_at_least_32_characters_delta',
        DB_USER: 'root',
        DB_NAME: 'umanarayani_test',
        TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
        TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
        SMTP_EMAIL: 'test@umanarayni.com',
        SMTP_PASS: 'abcdefghijklmnop',
        ADMIN_EMAIL: 'admin@umanarayni.com',
        ADMIN_ALERT_EMAIL: 'alert@umanarayni.com',
        S3_BACKUP_BUCKET: 'test-bucket',
        AWS_REGION: 'ap-south-1',
        ALLOWED_ORIGINS: 'https://umanarayni.com'
      };
      execFileSync(process.execPath, [checkEnvPath], { env: passEnv, stdio: 'pipe' });

      let threwWhenMissingCreds = false;
      try {
        execFileSync(process.execPath, [checkEnvPath], {
          env: { ...passEnv, PHONEPE_ENABLED: 'true' },
          stdio: 'pipe'
        });
      } catch (err) {
        threwWhenMissingCreds = err.status === 1;
      }
      assert.strictEqual(threwWhenMissingCreds, true, 'check:env must fail when PHONEPE_ENABLED=true without credentials');
    });

    console.log('\n--- 5. Testing upiReference Persistence, Validation, Search & Emails ---');

    const adminTotpToken = jwt.sign(
      { id: 'kyc_admin_totp', email: 'admin@umanarayni.com', role: 'admin', totpVerified: true },
      SESSION_SECRET,
      { expiresIn: '1h' }
    );

    await runTest('POST /api/payment/verify-qr validates/sanitizes upiReference, persists value, and rejects >64 chars', async () => {
      const tooLongRes = await makeRequest(baseUrl, '/api/payment/verify-qr', 'POST', {
        transactionId: `888000${String(Date.now()).slice(-6)}`,
        upiReference: 'R'.repeat(65),
        customerName: 'KYC Test User',
        customerEmail: 'kyc_ref_long@example.com',
        customerPhone: '9876543210',
        deliveryAddress: buildTestAddress('KYC Test User', 'kyc_ref_long@example.com'),
        items: [{ id: 'ayurvedic-hair-oil', quantity: 1 }]
      }, { Cookie: humanCookie });
      assert.strictEqual(tooLongRes.statusCode, 400);

      const cleanUtr = `888111${String(Date.now()).slice(-6)}`;
      const res = await makeRequest(baseUrl, '/api/payment/verify-qr', 'POST', {
        transactionId: cleanUtr,
        upiReference: '  <b>REF-UPI9012</b>  ',
        customerName: 'KYC Ref Buyer',
        customerEmail: 'kyc_ref_saved@example.com',
        customerPhone: '9876543210',
        deliveryAddress: buildTestAddress('KYC Ref Buyer', 'kyc_ref_saved@example.com'),
        items: [{ id: 'ayurvedic-hair-oil', quantity: 1 }]
      }, { Cookie: humanCookie });
      assert.strictEqual(res.statusCode, 201, `Expected 201, got ${res.statusCode}: ${res.raw}`);
      assert.strictEqual(res.data.upiReference, 'REF-UPI9012');
      createdOrderIds.push(res.data.orderId);

      const [dbRows] = await db.query('SELECT upiReference FROM orders WHERE id = ?', [res.data.orderId]);
      assert.strictEqual(dbRows[0].upiReference, 'REF-UPI9012');

      const searchMatch = await makeRequest(baseUrl, '/api/admin/reconciliation/pending-utr?q=REF-UPI9012', 'GET', null, {
        Cookie: `umanarayni_auth=${adminTotpToken}`
      });
      assert.strictEqual(searchMatch.statusCode, 200);
      assert((searchMatch.data.orders || []).some(o => o.id === res.data.orderId && o.upiReference === 'REF-UPI9012'));

      const searchMiss = await makeRequest(baseUrl, '/api/admin/reconciliation/pending-utr?q=NONEXISTENT_REF_XYZ99', 'GET', null, {
        Cookie: `umanarayni_auth=${adminTotpToken}`
      });
      assert.strictEqual(searchMiss.statusCode, 200);
      assert.strictEqual((searchMiss.data.orders || []).some(o => o.id === res.data.orderId), false);
    });

    await runTest('POST /api/payment/verify-qr handles null/empty upiReference gracefully and emails include upiReference only when present', async () => {
      const nullUtr = `888222${String(Date.now()).slice(-6)}`;
      const resNull = await makeRequest(baseUrl, '/api/payment/verify-qr', 'POST', {
        transactionId: nullUtr,
        upiReference: null,
        customerName: 'KYC Null Ref Buyer',
        customerEmail: 'kyc_ref_null@example.com',
        customerPhone: '9876543210',
        deliveryAddress: buildTestAddress('KYC Null Ref Buyer', 'kyc_ref_null@example.com'),
        items: [{ id: 'ayurvedic-hair-oil', quantity: 1 }]
      }, { Cookie: humanCookie });
      assert.strictEqual(resNull.statusCode, 201, `Expected 201 on null upiReference, got ${resNull.statusCode}: ${resNull.raw}`);
      assert.strictEqual(resNull.data.upiReference, null);
      createdOrderIds.push(resNull.data.orderId);

      const [dbNullRows] = await db.query('SELECT upiReference FROM orders WHERE id = ?', [resNull.data.orderId]);
      assert.strictEqual(dbNullRows[0].upiReference, null);

      const queueAll = await makeRequest(baseUrl, '/api/admin/reconciliation/pending-utr', 'GET', null, {
        Cookie: `umanarayni_auth=${adminTotpToken}`
      });
      assert.strictEqual(queueAll.statusCode, 200);
      const nullOrd = (queueAll.data.orders || []).find(o => o.id === resNull.data.orderId);
      assert(nullOrd, 'Pending reconciliation queue must return order even when upiReference is null');
      assert.strictEqual(nullOrd.upiReference, null);

      const htmlWithRef = app.buildOrderConfirmationEmailHtml({
        orderId: 'ORD-TEST-1',
        customerName: 'Aarav',
        customerPhone: '9876543210',
        addressSnapshot: { city: 'Bhopal', state: 'MP', pincode: '462022' },
        items: [{ name: 'Hair Oil', quantity: 1, price: 649 }],
        subtotal: 649,
        discount: 0,
        shippingFee: 100,
        total: 749,
        paymentMethod: 'UPI_QR',
        upiReference: 'REF-EMAIL123'
      });
      assert(htmlWithRef.includes('REF-EMAIL123'), 'Order email HTML must include upiReference when present');

      const htmlWithoutRef = app.buildOrderConfirmationEmailHtml({
        orderId: 'ORD-TEST-2',
        customerName: 'Aarav',
        customerPhone: '9876543210',
        addressSnapshot: { city: 'Bhopal', state: 'MP', pincode: '462022' },
        items: [{ name: 'Hair Oil', quantity: 1, price: 649 }],
        subtotal: 649,
        discount: 0,
        shippingFee: 100,
        total: 749,
        paymentMethod: 'UPI_QR',
        upiReference: null
      });
      assert(!htmlWithoutRef.includes('UPI Reference:'), 'Order email HTML must omit UPI Reference label when null');

      const adminMail = app.buildUpiQrAdminAlertEmail({
        orderId: 'ORD-TEST-1',
        customerName: 'Aarav',
        customerPhone: '9876543210',
        total: 749,
        transactionId: '431289567012',
        upiReference: 'REF-EMAIL123'
      });
      assert(adminMail.text.includes('REF-EMAIL123'), 'Admin QR email alert must include upiReference when present');

      const guardText = app.buildAdminPaymentAlertText({
        orderId: 'ORD-TEST-1',
        summary: 'Test alert',
        details: { test: true },
        upiReference: 'REF-EMAIL123'
      });
      assert(guardText.includes('REF-EMAIL123'), 'Admin payment alert text must include upiReference when present');
    });
  } finally {
    restoreEnv();

    // Clean up test orders and temporary product + restore real product stock
    try {
      if (createdOrderIds.length > 0) {
        const placeholders = createdOrderIds.map(() => '?').join(', ');
        await db.query(`DELETE FROM orders WHERE id IN (${placeholders})`, createdOrderIds);
      }
      await db.query('DELETE FROM products WHERE id = ?', [tempProductId]);
      for (const [id, snap] of stockSnapshot.entries()) {
        await db.query('UPDATE products SET stockCount = ?, inStock = ? WHERE id = ?', [snap.stockCount, snap.inStock, id]);
      }
    } catch (cleanErr) {
      console.warn('Warning during test DB cleanup:', cleanErr.message);
    }

    if (testServer) {
      await new Promise(resolve => testServer.close(resolve));
    }
    try {
      await db.pool.end();
    } catch {}
  }

  console.log(`\n=============================================================`);
  console.log(`KYC TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`=============================================================\n`);

  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
