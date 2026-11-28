/**
 * Unit & Contract Tests for Payment Gateway Adapter Abstraction (`services/paymentGateway.js`)
 * Verifies:
 *  - Required adapter contract (`initiate`, `checkStatus`, `verifyCallback`, `refund`, `implemented`)
 *  - Default version selection (`v1`) and feature-flagged `v2` stub isolation
 *  - Zero external network calls from `v2` stub (explicit `PHONEPE_V2_NOT_IMPLEMENTED` 503 error)
 *  - PG v1 adapter webhook checksum parity (both direct fields and Express `{ headers, body }`)
 *  - Production safety toggle (`PHONEPE_ENABLED` defaults to `false` in production)
 */

const assert = require('assert');
const crypto = require('crypto');
const paymentGateway = require('../services/paymentGateway');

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

async function runGatewayAdapterTests() {
  console.log('\n=============================================================');
  console.log('UMANARAYNI PAYMENT GATEWAY ADAPTER CONTRACT TESTS');
  console.log('=============================================================');

  const prevVersion = process.env.PHONEPE_API_VERSION;
  const prevEnabled = process.env.PHONEPE_ENABLED;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevSaltKey = process.env.PHONEPE_SALT_KEY;
  const prevSaltIndex = process.env.PHONEPE_SALT_INDEX;

  try {
    await runTest('REQUIRED_ADAPTER_METHODS declares full 4-method gateway contract', () => {
      assert.deepStrictEqual(
        paymentGateway.REQUIRED_ADAPTER_METHODS,
        ['initiate', 'checkStatus', 'verifyCallback', 'refund']
      );
    });

    await runTest('Unset or empty PHONEPE_API_VERSION defaults strictly to v1 adapter', () => {
      delete process.env.PHONEPE_API_VERSION;
      assert.strictEqual(paymentGateway.getApiVersion(), 'v1');
      const v1 = paymentGateway.getPaymentGateway();
      assert.strictEqual(v1.version, 'v1');
      assert.strictEqual(v1.name, 'phonepe_v1');
      assert.strictEqual(v1.implemented, true);

      process.env.PHONEPE_API_VERSION = '   ';
      assert.strictEqual(paymentGateway.getApiVersion(), 'v1');
    });

    await runTest('Both v1 and v2 adapters satisfy assertValidAdapter contract', () => {
      const v1 = paymentGateway.getPaymentGateway('V1');
      const v2 = paymentGateway.getPaymentGateway('v2');
      assert.strictEqual(paymentGateway.assertValidAdapter(v1), v1);
      assert.strictEqual(paymentGateway.assertValidAdapter(v2), v2);
      assert.strictEqual(v1.implemented, true);
      assert.strictEqual(v2.implemented, false);
    });

    await runTest('assertValidAdapter rejects incomplete adapter missing any required method', () => {
      assert.throws(() => paymentGateway.assertValidAdapter(null), TypeError);
      assert.throws(() => paymentGateway.assertValidAdapter({ implemented: true }), TypeError);
      assert.throws(() => {
        paymentGateway.assertValidAdapter({
          name: 'broken_adapter',
          implemented: true,
          initiate: async () => {},
          checkStatus: async () => {},
          verifyCallback: () => {}
          // missing refund()
        });
      }, /missing required method "refund\(\)"/);
    });

    await runTest('Unsupported PHONEPE_API_VERSION rejects cleanly with UNSUPPORTED_GATEWAY_VERSION', () => {
      process.env.PHONEPE_API_VERSION = 'v99';
      assert.throws(
        () => paymentGateway.getPaymentGateway(),
        (err) => err.code === 'UNSUPPORTED_GATEWAY_VERSION' && err.statusCode === 500
      );
      delete process.env.PHONEPE_API_VERSION;
    });

    await runTest('PHONEPE_API_VERSION=v2 stub rejects all 4 methods offline with PHONEPE_V2_NOT_IMPLEMENTED', async () => {
      process.env.PHONEPE_API_VERSION = 'v2';
      const v2 = paymentGateway.getPaymentGateway();
      assert.strictEqual(v2.version, 'v2');
      assert.strictEqual(v2.implemented, false);

      await assert.rejects(
        () => paymentGateway.initiate({ amountInPaise: 100 }),
        (err) => err.code === 'PHONEPE_V2_NOT_IMPLEMENTED' && err.statusCode === 503 && err.operation === 'initiate'
      );

      await assert.rejects(
        () => paymentGateway.checkStatus({ merchantTransactionId: 'MT_TEST' }),
        (err) => err.code === 'PHONEPE_V2_NOT_IMPLEMENTED' && err.statusCode === 503 && err.operation === 'checkStatus'
      );

      assert.throws(
        () => paymentGateway.verifyCallback({ headers: {}, body: {} }),
        (err) => err.code === 'PHONEPE_V2_NOT_IMPLEMENTED' && err.statusCode === 503 && err.operation === 'verifyCallback'
      );

      await assert.rejects(
        () => paymentGateway.refund({ merchantTransactionId: 'MT_TEST', amountInPaise: 100 }),
        (err) => err.code === 'PHONEPE_V2_NOT_IMPLEMENTED' && err.statusCode === 503 && err.operation === 'refund'
      );
    });

    await runTest('PG v1 adapter verifyCallback accepts signed payload via direct params and Express headers/body', () => {
      delete process.env.PHONEPE_API_VERSION;
      const testSaltKey = 'unit-test-synthetic-salt-0001';
      const testSaltIndex = '1';
      process.env.PHONEPE_SALT_KEY = testSaltKey;
      process.env.PHONEPE_SALT_INDEX = testSaltIndex;

      const payloadObj = {
        success: true,
        code: 'PAYMENT_SUCCESS',
        message: 'Your payment is successful.',
        data: {
          merchantTransactionId: 'MT_ADAPTER_TEST_1',
          transactionId: 'T_ADAPTER_TEST_1',
          amount: 45000
        }
      };
      const responseBase64 = Buffer.from(JSON.stringify(payloadObj)).toString('base64');
      const sha256 = crypto.createHash('sha256').update(responseBase64 + testSaltKey).digest('hex');
      const xVerify = `${sha256}###${testSaltIndex}`;

      const directResult = paymentGateway.verifyCallback({ responseBase64, xVerify });
      assert.strictEqual(directResult.isValid, true);
      assert.strictEqual(directResult.merchantTransactionId, 'MT_ADAPTER_TEST_1');
      assert.strictEqual(directResult.amount, 45000);

      const expressResult = paymentGateway.verifyCallback({
        headers: { 'x-verify': xVerify },
        body: { response: responseBase64 }
      });
      assert.strictEqual(expressResult.isValid, true);
      assert.strictEqual(expressResult.merchantTransactionId, 'MT_ADAPTER_TEST_1');

      const tampered = paymentGateway.verifyCallback({
        headers: { 'x-verify': xVerify },
        body: { response: Buffer.from(JSON.stringify({ ...payloadObj, data: { ...payloadObj.data, amount: 100 } })).toString('base64') }
      });
      assert.strictEqual(tampered.isValid, false);
    });

    await runTest('PG v1 adapter refund throws explicit PHONEPE_REFUND_NOT_SUPPORTED (501)', async () => {
      delete process.env.PHONEPE_API_VERSION;
      await assert.rejects(
        () => paymentGateway.refund({ merchantTransactionId: 'MT_TEST', amountInPaise: 100 }),
        (err) => err.code === 'PHONEPE_REFUND_NOT_SUPPORTED' && err.statusCode === 501
      );
    });

    await runTest('isEnabled respects PHONEPE_ENABLED flag and defaults to false in production', () => {
      delete process.env.PHONEPE_ENABLED;
      process.env.NODE_ENV = 'production';
      assert.strictEqual(paymentGateway.isEnabled(), false);

      process.env.PHONEPE_ENABLED = 'false';
      process.env.NODE_ENV = 'development';
      assert.strictEqual(paymentGateway.isEnabled(), false);

      process.env.PHONEPE_ENABLED = 'true';
      process.env.NODE_ENV = 'production';
      assert.strictEqual(paymentGateway.isEnabled(), true);
    });
  } finally {
    if (prevVersion === undefined) delete process.env.PHONEPE_API_VERSION;
    else process.env.PHONEPE_API_VERSION = prevVersion;

    if (prevEnabled === undefined) delete process.env.PHONEPE_ENABLED;
    else process.env.PHONEPE_ENABLED = prevEnabled;

    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;

    if (prevSaltKey === undefined) delete process.env.PHONEPE_SALT_KEY;
    else process.env.PHONEPE_SALT_KEY = prevSaltKey;

    if (prevSaltIndex === undefined) delete process.env.PHONEPE_SALT_INDEX;
    else process.env.PHONEPE_SALT_INDEX = prevSaltIndex;
  }

  console.log('\n=============================================================');
  console.log(`ADAPTER SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('=============================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runGatewayAdapterTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { runGatewayAdapterTests };
