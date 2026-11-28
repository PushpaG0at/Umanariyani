/**
 * Payment Gateway Adapter Registry & Feature-Flagged Interface.
 *
 * Decouples Express routes and order reconciliation from gateway API versions
 * (`v1` salt/checksum vs upcoming `v2` OAuth) via a strict adapter contract:
 *   - initiate(params)
 *   - checkStatus(params)
 *   - verifyCallback(params)
 *   - refund(params)
 *
 * Production safety:
 *   - `PHONEPE_ENABLED` defaults to `false` in production (and stays checked before gateway calls).
 *   - `PHONEPE_API_VERSION` defaults to `'v1'`; `'v2'` resolves to the unimplemented stub
 *     and never guesses endpoints or issues network requests.
 */

const phonepeV1 = require('./phonepe');
const { createPhonePeV1Adapter } = require('./gateways/phonepeV1Adapter');
const { createPhonePeV2Adapter } = require('./gateways/phonepeV2Adapter');

const REQUIRED_ADAPTER_METHODS = Object.freeze([
  'initiate',
  'checkStatus',
  'verifyCallback',
  'refund'
]);

const SUPPORTED_VERSIONS = Object.freeze(['v1', 'v2']);

function isEnabled() {
  return phonepeV1.isPhonePeEnabled();
}

function getApiVersion(versionOverride = null) {
  const overrideStr =
    versionOverride !== null && versionOverride !== undefined
      ? String(versionOverride).trim()
      : '';
  const envStr = (process.env.PHONEPE_API_VERSION || '').trim();
  const raw = overrideStr || envStr || 'v1';
  const normalized = raw.toLowerCase();

  if (!SUPPORTED_VERSIONS.includes(normalized)) {
    const err = new Error(
      `Unsupported PHONEPE_API_VERSION="${raw}". Expected one of: ${SUPPORTED_VERSIONS.join(', ')}.`
    );
    err.code = 'UNSUPPORTED_GATEWAY_VERSION';
    err.statusCode = 500;
    throw err;
  }

  return normalized;
}

function assertValidAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new TypeError('Payment gateway adapter must be an object.');
  }

  if (typeof adapter.implemented !== 'boolean') {
    throw new TypeError(
      `Payment gateway adapter "${adapter.name || 'unknown'}" must declare boolean "implemented".`
    );
  }

  for (const method of REQUIRED_ADAPTER_METHODS) {
    if (typeof adapter[method] !== 'function') {
      throw new TypeError(
        `Payment gateway adapter "${adapter.name || 'unknown'}" is missing required method "${method}()".`
      );
    }
  }

  return adapter;
}

function getPaymentGateway(versionOverride = null) {
  const version = getApiVersion(versionOverride);
  const adapter = version === 'v2' ? createPhonePeV2Adapter() : createPhonePeV1Adapter();
  return assertValidAdapter(adapter);
}

async function initiate(params) {
  return getPaymentGateway().initiate(params);
}

async function checkStatus(params, customMerchantId = null) {
  return getPaymentGateway().checkStatus(params, customMerchantId);
}

function verifyCallback(params) {
  return getPaymentGateway().verifyCallback(params);
}

async function refund(params) {
  return getPaymentGateway().refund(params);
}

async function checkRefundStatus(params) {
  return getPaymentGateway().checkRefundStatus(params);
}

module.exports = {
  REQUIRED_ADAPTER_METHODS,
  SUPPORTED_VERSIONS,
  isEnabled,
  getApiVersion,
  assertValidAdapter,
  getPaymentGateway,
  initiate,
  checkStatus,
  verifyCallback,
  refund,
  checkRefundStatus
};
