/**
 * PhonePe PG v2 (OAuth / Standard Checkout v2) Payment Gateway Adapter Stub.
 *
 * Intentionally contains ZERO endpoints, header names, or payload schemas until
 * official PhonePe PG v2 documentation and UAT sandbox credentials are provided.
 * Remains feature-flagged OFF by default (`PHONEPE_API_VERSION=v1`, `PHONEPE_ENABLED=false`).
 */

function buildNotImplementedError(operation) {
  const err = new Error(
    `PhonePe PG v2 adapter "${operation}" is not implemented yet. Provide official PhonePe PG v2 OAuth/Checkout/Status/Webhook/Refund docs and sandbox credentials before enabling PHONEPE_API_VERSION=v2.`
  );
  err.code = 'PHONEPE_V2_NOT_IMPLEMENTED';
  err.statusCode = 503;
  err.operation = operation;
  return err;
}

function createPhonePeV2Adapter() {
  return Object.freeze({
    version: 'v2',
    name: 'phonepe_v2',
    implemented: false,

    async initiate(_params) {
      throw buildNotImplementedError('initiate');
    },

    async checkStatus(_params) {
      throw buildNotImplementedError('checkStatus');
    },

    verifyCallback(_params) {
      throw buildNotImplementedError('verifyCallback');
    },

    async refund(_params) {
      throw buildNotImplementedError('refund');
    }
  });
}

module.exports = {
  createPhonePeV2Adapter
};
