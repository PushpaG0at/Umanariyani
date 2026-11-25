/**
 * UMANARAYNI AYURVEDA — Signed Order Access Token Service
 *
 * Signs short-lived, order-scoped HMAC-SHA256 tokens allowing guest or post-checkout
 * confirmation pages to fetch their own order summary without exposing order PII to
 * unauthenticated enumeration attacks.
 */

const crypto = require('node:crypto');

const DEFAULT_ORDER_TOKEN_TTL_SECONDS = 24 * 60 * 60; // 24 hours

function getDerivedOrderSecret() {
  const baseSecret = (
    process.env.ORDER_TOKEN_SECRET ||
    process.env.HUMAN_VERIFY_SECRET ||
    process.env.SESSION_SECRET ||
    'umanarayani_sacred_ayurveda_jwt_secret_2026_salt'
  ).trim();

  // Key separation via HMAC domain tag so order tokens cannot collide with other secrets
  return crypto
    .createHmac('sha256', baseSecret)
    .update('umanarayni_order_result_token_domain_v1')
    .digest();
}

function signOrderResultToken(orderId, ttlSeconds = DEFAULT_ORDER_TOKEN_TTL_SECONDS) {
  if (!orderId) throw new Error('orderId is required to sign order token');
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    v: 1,
    orderId: String(orderId),
    iat: nowSec,
    exp: nowSec + ttlSeconds
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', getDerivedOrderSecret())
    .update(payloadB64)
    .digest('base64url');

  return `${payloadB64}.${signature}`;
}

function verifyOrderResultToken(tokenString, expectedOrderId) {
  if (!tokenString || typeof tokenString !== 'string' || !expectedOrderId) {
    return { valid: false, reason: 'missing_token_or_order_id' };
  }

  const parts = tokenString.trim().split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'malformed_token' };
  }

  const [payloadB64, signature] = parts;
  const expectedSignature = crypto
    .createHmac('sha256', getDerivedOrderSecret())
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSignature);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, reason: 'invalid_signature' };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch (_) {
    return { valid: false, reason: 'unparseable_payload' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || nowSec > payload.exp) {
    return { valid: false, reason: 'token_expired' };
  }

  if (!payload.orderId || String(payload.orderId) !== String(expectedOrderId)) {
    return { valid: false, reason: 'order_id_mismatch' };
  }

  return { valid: true, payload };
}

module.exports = {
  signOrderResultToken,
  verifyOrderResultToken
};
