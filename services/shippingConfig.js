/**
 * UMANARAYNI AYURVEDA — Central Shipping Rule Configuration
 *
 * Single Source of Truth for order shipping fees and free-delivery threshold
 * across server-side calculations, API responses, and storefront UI.
 */

const DEFAULT_FREE_SHIPPING_THRESHOLD = 999;
const DEFAULT_STANDARD_SHIPPING_FEE = 100;

function getShippingConfig() {
  const rawThreshold = Number(process.env.FREE_SHIPPING_THRESHOLD);
  const rawFee = Number(process.env.STANDARD_SHIPPING_FEE);

  const freeShippingThreshold =
    Number.isFinite(rawThreshold) && rawThreshold >= 0
      ? rawThreshold
      : DEFAULT_FREE_SHIPPING_THRESHOLD;

  const shippingFee =
    Number.isFinite(rawFee) && rawFee >= 0
      ? rawFee
      : DEFAULT_STANDARD_SHIPPING_FEE;

  return { freeShippingThreshold, shippingFee };
}

/**
 * Calculates the authoritative server-side shipping fee for a verified order subtotal.
 * Orders with subtotal >= FREE_SHIPPING_THRESHOLD qualify for FREE shipping (0).
 * Non-empty orders below threshold incur STANDARD_SHIPPING_FEE.
 *
 * @param {number} subtotal
 * @returns {number}
 */
function calculateShippingFee(subtotal) {
  const amount = Number(subtotal);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const { freeShippingThreshold, shippingFee } = getShippingConfig();
  return amount >= freeShippingThreshold ? 0 : shippingFee;
}

module.exports = {
  DEFAULT_FREE_SHIPPING_THRESHOLD,
  DEFAULT_STANDARD_SHIPPING_FEE,
  getShippingConfig,
  calculateShippingFee
};
