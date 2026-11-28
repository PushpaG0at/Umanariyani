/**
 * PhonePe PG v1 (Checksum / Salt Key) Payment Gateway Adapter.
 *
 * Wraps the legacy PG v1 helpers in `services/phonepe.js` behind the unified
 * gateway adapter contract (`initiate`, `checkStatus`, `verifyCallback`, `refund`)
 * so `server.js` does not depend on version-specific payload or signature logic.
 */

const phonepeV1 = require('../phonepe');

function createPhonePeV1Adapter() {
  return Object.freeze({
    version: 'v1',
    name: 'phonepe_v1',
    implemented: true,

    /**
     * Initiate a PhonePe PG v1 Standard Checkout payment session.
     * @param {Object} params
     * @returns {Promise<Object>}
     */
    async initiate(params) {
      return phonepeV1.initiatePaymentOrder(params);
    },

    /**
     * Query PhonePe PG v1 payment status for a merchant transaction ID.
     * Accepts either a string `merchantTransactionId` or `{ merchantTransactionId, customMerchantId }`.
     * @param {string|Object} params
     * @param {string|null} [customMerchantId]
     * @returns {Promise<Object>}
     */
    async checkStatus(params, customMerchantId = null) {
      const isObject = params !== null && typeof params === 'object';
      const merchantTransactionId = isObject ? params.merchantTransactionId : params;
      const resolvedMerchantId = isObject
        ? (params.customMerchantId ?? customMerchantId ?? null)
        : customMerchantId;
      return phonepeV1.checkPaymentStatus(merchantTransactionId, resolvedMerchantId);
    },

    /**
     * Verify a PhonePe PG v1 S2S callback signature (`X-VERIFY` + base64 `response`).
     * Supports both explicit `{ responseBase64, xVerify }` and raw Express `{ headers, body }`.
     * @param {Object} params
     * @returns {Object}
     */
    verifyCallback({ responseBase64, xVerify, headers, body } = {}) {
      const resolvedXVerify =
        xVerify !== undefined
          ? xVerify
          : (headers?.['x-verify'] ?? headers?.['X-VERIFY'] ?? '');
      const resolvedResponseBase64 =
        responseBase64 !== undefined
          ? responseBase64
          : (body?.response ?? '');

      return phonepeV1.verifyS2SCallback({
        responseBase64: resolvedResponseBase64,
        xVerify: resolvedXVerify
      });
    },

    /**
     * Refund API placeholder for PG v1.
     * Kept explicit so callers obey the unified gateway contract while PG v2
     * OAuth credentials & refund specs are pending onboarding.
     */
    async refund(_params = {}) {
      const err = new Error(
        'Automated refunds are not enabled on the PhonePe PG v1 adapter. Refund automation will be implemented on the PG v2 OAuth adapter.'
      );
      err.code = 'PHONEPE_REFUND_NOT_SUPPORTED';
      err.statusCode = 501;
      throw err;
    },

    async checkRefundStatus(_params = {}) {
      const err = new Error(
        'Refund status lookup is not enabled on the PhonePe PG v1 adapter.'
      );
      err.code = 'PHONEPE_REFUND_NOT_SUPPORTED';
      err.statusCode = 501;
      throw err;
    }
  });
}

module.exports = {
  createPhonePeV1Adapter
};
