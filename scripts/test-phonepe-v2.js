/**
 * Comprehensive Automated Integration & Unit Test Suite for PhonePe PG v2
 * (No Live Network Required — uses local mock PhonePe HTTP server + local MySQL).
 *
 * Covers:
 *  1. OAuth token fetch, in-memory cache, in-flight stampede lock, proactive 120s refresh, single 401 retry
 *  2. Create Payment API (`udf1`, paise conversion, `/api/payment/return` redirectUrl with signed token, `gatewayOrderId` storage)
 *  3. Order Status API (`COMPLETED`, `FAILED`, `PENDING`, HTTP 500, and network error keeping Pending)
 *  4. Webhook SHA256(username:password) & rawBody HMAC verification (valid, bad auth -> 401, missing creds -> fail closed, `event` over `type`)
 *  5. Strict paise amount mismatch guard (blocks Paid + logs PAYMENT_AMOUNT_MISMATCH + preserves safety)
 *  6. Cookieless GET & POST `/api/payment/return` bypassing CSRF & session cookies + refusing spoofed query state
 *  7. Late `COMPLETED` recovery (in-stock re-reservation AND multi-item out-of-stock atomic rollback -> Refund Pending / Required)
 *  8. PG v2 Refund API, `checkRefundStatus`, and `pg.refund.completed` / `pg.refund.failed` webhooks
 *  9. Stuck-`Pending` reconciliation cron job (COMPLETED, FAILED, Expired window release, transient API error untouched)
 * 10. Conditional `check-env.js` PG v2 credential validation
 */

const assert = require('assert');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const { execFileSync } = require('child_process');

process.env.NODE_ENV = 'test';
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), override: true });

const db = require('../db');
const app = require('../server');
const paymentGateway = require('../services/paymentGateway');
const { createPhonePeV2Adapter, clearTokenCache } = require('../services/gateways/phonepeV2Adapter');
const { signOrderResultToken } = require('../services/orderTokenService');

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`  PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL: ${name} -> ${err.message}`);
    failed++;
  }
}

function makeRawRequest({ port, method = 'GET', reqPath = '/', headers = {}, rawBody = null, timeoutMs = 10000 }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data = text;
          try {
            data = JSON.parse(text);
          } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, text, data });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
    if (rawBody !== null && rawBody !== undefined) {
      req.write(rawBody);
    }
    req.end();
  });
}

async function main() {
  console.log('\n=============================================================');
  console.log('UMANARAYNI PHONEPE PG v2 COMPREHENSIVE TEST SUITE');
  console.log('=============================================================');

  const trackedEnvKeys = [
    'PHONEPE_ENABLED',
    'PHONEPE_API_VERSION',
    'PHONEPE_ENV',
    'PHONEPE_CLIENT_ID',
    'PHONEPE_CLIENT_SECRET',
    'PHONEPE_CLIENT_VERSION',
    'PHONEPE_WEBHOOK_USERNAME',
    'PHONEPE_WEBHOOK_PASSWORD',
    'PHONEPE_WEBHOOK_HMAC_SECRET',
    'PHONEPE_WEBHOOK_KEY_ID',
    'PHONEPE_V2_OAUTH_URL',
    'PHONEPE_V2_BASE_URL',
    'PUBLIC_BASE_URL'
  ];
  const savedEnv = Object.fromEntries(trackedEnvKeys.map(k => [k, process.env[k]]));

  // Mock PG v2 HTTP Server State
  const mockState = {
    oauthCallCount: 0,
    oauthNextExpiresInSec: 3600,
    oauthNextTokenPrefix: 'MOCK_TOKEN',
    requireFreshTokenValue: null,
    payPayloads: [],
    statusByOrderId: new Map(),
    refundPayloads: [],
    refundStatusById: new Map()
  };

  const mockGatewayServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const urlObj = new URL(req.url, 'http://127.0.0.1');
      const pathname = urlObj.pathname;

      // 1. OAuth Token Endpoint
      if (req.method === 'POST' && pathname === '/v1/oauth/token') {
        mockState.oauthCallCount++;
        const contentType = String(req.headers['content-type'] || '');
        if (!contentType.includes('application/x-www-form-urlencoded')) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: 'INVALID_CONTENT_TYPE' }));
        }
        const form = new URLSearchParams(bodyStr);
        if (
          form.get('client_id') !== process.env.PHONEPE_CLIENT_ID ||
          form.get('client_secret') !== process.env.PHONEPE_CLIENT_SECRET ||
          form.get('grant_type') !== 'client_credentials'
        ) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: 'INVALID_CLIENT_CREDENTIALS' }));
        }

        const nowSec = Math.floor(Date.now() / 1000);
        const tokenVal = `${mockState.oauthNextTokenPrefix}_${mockState.oauthCallCount}`;
        const expiresAt = nowSec + mockState.oauthNextExpiresInSec;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({
            access_token: tokenVal,
            issued_at: nowSec,
            expires_at: expiresAt,
            session_expires_at: expiresAt,
            token_type: 'O-Bearer'
          })
        );
      }

      // Check O-Bearer Auth for PG v2 Endpoints
      const authHeader = String(req.headers['authorization'] || '');
      if (!authHeader.startsWith('O-Bearer ')) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Missing O-Bearer token' }));
      }
      const tokenStr = authHeader.slice('O-Bearer '.length).trim();
      if (mockState.requireFreshTokenValue && tokenStr === mockState.requireFreshTokenValue) {
        // Force single 401 expiry simulation once
        mockState.requireFreshTokenValue = null;
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code: 'TOKEN_EXPIRED' }));
      }

      // 2. Create Payment Endpoint
      if (req.method === 'POST' && pathname === '/checkout/v2/pay') {
        const payload = JSON.parse(bodyStr || '{}');
        mockState.payPayloads.push(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({
            orderId: `OMO_${payload.merchantOrderId}`,
            state: 'PENDING',
            expireAt: Date.now() + 1200000,
            redirectUrl: `http://127.0.0.1:${mockGatewayPort}/simulated-pay/${payload.merchantOrderId}`
          })
        );
      }

      // 3. Order Status Endpoint
      const statusMatch = pathname.match(/^\/checkout\/v2\/order\/([^/]+)\/status$/);
      if (req.method === 'GET' && statusMatch) {
        const orderId = decodeURIComponent(statusMatch[1]);
        const handler = mockState.statusByOrderId.get(orderId) || { status: 200, body: { orderId: `OMO_${orderId}`, state: 'PENDING', amount: 10000, paymentDetails: [] } };
        if (handler.status === 'MALFORMED') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end('not-valid-json{{{');
        }
        res.writeHead(handler.status || 200, { 'Content-Type': 'application/json' });
        return res.end(typeof handler.body === 'string' ? handler.body : JSON.stringify(handler.body));
      }

      // 4. Initiate Refund Endpoint
      if (req.method === 'POST' && pathname === '/payments/v2/refund') {
        const payload = JSON.parse(bodyStr || '{}');
        mockState.refundPayloads.push(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({
            refundId: `OMR_${payload.merchantRefundId}`,
            amount: payload.amount,
            state: 'PENDING'
          })
        );
      }

      // 5. Refund Status Endpoint
      const refundStatusMatch = pathname.match(/^\/payments\/v2\/refund\/([^/]+)\/status$/);
      if (req.method === 'GET' && refundStatusMatch) {
        const refId = decodeURIComponent(refundStatusMatch[1]);
        const info = mockState.refundStatusById.get(refId) || {
          refundId: `OMR_${refId}`,
          originalMerchantOrderId: 'MT_MOCK',
          amount: 10000,
          state: 'COMPLETED'
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(info));
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'NOT_FOUND' }));
    });
  });

  let mockGatewayPort;
  let appServer;
  let appPort;

  const tempProductIdA = `v2-test-prod-a-${Date.now()}`;
  const tempProductIdB = `v2-test-prod-b-${Date.now()}`;
  const createdOrderIds = [];

  try {
    await new Promise((resolve) => mockGatewayServer.listen(0, '127.0.0.1', resolve));
    mockGatewayPort = mockGatewayServer.address().port;

    await new Promise((resolve) => {
      appServer = app.listen(0, '127.0.0.1', resolve);
    });
    appPort = appServer.address().port;

    process.env.PHONEPE_ENABLED = 'true';
    process.env.PHONEPE_API_VERSION = 'v2';
    process.env.PHONEPE_ENV = 'UAT';
    process.env.PHONEPE_CLIENT_ID = 'MOCK_V2_CLIENT_ID';
    process.env.PHONEPE_CLIENT_SECRET = 'mock_v2_client_secret_value';
    process.env.PHONEPE_CLIENT_VERSION = '1';
    process.env.PHONEPE_WEBHOOK_USERNAME = 'mock_wh_user';
    process.env.PHONEPE_WEBHOOK_PASSWORD = 'mock_wh_password';
    process.env.PHONEPE_WEBHOOK_HMAC_SECRET = 'mock_hmac_secret_key';
    process.env.PHONEPE_WEBHOOK_KEY_ID = 'key_v2_1';
    process.env.PHONEPE_V2_OAUTH_URL = `http://127.0.0.1:${mockGatewayPort}/v1/oauth/token`;
    process.env.PHONEPE_V2_BASE_URL = `http://127.0.0.1:${mockGatewayPort}`;
    process.env.PUBLIC_BASE_URL = `http://127.0.0.1:${appPort}`;

    clearTokenCache();

    // Seed two temporary test products in local MySQL
    await db.query(
      `INSERT INTO products (id, name, subtitle, tagline, category, price, volume, image, inStock, stockCount, shortDescription, description)
       VALUES
       (?, 'V2 Test Hair Oil', 'Test pack A', 'Pure Nature, Pure Care.', 'Hair Care', 350, '100 ml', '/images/logo.jpg', TRUE, 10, 'Test formulation A', 'Test formulation A'),
       (?, 'V2 Test Face Wash', 'Test pack B', 'Pure Nature, Pure Care.', 'Skin Care', 250, '100 ml', '/images/logo.jpg', TRUE, 5, 'Test formulation B', 'Test formulation B')`,
      [tempProductIdA, tempProductIdB]
    );

    const shaAuthHeader = crypto
      .createHash('sha256')
      .update(`${process.env.PHONEPE_WEBHOOK_USERNAME}:${process.env.PHONEPE_WEBHOOK_PASSWORD}`)
      .digest('hex');

    // ==================== 1. OAUTH LIFECYCLE TESTS ====================
    console.log('\n--- 1. Testing PG v2 OAuth Caching, Lock, Proactive Refresh & 401 Retry ---');

    await runTest('Concurrent requests share single OAuth fetch and reuse cached token', async () => {
      clearTokenCache();
      mockState.oauthCallCount = 0;
      mockState.oauthNextExpiresInSec = 3600;
      mockState.statusByOrderId.set('MT_OAUTH_1', {
        status: 200,
        body: { orderId: 'OMO_MT_OAUTH_1', state: 'COMPLETED', amount: 1000, paymentDetails: [{ transactionId: 'OM_1', state: 'COMPLETED' }] }
      });
      mockState.statusByOrderId.set('MT_OAUTH_2', {
        status: 200,
        body: { orderId: 'OMO_MT_OAUTH_2', state: 'PENDING', amount: 1000, paymentDetails: [] }
      });

      const [r1, r2, r3] = await Promise.all([
        paymentGateway.checkStatus({ merchantOrderId: 'MT_OAUTH_1' }),
        paymentGateway.checkStatus({ merchantOrderId: 'MT_OAUTH_2' }),
        paymentGateway.checkStatus({ merchantOrderId: 'MT_OAUTH_1' })
      ]);

      assert.strictEqual(r1.state, 'COMPLETED');
      assert.strictEqual(r2.state, 'PENDING');
      assert.strictEqual(r3.state, 'COMPLETED');
      assert.strictEqual(mockState.oauthCallCount, 1, 'Expected exactly 1 OAuth call for concurrent + cached calls');
    });

    await runTest('Proactively refreshes OAuth token within 120 seconds of expires_at', async () => {
      clearTokenCache();
      mockState.oauthCallCount = 0;
      mockState.oauthNextExpiresInSec = 200; // expires at now + 200s
      let fakeNow = Date.now();
      const customAdapter = createPhonePeV2Adapter({ nowFn: () => fakeNow });

      mockState.statusByOrderId.set('MT_REFRESH', {
        status: 200,
        body: { orderId: 'OMO_MT_REFRESH', state: 'PENDING', amount: 500, paymentDetails: [] }
      });

      await customAdapter.checkStatus('MT_REFRESH');
      assert.strictEqual(mockState.oauthCallCount, 1);

      // Advance 50s -> still 150s remaining (> 120s buffer) -> must use cache
      fakeNow += 50 * 1000;
      await customAdapter.checkStatus('MT_REFRESH');
      assert.strictEqual(mockState.oauthCallCount, 1);

      // Advance another 40s -> 110s remaining (< 120s buffer) -> must proactively refresh
      fakeNow += 40 * 1000;
      await customAdapter.checkStatus('MT_REFRESH');
      assert.strictEqual(mockState.oauthCallCount, 2);
    });

    await runTest('Invalidates cache once and retries request on single HTTP 401', async () => {
      clearTokenCache();
      mockState.oauthCallCount = 0;
      mockState.oauthNextExpiresInSec = 3600;

      mockState.statusByOrderId.set('MT_401', {
        status: 200,
        body: { orderId: 'OMO_MT_401', state: 'COMPLETED', amount: 2000, paymentDetails: [{ transactionId: 'OM_401', state: 'COMPLETED' }] }
      });

      // Prime token #1
      await paymentGateway.checkStatus('MT_401');
      assert.strictEqual(mockState.oauthCallCount, 1);

      // Tell mock server to reject MOCK_TOKEN_1 with 401 once
      mockState.requireFreshTokenValue = 'MOCK_TOKEN_1';
      const retryRes = await paymentGateway.checkStatus('MT_401');
      assert.strictEqual(retryRes.success, true);
      assert.strictEqual(retryRes.state, 'COMPLETED');
      assert.strictEqual(mockState.oauthCallCount, 2, 'Expected single re-auth on 401');
    });

    // ==================== 2. INITIATE & CREATE PAYMENT TESTS ====================
    console.log('\n--- 2. Testing Create Payment & DB gatewayOrderId Persistence ---');

    let happyOrderId;
    let happyOrderToken;
    let happyExpectedPaise;

    await runTest('POST /api/payment/initiate-payment calls PG v2 /checkout/v2/pay and saves gatewayOrderId', async () => {
      const customTxnId = `MT_V2_INIT_${Date.now()}`;
      createdOrderIds.push(customTxnId);

      const res = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: '/api/payment/initiate-payment',
        headers: { 'Content-Type': 'application/json' },
        rawBody: JSON.stringify({
          merchantTransactionId: customTxnId,
          items: [
            { id: tempProductIdA, quantity: 2 }, // 2 * 350 = 700
            { id: tempProductIdB, quantity: 1 }  // 1 * 250 = 250 -> subtotal 950 + 100 shipping = 1050
          ],
          deliveryAddress: {
            fullName: 'PG v2 Tester',
            mobile: '9876543210',
            email: 'pgv2_tester@example.com',
            addressLine1: '101 Botanical Grove, Anand Nagar',
            city: 'Bhopal',
            state: 'Madhya Pradesh',
            pincode: '462022'
          },
          turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX'
        })
      });

      assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${res.text}`);
      assert.strictEqual(res.data.success, true);
      assert.strictEqual(res.data.gatewayOrderId, `OMO_${customTxnId}`);
      assert(res.data.orderResultToken, 'Expected signed orderResultToken');

      const sentPayload = mockState.payPayloads[mockState.payPayloads.length - 1];
      assert.strictEqual(sentPayload.merchantOrderId, customTxnId);
      assert.strictEqual(sentPayload.amount, 105000); // 1050 * 100 paise
      assert.strictEqual(sentPayload.paymentFlow.type, 'PG_CHECKOUT');
      assert.strictEqual(sentPayload.metaInfo.udf1, customTxnId);
      assert(sentPayload.paymentFlow.merchantUrls.redirectUrl.includes(`/api/payment/return?orderId=${encodeURIComponent(customTxnId)}&t=`));

      const [dbRows] = await db.query('SELECT * FROM orders WHERE id = ?', [customTxnId]);
      assert.strictEqual(dbRows.length, 1);
      assert.strictEqual(dbRows[0].paymentStatus, 'Pending');
      assert.strictEqual(dbRows[0].gatewayOrderId, `OMO_${customTxnId}`);
      assert.strictEqual(Boolean(dbRows[0].stockReserved), true);

      happyOrderId = customTxnId;
      happyOrderToken = res.data.orderResultToken;
      happyExpectedPaise = sentPayload.amount;
    });

    // ==================== 3. CHECK STATUS TRANSIENT SAFETY & COOKIELESS RETURN ====================
    console.log('\n--- 3. Testing Transient Status Errors & Cookieless GET/POST /api/payment/return ---');

    await runTest('checkStatus handles COMPLETED, FAILED, PENDING, HTTP 500, malformed JSON, and network errors safely', async () => {
      mockState.statusByOrderId.set('MT_ST_COMP', {
        status: 200,
        body: { orderId: 'OMO_ST_COMP', state: 'COMPLETED', amount: 1500, paymentDetails: [{ transactionId: 'OM_ST_COMP', state: 'COMPLETED' }] }
      });
      const compRes = await paymentGateway.checkStatus('MT_ST_COMP');
      assert.strictEqual(compRes.success, true);
      assert.strictEqual(compRes.transientError, false);
      assert.strictEqual(compRes.state, 'COMPLETED');

      mockState.statusByOrderId.set('MT_ST_FAIL', {
        status: 200,
        body: { orderId: 'OMO_ST_FAIL', state: 'FAILED', amount: 1500, paymentDetails: [{ errorCode: 'INSUFFICIENT_FUNDS', state: 'FAILED' }] }
      });
      const failRes = await paymentGateway.checkStatus('MT_ST_FAIL');
      assert.strictEqual(failRes.success, false);
      assert.strictEqual(failRes.transientError, false);
      assert.strictEqual(failRes.state, 'FAILED');

      mockState.statusByOrderId.set('MT_ST_PEND', {
        status: 200,
        body: { orderId: 'OMO_ST_PEND', state: 'PENDING', amount: 1500, paymentDetails: [] }
      });
      const pendRes = await paymentGateway.checkStatus('MT_ST_PEND');
      assert.strictEqual(pendRes.success, false);
      assert.strictEqual(pendRes.transientError, false);
      assert.strictEqual(pendRes.state, 'PENDING');

      mockState.statusByOrderId.set('MT_TRANSIENT_500', { status: 500, body: { code: 'INTERNAL_SERVER_ERROR' } });
      const errRes = await paymentGateway.checkStatus('MT_TRANSIENT_500');
      assert.strictEqual(errRes.success, false);
      assert.strictEqual(errRes.transientError, true);
      assert.strictEqual(errRes.state, 'PENDING');

      mockState.statusByOrderId.set('MT_TRANSIENT_BADJSON', { status: 'MALFORMED' });
      const badJsonRes = await paymentGateway.checkStatus('MT_TRANSIENT_BADJSON');
      assert.strictEqual(badJsonRes.success, false);
      assert.strictEqual(badJsonRes.transientError, true);
      assert.strictEqual(badJsonRes.state, 'PENDING');

      // Prime OAuth cache then verify socket error on GET status returns transientError: true
      await paymentGateway.checkStatus('MT_ST_PEND');
      const netErrAdapter = createPhonePeV2Adapter({
        httpClient: {
          post: async () => {
            throw new Error('connect ECONNREFUSED');
          },
          get: async () => {
            const netErr = new Error('connect ECONNREFUSED');
            netErr.code = 'ECONNREFUSED';
            throw netErr;
          }
        }
      });
      const netRes = await netErrAdapter.checkStatus('MT_NET_ERR');
      assert.strictEqual(netRes.success, false);
      assert.strictEqual(netRes.transientError, true);
      assert.strictEqual(netRes.state, 'PENDING');
    });

    await runTest('Confirmed FAILED on GET /api/payment/return marks Failed/Cancelled, releases stock, and redirects paymentState=failed', async () => {
      const [[stockBefore]] = await db.query('SELECT stockCount FROM products WHERE id = ?', [tempProductIdA]);
      const failRetId = `MT_V2_RET_FAIL_${Date.now()}`;
      const failRetToken = signOrderResultToken(failRetId);
      createdOrderIds.push(failRetId);

      // Simulate already-decremented reserved stock
      await db.query('UPDATE products SET stockCount = stockCount - 1 WHERE id = ?', [tempProductIdA]);
      await db.query(
        `INSERT INTO orders (id, customerName, customerEmail, customerPhone, shippingAddress, items, subtotal, discount, tax, shippingFee, total, paymentMethod, paymentStatus, orderStatus, stockReserved, created_at, updated_at)
         VALUES (?, 'Return Fail', 'retfail@example.com', '9876543210', 'Bhopal', ?, 350, 0, 0, 100, 450, 'PhonePe', 'Pending', 'Pending', TRUE, NOW(), NOW())`,
        [failRetId, JSON.stringify([{ id: tempProductIdA, name: 'V2 Test Hair Oil', price: 350, quantity: 1 }])]
      );

      mockState.statusByOrderId.set(failRetId, {
        status: 200,
        body: {
          orderId: `OMO_${failRetId}`,
          state: 'FAILED',
          amount: 45000,
          paymentDetails: [{ errorCode: 'PAYMENT_FAILED', state: 'FAILED' }]
        }
      });

      const retRes = await makeRawRequest({
        port: appPort,
        method: 'GET',
        reqPath: `/api/payment/return?orderId=${encodeURIComponent(failRetId)}&t=${encodeURIComponent(failRetToken)}&status=SUCCESS`
      });

      assert.strictEqual(retRes.status, 302);
      assert(retRes.headers.location.includes('paymentState=failed'), `Expected paymentState=failed, got ${retRes.headers.location}`);

      const [[row]] = await db.query('SELECT paymentStatus, orderStatus, stockReserved FROM orders WHERE id = ?', [failRetId]);
      assert.strictEqual(row.paymentStatus, 'Failed');
      assert.strictEqual(row.orderStatus, 'Cancelled');
      assert.strictEqual(Boolean(row.stockReserved), false);

      const [[stockAfter]] = await db.query('SELECT stockCount FROM products WHERE id = ?', [tempProductIdA]);
      assert.strictEqual(Number(stockAfter.stockCount), Number(stockBefore.stockCount));
    });

    await runTest('Cookieless POST /api/payment/return bypasses CSRF and keeps Pending when status API 500s', async () => {
      mockState.statusByOrderId.set(happyOrderId, { status: 500, body: { message: 'Gateway down' } });

      const retRes = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: `/api/payment/return?status=FAILED`, // spoofed client status
        headers: {
          'Origin': 'https://mercury.phonepe.com',
          'Referer': 'https://mercury.phonepe.com/pay',
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        rawBody: new URLSearchParams({
          orderId: happyOrderId,
          t: happyOrderToken,
          state: 'FAILED' // spoofed POST body status
        }).toString()
      });

      assert.strictEqual(retRes.status, 302);
      assert(retRes.headers.location.includes('/success.html?'), `Unexpected redirect: ${retRes.headers.location}`);
      assert(retRes.headers.location.includes('paymentState=pending'), `Expected paymentState=pending, got ${retRes.headers.location}`);

      const [dbRows] = await db.query('SELECT paymentStatus, orderStatus, stockReserved FROM orders WHERE id = ?', [happyOrderId]);
      assert.strictEqual(dbRows[0].paymentStatus, 'Pending');
      assert.strictEqual(Boolean(dbRows[0].stockReserved), true);
    });

    await runTest('Cookieless GET /api/payment/return verifies COMPLETED server-side and marks Paid', async () => {
      mockState.statusByOrderId.set(happyOrderId, {
        status: 200,
        body: {
          orderId: `OMO_${happyOrderId}`,
          state: 'COMPLETED',
          amount: happyExpectedPaise,
          paymentDetails: [{ transactionId: `OM_TXN_${happyOrderId}`, state: 'COMPLETED' }]
        }
      });

      const retRes = await makeRawRequest({
        port: appPort,
        method: 'GET',
        reqPath: `/api/payment/return?orderId=${encodeURIComponent(happyOrderId)}&t=${encodeURIComponent(happyOrderToken)}&status=FAILED`
      });

      assert.strictEqual(retRes.status, 302);
      assert(retRes.headers.location.includes('paymentState=success'), `Expected paymentState=success, got ${retRes.headers.location}`);

      // Verify signed token grants guest access to GET /api/orders/:id without cookies
      const orderFetch = await makeRawRequest({
        port: appPort,
        method: 'GET',
        reqPath: `/api/orders/${encodeURIComponent(happyOrderId)}?t=${encodeURIComponent(happyOrderToken)}`
      });
      assert.strictEqual(orderFetch.status, 200);
      assert.strictEqual(orderFetch.data.order.paymentStatus, 'Paid');
      assert.strictEqual(orderFetch.data.order.orderStatus, 'Confirmed');
      assert.strictEqual(orderFetch.data.order.transactionId, `OM_TXN_${happyOrderId}`);
    });

    // ==================== 4. WEBHOOK VERIFICATION & AMOUNT MISMATCH ====================
    console.log('\n--- 4. Testing Webhooks (SHA256 & Raw-Body HMAC) + Amount Mismatch Guard ---');

    await runTest('Webhook rejects invalid Authorization & invalid HMAC with 401', async () => {
      const rawJson = JSON.stringify({
        event: 'checkout.order.completed',
        payload: { merchantOrderId: happyOrderId, state: 'COMPLETED', amount: happyExpectedPaise }
      });

      const badShaRes = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: '/api/payment/phonepe-webhook',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'deadbeef0000'
        },
        rawBody: rawJson
      });
      assert.strictEqual(badShaRes.status, 401);

      const badHmacRes = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: '/api/payment/phonepe-webhook',
        headers: {
          'Content-Type': 'application/json',
          'x-phonepe-checksum-signature': '000000',
          'x-phonepe-checksum-key-id': process.env.PHONEPE_WEBHOOK_KEY_ID
        },
        rawBody: rawJson
      });
      assert.strictEqual(badHmacRes.status, 401);
    });

    await runTest('HMAC webhook succeeds using preserved rawBody formatting & ignores deprecated type field', async () => {
      // Pretty-printed JSON with whitespace would fail if re-serialized instead of req.rawBody
      const prettyRawBody = JSON.stringify({
        type: 'IGNORED_DEPRECATED_TYPE',
        event: 'checkout.order.completed',
        payload: {
          orderId: `OMO_${happyOrderId}`,
          merchantOrderId: happyOrderId,
          state: 'COMPLETED',
          amount: happyExpectedPaise,
          paymentDetails: [{ transactionId: `OM_TXN_${happyOrderId}`, state: 'COMPLETED' }]
        }
      }, null, 2);

      const hmacSig = crypto
        .createHmac('sha256', process.env.PHONEPE_WEBHOOK_HMAC_SECRET)
        .update(prettyRawBody, 'utf8')
        .digest('hex');

      const whRes = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: '/api/payment/phonepe-webhook',
        headers: {
          'Content-Type': 'application/json',
          'x-phonepe-checksum-signature': hmacSig,
          'x-phonepe-checksum-key-id': process.env.PHONEPE_WEBHOOK_KEY_ID
        },
        rawBody: prettyRawBody
      });

      assert.strictEqual(whRes.status, 200);
      assert.strictEqual(whRes.data.alreadyProcessed, true);
    });

    await runTest('Strict paise amount mismatch blocks Paid transition and creates audit log', async () => {
      const mismatchId = `MT_V2_MISMATCH_${Date.now()}`;
      createdOrderIds.push(mismatchId);
      await db.query(
        `INSERT INTO orders (id, customerName, customerEmail, customerPhone, shippingAddress, items, subtotal, discount, tax, shippingFee, total, paymentMethod, paymentStatus, orderStatus, stockReserved, created_at, updated_at)
         VALUES (?, 'Mismatch Tester', 'mismatch@example.com', '9876543210', 'Bhopal', ?, 700, 0, 0, 100, 800, 'PhonePe', 'Pending', 'Pending', TRUE, NOW(), NOW())`,
        [mismatchId, JSON.stringify([{ id: tempProductIdA, name: 'V2 Test Hair Oil', price: 350, quantity: 2 }])]
      );

      const whRes = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: '/api/payment/phonepe-webhook',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': shaAuthHeader
        },
        rawBody: JSON.stringify({
          event: 'checkout.order.completed',
          payload: {
            orderId: `OMO_${mismatchId}`,
            merchantOrderId: mismatchId,
            state: 'COMPLETED',
            amount: 100, // 1 INR instead of 800 INR (80000 paise)
            paymentDetails: [{ transactionId: `OM_MM_${mismatchId}`, state: 'COMPLETED' }]
          }
        })
      });

      assert.strictEqual(whRes.status, 200);
      const [rows] = await db.query('SELECT paymentStatus, orderStatus, refundStatus, reconciliationNote FROM orders WHERE id = ?', [mismatchId]);
      assert.notStrictEqual(rows[0].paymentStatus, 'Paid');
      assert.notStrictEqual(rows[0].orderStatus, 'Confirmed');
      assert.strictEqual(rows[0].refundStatus, 'Required');
      assert(rows[0].reconciliationNote.includes('AMOUNT MISMATCH'));

      const [audits] = await db.query(
        'SELECT action FROM admin_audit_logs WHERE resource_id = ? AND action = ?',
        [mismatchId, 'PAYMENT_AMOUNT_MISMATCH']
      );
      assert(audits.length >= 1, 'Expected PAYMENT_AMOUNT_MISMATCH audit log');
    });

    // ==================== 5. LATE SUCCESS RECOVERY (IN-STOCK & OUT-OF-STOCK) ====================
    console.log('\n--- 5. Testing Late COMPLETED Recovery (In-Stock vs Out-of-Stock) ---');

    await runTest('Late COMPLETED recovers Failed order when stock is available (re-reserves atomically)', async () => {
      const [[beforeProd]] = await db.query('SELECT stockCount FROM products WHERE id = ?', [tempProductIdA]);
      const lateOkId = `MT_V2_LATE_OK_${Date.now()}`;
      createdOrderIds.push(lateOkId);

      await db.query(
        `INSERT INTO orders (id, customerName, customerEmail, customerPhone, shippingAddress, items, subtotal, discount, tax, shippingFee, total, paymentMethod, paymentStatus, orderStatus, stockReserved, created_at, updated_at)
         VALUES (?, 'Late OK', 'lateok@example.com', '9876543210', 'Bhopal', ?, 700, 0, 0, 100, 800, 'PhonePe', 'Failed', 'Cancelled', FALSE, NOW(), NOW())`,
        [lateOkId, JSON.stringify([{ id: tempProductIdA, name: 'V2 Test Hair Oil', price: 350, quantity: 2 }])]
      );

      const whRes = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: '/api/payment/phonepe-webhook',
        headers: { 'Content-Type': 'application/json', 'Authorization': shaAuthHeader },
        rawBody: JSON.stringify({
          event: 'checkout.order.completed',
          payload: {
            orderId: `OMO_${lateOkId}`,
            merchantOrderId: lateOkId,
            state: 'COMPLETED',
            amount: 80000,
            paymentDetails: [{ transactionId: `OM_LATE_${lateOkId}`, state: 'COMPLETED' }]
          }
        })
      });

      assert.strictEqual(whRes.status, 200);
      const [rows] = await db.query('SELECT paymentStatus, orderStatus, stockReserved, reconciliationNote FROM orders WHERE id = ?', [lateOkId]);
      assert.strictEqual(rows[0].paymentStatus, 'Paid');
      assert.strictEqual(rows[0].orderStatus, 'Confirmed');
      assert.strictEqual(Boolean(rows[0].stockReserved), true);
      assert(rows[0].reconciliationNote.includes('Late Payment Recovery'));

      const [[afterProd]] = await db.query('SELECT stockCount FROM products WHERE id = ?', [tempProductIdA]);
      assert.strictEqual(Number(afterProd.stockCount), Number(beforeProd.stockCount) - 2);
    });

    await runTest('Late COMPLETED on multi-item order with item B out of stock preserves item A stock and flags Refund Pending', async () => {
      const [[beforeA]] = await db.query('SELECT stockCount FROM products WHERE id = ?', [tempProductIdA]);
      // Deplete product B cleanly
      await db.query('UPDATE products SET stockCount = 0, inStock = FALSE WHERE id = ?', [tempProductIdB]);

      const lateOosId = `MT_V2_LATE_OOS_${Date.now()}`;
      createdOrderIds.push(lateOosId);
      await db.query(
        `INSERT INTO orders (id, customerName, customerEmail, customerPhone, shippingAddress, items, subtotal, discount, tax, shippingFee, total, paymentMethod, paymentStatus, orderStatus, stockReserved, created_at, updated_at)
         VALUES (?, 'Late OOS', 'lateoos@example.com', '9876543210', 'Bhopal', ?, 600, 0, 0, 100, 700, 'PhonePe', 'Failed', 'Cancelled', FALSE, NOW(), NOW())`,
        [
          lateOosId,
          JSON.stringify([
            { id: tempProductIdA, name: 'V2 Test Hair Oil', price: 350, quantity: 1 },
            { id: tempProductIdB, name: 'V2 Test Face Wash', price: 250, quantity: 1 }
          ])
        ]
      );

      const whRes = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: '/api/payment/phonepe-webhook',
        headers: { 'Content-Type': 'application/json', 'Authorization': shaAuthHeader },
        rawBody: JSON.stringify({
          event: 'checkout.order.completed',
          payload: {
            orderId: `OMO_${lateOosId}`,
            merchantOrderId: lateOosId,
            state: 'COMPLETED',
            amount: 70000,
            paymentDetails: [{ transactionId: `OM_OOS_${lateOosId}`, state: 'COMPLETED' }]
          }
        })
      });

      assert.strictEqual(whRes.status, 200);
      const [rows] = await db.query('SELECT paymentStatus, orderStatus, stockReserved, refundStatus, reconciliationNote FROM orders WHERE id = ?', [lateOosId]);
      assert.strictEqual(rows[0].paymentStatus, 'Refund Pending');
      assert.strictEqual(rows[0].orderStatus, 'Cancelled');
      assert.strictEqual(Boolean(rows[0].stockReserved), false);
      assert.strictEqual(rows[0].refundStatus, 'Required');
      assert(rows[0].reconciliationNote.includes('REFUND REQUIRED'));

      // Verify atomic 2-pass stock check did NOT partially deduct product A!
      const [[afterA]] = await db.query('SELECT stockCount FROM products WHERE id = ?', [tempProductIdA]);
      assert.strictEqual(Number(afterA.stockCount), Number(beforeA.stockCount));

      // ==================== 6. REFUND API & WEBHOOK TESTS ====================
      console.log('\n--- 6. Testing PG v2 Refund API, Refund Status & Webhook Events ---');

      const refId = `REF_${lateOosId}`;
      const initRefundRes = await paymentGateway.refund({
        merchantRefundId: refId,
        originalMerchantOrderId: lateOosId,
        amountInPaise: 70000
      });
      assert.strictEqual(initRefundRes.success, true);
      assert.strictEqual(initRefundRes.refundId, `OMR_${refId}`);
      assert.strictEqual(initRefundRes.state, 'PENDING');

      mockState.refundStatusById.set(refId, {
        refundId: `OMR_${refId}`,
        originalMerchantOrderId: lateOosId,
        amount: 70000,
        state: 'COMPLETED'
      });
      const checkRefRes = await paymentGateway.checkRefundStatus({ merchantRefundId: refId });
      assert.strictEqual(checkRefRes.success, true);
      assert.strictEqual(checkRefRes.state, 'COMPLETED');

      const refundCompletedPayload = JSON.stringify({
        event: 'pg.refund.completed',
        payload: {
          originalMerchantOrderId: lateOosId,
          merchantRefundId: refId,
          refundId: `OMR_${refId}`,
          amount: 70000,
          state: 'COMPLETED'
        }
      });
      const refWh = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: '/api/payment/phonepe-webhook',
        headers: { 'Content-Type': 'application/json', 'Authorization': shaAuthHeader },
        rawBody: refundCompletedPayload
      });
      assert.strictEqual(refWh.status, 200);

      // Idempotent duplicate
      const refWhDup = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: '/api/payment/phonepe-webhook',
        headers: { 'Content-Type': 'application/json', 'Authorization': shaAuthHeader },
        rawBody: refundCompletedPayload
      });
      assert.strictEqual(refWhDup.status, 200);
      assert.strictEqual(refWhDup.data.alreadyProcessed, true);

      const [afterRefRows] = await db.query('SELECT paymentStatus, refundStatus, refundId FROM orders WHERE id = ?', [lateOosId]);
      assert.strictEqual(afterRefRows[0].paymentStatus, 'Refunded');
      assert.strictEqual(afterRefRows[0].refundStatus, 'Completed');
      assert.strictEqual(afterRefRows[0].refundId, `OMR_${refId}`);
    });

    await runTest('pg.refund.failed webhook records Failed refundStatus and logs audit alert', async () => {
      const refundFailId = `MT_V2_REF_FAIL_${Date.now()}`;
      createdOrderIds.push(refundFailId);
      await db.query(
        `INSERT INTO orders (id, customerName, customerEmail, customerPhone, shippingAddress, items, subtotal, discount, tax, shippingFee, total, paymentMethod, paymentStatus, orderStatus, stockReserved, created_at, updated_at)
         VALUES (?, 'Ref Fail', 'reffail@example.com', '9876543210', 'Bhopal', '[]', 500, 0, 0, 100, 600, 'PhonePe', 'Paid', 'Confirmed', TRUE, NOW(), NOW())`,
        [refundFailId]
      );

      const whRes = await makeRawRequest({
        port: appPort,
        method: 'POST',
        reqPath: '/api/payment/phonepe-webhook',
        headers: { 'Content-Type': 'application/json', 'Authorization': shaAuthHeader },
        rawBody: JSON.stringify({
          event: 'pg.refund.failed',
          payload: {
            originalMerchantOrderId: refundFailId,
            merchantRefundId: `REF_FAIL_${refundFailId}`,
            refundId: `OMR_FAIL_${refundFailId}`,
            amount: 60000,
            state: 'FAILED'
          }
        })
      });
      assert.strictEqual(whRes.status, 200);
      const [rows] = await db.query('SELECT paymentStatus, refundStatus, refundId FROM orders WHERE id = ?', [refundFailId]);
      assert.strictEqual(rows[0].refundStatus, 'Failed');
      assert.strictEqual(rows[0].paymentStatus, 'Refund Pending');
      const [audits] = await db.query('SELECT action FROM admin_audit_logs WHERE resource_id = ? AND action = ?', [refundFailId, 'REFUND_FAILED']);
      assert(audits.length >= 1);
    });

    // ==================== 7. STUCK-PENDING RECONCILIATION CRON ====================
    console.log('\n--- 7. Testing Stuck-Pending Reconciliation Cron Job ---');

    await runTest('Reconciliation cron handles COMPLETED, FAILED, Expired window, and keeps transient API errors Pending', async () => {
      // Restore temp product A to known stock=20 for exact delta check
      await db.query('UPDATE products SET stockCount = 20, inStock = TRUE WHERE id = ?', [tempProductIdA]);

      const ts = Date.now();
      const idCronPaid = `MT_CRON_PAID_${ts}`;
      const idCronFail = `MT_CRON_FAIL_${ts}`;
      const idCronTransient = `MT_CRON_ERR_${ts}`;
      const idCronExpired = `MT_CRON_EXP_${ts}`;
      createdOrderIds.push(idCronPaid, idCronFail, idCronTransient, idCronExpired);

      const itemA1Json = JSON.stringify([{ id: tempProductIdA, name: 'V2 Test Hair Oil', price: 350, quantity: 2 }]);
      const insertSql = `
        INSERT INTO orders (id, customerName, customerEmail, customerPhone, shippingAddress, items, subtotal, discount, tax, shippingFee, total, paymentMethod, paymentStatus, orderStatus, stockReserved, created_at, updated_at)
        VALUES (?, 'Cron Tester', 'cron@example.com', '9876543210', 'Bhopal', ?, 700, 0, 0, 100, 800, 'PhonePe', 'Pending', 'Pending', TRUE, NOW() - INTERVAL ? MINUTE, NOW())
      `;
      await db.query(insertSql, [idCronPaid, itemA1Json, 10]);
      await db.query(insertSql, [idCronFail, itemA1Json, 10]);
      await db.query(insertSql, [idCronTransient, itemA1Json, 90]); // old, but API errors -> must NOT cancel
      await db.query(insertSql, [idCronExpired, itemA1Json, 90]);   // old, non-transient PENDING past expiry window

      // 6 units logically reserved across 3 un-cancelled non-paid orders? Seeded stock=20 includes reservation baseline, let's check delta from fail + exp (+4)!
      mockState.statusByOrderId.set(idCronPaid, {
        status: 200,
        body: { orderId: `OMO_${idCronPaid}`, state: 'COMPLETED', amount: 80000, paymentDetails: [{ transactionId: `OM_${idCronPaid}`, state: 'COMPLETED' }] }
      });
      mockState.statusByOrderId.set(idCronFail, {
        status: 200,
        body: { orderId: `OMO_${idCronFail}`, state: 'FAILED', amount: 80000, paymentDetails: [{ errorCode: 'PAYMENT_DECLINED', state: 'FAILED' }] }
      });
      mockState.statusByOrderId.set(idCronTransient, {
        status: 503,
        body: { code: 'SERVICE_UNAVAILABLE', message: 'Upstream busy' }
      });
      mockState.statusByOrderId.set(idCronExpired, {
        status: 200,
        body: { orderId: `OMO_${idCronExpired}`, state: 'PENDING', amount: 80000, expireAt: Date.now() - 5000, paymentDetails: [] }
      });

      const summary = await app.locals.runPhonePeReconciliation({
        minAgeMinutes: 3,
        maxAgeHours: 48,
        expiryMinutes: 60,
        pacingMs: 0,
        batchLimit: 50
      });

      assert(summary.paid >= 1, `Expected paid >= 1, got ${JSON.stringify(summary)}`);
      assert(summary.failed >= 1, `Expected failed >= 1, got ${JSON.stringify(summary)}`);
      assert(summary.expired >= 1, `Expected expired >= 1, got ${JSON.stringify(summary)}`);
      assert(summary.transientErrors >= 1, `Expected transientErrors >= 1, got ${JSON.stringify(summary)}`);

      const [[paidRow]] = await db.query('SELECT paymentStatus, orderStatus, stockReserved FROM orders WHERE id = ?', [idCronPaid]);
      const [[failRow]] = await db.query('SELECT paymentStatus, orderStatus, stockReserved FROM orders WHERE id = ?', [idCronFail]);
      const [[transRow]] = await db.query('SELECT paymentStatus, orderStatus, stockReserved FROM orders WHERE id = ?', [idCronTransient]);
      const [[expRow]] = await db.query('SELECT paymentStatus, orderStatus, stockReserved FROM orders WHERE id = ?', [idCronExpired]);

      assert.strictEqual(paidRow.paymentStatus, 'Paid');
      assert.strictEqual(paidRow.orderStatus, 'Confirmed');
      assert.strictEqual(Boolean(paidRow.stockReserved), true);

      assert.strictEqual(failRow.paymentStatus, 'Failed');
      assert.strictEqual(failRow.orderStatus, 'Cancelled');
      assert.strictEqual(Boolean(failRow.stockReserved), false);

      assert.strictEqual(transRow.paymentStatus, 'Pending', 'Unreachable gateway API must NEVER fail Pending order');
      assert.strictEqual(Boolean(transRow.stockReserved), true);

      assert.strictEqual(expRow.paymentStatus, 'Expired');
      assert.strictEqual(expRow.orderStatus, 'Cancelled');
      assert.strictEqual(Boolean(expRow.stockReserved), false);

      const [[stockAfterRun1]] = await db.query('SELECT stockCount FROM products WHERE id = ?', [tempProductIdA]);
      assert.strictEqual(Number(stockAfterRun1.stockCount), 24, 'Expected +2 from Failed and +2 from Expired = 24');

      // Re-run cron to confirm Failed/Expired orders never double-release stock
      await app.locals.runPhonePeReconciliation({ minAgeMinutes: 3, maxAgeHours: 48, expiryMinutes: 60, pacingMs: 0 });
      const [[stockAfterRun2]] = await db.query('SELECT stockCount FROM products WHERE id = ?', [tempProductIdA]);
      assert.strictEqual(Number(stockAfterRun2.stockCount), 24, 'Stock must never double-release across cron runs');
    });

    // ==================== 8. CHECK:ENV V2 VALIDATION ====================
    console.log('\n--- 8. Testing check-env.js PG v2 Credential Validation ---');

    await runTest('check-env.js requires PG v2 OAuth + Webhook credentials when PHONEPE_ENABLED=true & API=v2', () => {
      const checkEnvPath = path.join(__dirname, 'check-env.js');
      const baseValidEnv = {
        ...process.env,
        NODE_ENV: 'production',
        PHONEPE_ENABLED: 'true',
        PHONEPE_API_VERSION: 'v2',
        PHONEPE_CLIENT_ID: 'ci_mock_client',
        PHONEPE_CLIENT_SECRET: 'ci_mock_secret',
        PHONEPE_CLIENT_VERSION: '1',
        PHONEPE_WEBHOOK_USERNAME: 'ci_wh_user',
        PHONEPE_WEBHOOK_PASSWORD: 'ci_wh_pass',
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
        ADMIN_ALERT_EMAIL: 'alert@umanarayni.com',
        S3_BACKUP_BUCKET: 'test-bucket',
        AWS_REGION: 'ap-south-1',
        ALLOWED_ORIGINS: 'https://umanarayni.com'
      };

      // Passes with full v2 config
      execFileSync(process.execPath, [checkEnvPath], { env: baseValidEnv, stdio: 'pipe' });

      // Fails when webhook password missing
      let threwMissingWh = false;
      try {
        execFileSync(process.execPath, [checkEnvPath], {
          env: { ...baseValidEnv, PHONEPE_WEBHOOK_PASSWORD: '', PHONEPE_WEBHOOK_HMAC_SECRET: '' },
          stdio: 'pipe'
        });
      } catch (e) {
        threwMissingWh = e.status === 1;
      }
      assert.strictEqual(threwMissingWh, true, 'Expected check-env failure when v2 webhook creds missing');

      // Fails when CLIENT_ID missing
      let threwMissingClient = false;
      try {
        execFileSync(process.execPath, [checkEnvPath], {
          env: { ...baseValidEnv, PHONEPE_CLIENT_ID: '' },
          stdio: 'pipe'
        });
      } catch (e) {
        threwMissingClient = e.status === 1;
      }
      assert.strictEqual(threwMissingClient, true, 'Expected check-env failure when PHONEPE_CLIENT_ID missing');
    });

    // Quick signed-token check sanity (not expired)
    const verifiedOrderTokenCheck = signOrderResultToken('SANITY_ORDER');
    assert(verifiedOrderTokenCheck.includes('.'));
  } finally {
    // Cleanup temporary test data cleanly
    try {
      if (createdOrderIds.length > 0) {
        const ph = createdOrderIds.map(() => '?').join(', ');
        await db.query(`DELETE FROM admin_audit_logs WHERE resource_id IN (${ph})`, createdOrderIds);
        await db.query(`DELETE FROM orders WHERE id IN (${ph})`, createdOrderIds);
      }
      await db.query('DELETE FROM products WHERE id IN (?, ?)', [tempProductIdA, tempProductIdB]);
    } catch (cleanErr) {
      console.warn('Warning cleaning PG v2 test data:', cleanErr.message);
    }

    clearTokenCache();
    for (const k of trackedEnvKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }

    if (appServer) {
      await new Promise((r) => appServer.close(r));
    }
    if (mockGatewayServer) {
      await new Promise((r) => mockGatewayServer.close(r));
    }
    try {
      await db.pool.end();
    } catch (_) {}
  }

  console.log('\n=============================================================');
  console.log(`PG v2 SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('=============================================================\n');

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal PG v2 test runner error:', err);
  process.exit(1);
});
