/**
 * PhonePe PG v2 (Standard Checkout v2 / OAuth 2.0) Payment Gateway Adapter.
 *
 * Implements:
 *   - OAuth token lifecycle (`client_credentials`, in-memory cache, in-flight promise lock,
 *     proactive 120s refresh before `expires_at`, single 401 cache invalidation + retry)
 *   - Create Payment API (`POST /checkout/v2/pay`)
 *   - Order Status API (`GET /checkout/v2/order/{merchantOrderId}/status?details=true&errorContext=true`)
 *   - Webhook Verification (SHA256(username:password) Authorization header & optional rawBody HMAC)
 *   - Refund API (`POST /payments/v2/refund`) & Refund Status (`GET /payments/v2/refund/{id}/status`)
 */

const axios = require('axios');
const crypto = require('crypto');

const OAUTH_PROACTIVE_REFRESH_BUFFER_SEC = 120;
const DEFAULT_EXPIRE_AFTER_SEC = 1200;
const MIN_EXPIRE_AFTER_SEC = 300;
const MAX_EXPIRE_AFTER_SEC = 3600;
const MIN_AMOUNT_PAISE = 100;
const VALID_MERCHANT_ID_REGEX = /^[A-Za-z0-9_-]{1,63}$/;
const VALID_UDF_KEY_REGEX = /^udf([1-9]|1[0-5])$/;
const SUPPORTED_WEBHOOK_EVENTS = new Set([
  'checkout.order.completed',
  'checkout.order.failed',
  'pg.refund.completed',
  'pg.refund.failed'
]);

const DEFAULT_URLS = Object.freeze({
  SANDBOX: {
    oauthUrl: 'https://api-preprod.phonepe.com/apis/pg-sandbox/v1/oauth/token',
    baseUrl: 'https://api-preprod.phonepe.com/apis/pg-sandbox'
  },
  PRODUCTION: {
    oauthUrl: 'https://api.phonepe.com/apis/identity-manager/v1/oauth/token',
    baseUrl: 'https://api.phonepe.com/apis/pg'
  }
});

// Shared OAuth cache & stampede locks across adapter lookups
const tokenCache = new Map();
const inFlightTokenFetches = new Map();

function clearTokenCache() {
  tokenCache.clear();
  inFlightTokenFetches.clear();
}

function getPhonePeV2Config() {
  const env = (process.env.PHONEPE_ENV || 'UAT').trim().toUpperCase();
  const isProduction = env === 'PRODUCTION' || env === 'PROD';
  const urls = isProduction ? DEFAULT_URLS.PRODUCTION : DEFAULT_URLS.SANDBOX;

  const oauthUrl = (process.env.PHONEPE_V2_OAUTH_URL || urls.oauthUrl).trim().replace(/\/+$/, '');
  const baseUrl = (process.env.PHONEPE_V2_BASE_URL || urls.baseUrl).trim().replace(/\/+$/, '');
  const clientId = (process.env.PHONEPE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.PHONEPE_CLIENT_SECRET || '').trim();
  const clientVersion = (process.env.PHONEPE_CLIENT_VERSION || '1').trim() || '1';

  const webhookUsername = (process.env.PHONEPE_WEBHOOK_USERNAME || '').trim();
  const webhookPassword = (process.env.PHONEPE_WEBHOOK_PASSWORD || '').trim();
  const webhookHmacSecret = (process.env.PHONEPE_WEBHOOK_HMAC_SECRET || '').trim();
  const webhookKeyId = (process.env.PHONEPE_WEBHOOK_KEY_ID || '').trim();

  return {
    env: isProduction ? 'PRODUCTION' : 'UAT',
    oauthUrl,
    baseUrl,
    clientId,
    clientSecret,
    clientVersion,
    webhookUsername,
    webhookPassword,
    webhookHmacSecret,
    webhookKeyId
  };
}

function createConfigError(message, code = 'PHONEPE_V2_CONFIG_MISSING') {
  const err = new Error(message);
  err.code = code;
  err.statusCode = 500;
  return err;
}

function createValidationError(message, code = 'PHONEPE_V2_INVALID_INPUT') {
  const err = new Error(message);
  err.code = code;
  err.statusCode = 400;
  return err;
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeHeaders(headers = {}) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [k, v] of Object.entries(headers)) {
    out[String(k).toLowerCase()] = Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
  }
  return out;
}

function extractPaymentTransactionId(paymentDetails) {
  if (!Array.isArray(paymentDetails) || paymentDetails.length === 0) return null;
  const completed = paymentDetails.find(d => d && d.state === 'COMPLETED' && d.transactionId);
  if (completed) return completed.transactionId;
  const withId = paymentDetails.find(d => d && d.transactionId);
  return withId ? withId.transactionId : null;
}

function sanitizeMetaInfo(orderId, customMetaInfo) {
  const result = { udf1: orderId };
  if (customMetaInfo && typeof customMetaInfo === 'object') {
    for (const [k, v] of Object.entries(customMetaInfo)) {
      if (VALID_UDF_KEY_REGEX.test(k) && k !== 'udf1' && v !== undefined && v !== null) {
        result[k] = String(v).slice(0, 256);
      }
    }
  }
  return result;
}

function getCacheKey(cfg) {
  return `${cfg.oauthUrl}|${cfg.clientId}|${cfg.clientVersion}`;
}

async function fetchNewOAuthToken(cfg, httpClient, nowFn) {
  const formBody = new URLSearchParams({
    client_id: cfg.clientId,
    client_version: cfg.clientVersion,
    client_secret: cfg.clientSecret,
    grant_type: 'client_credentials'
  }).toString();

  const response = await httpClient.post(cfg.oauthUrl, formBody, {
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json'
    },
    timeout: 10000
  });

  const data = response?.data;
  if (!data || typeof data !== 'object' || !data.access_token) {
    throw createConfigError('PhonePe PG v2 OAuth token response missing access_token.', 'PHONEPE_V2_OAUTH_INVALID');
  }

  const nowSec = Math.floor(nowFn() / 1000);
  const parsedExpiresAt = Number(data.expires_at);
  const expiresAtSec = Number.isFinite(parsedExpiresAt) && parsedExpiresAt > 0
    ? parsedExpiresAt
    : (nowSec + 3600);

  const entry = {
    accessToken: String(data.access_token),
    expiresAtSec,
    issuedAtSec: Number(data.issued_at) || nowSec
  };

  tokenCache.set(getCacheKey(cfg), entry);
  return entry.accessToken;
}

function createPhonePeV2Adapter({ httpClient = axios, nowFn = () => Date.now() } = {}) {
  async function getAccessToken({ forceRefresh = false } = {}) {
    const cfg = getPhonePeV2Config();
    if (!cfg.clientId || !cfg.clientSecret) {
      throw createConfigError(
        'PhonePe PG v2 OAuth credentials missing: set PHONEPE_CLIENT_ID and PHONEPE_CLIENT_SECRET.'
      );
    }

    const cacheKey = getCacheKey(cfg);
    const nowSec = Math.floor(nowFn() / 1000);

    if (!forceRefresh) {
      const cached = tokenCache.get(cacheKey);
      if (cached && nowSec < (cached.expiresAtSec - OAUTH_PROACTIVE_REFRESH_BUFFER_SEC)) {
        return cached.accessToken;
      }
    }

    if (inFlightTokenFetches.has(cacheKey)) {
      return inFlightTokenFetches.get(cacheKey);
    }

    const fetchPromise = fetchNewOAuthToken(cfg, httpClient, nowFn).finally(() => {
      inFlightTokenFetches.delete(cacheKey);
    });
    inFlightTokenFetches.set(cacheKey, fetchPromise);

    return fetchPromise;
  }

  async function executeWithAuth(requestFn) {
    const cfg = getPhonePeV2Config();
    const cacheKey = getCacheKey(cfg);
    let token = await getAccessToken({ forceRefresh: false });

    try {
      return await requestFn(token, cfg);
    } catch (err) {
      if (err?.response?.status === 401) {
        const cached = tokenCache.get(cacheKey);
        if (cached && cached.accessToken === token) {
          tokenCache.delete(cacheKey);
        }
        token = await getAccessToken({ forceRefresh: true });
        return await requestFn(token, cfg);
      }
      throw err;
    }
  }

  return Object.freeze({
    version: 'v2',
    name: 'phonepe_v2',
    implemented: true,

    /**
     * Initiates a PhonePe PG v2 Standard Checkout session (`POST /checkout/v2/pay`).
     */
    async initiate({
      amountInPaise,
      amount,
      merchantTransactionId,
      merchantOrderId,
      redirectUrl,
      message,
      expireAfter = DEFAULT_EXPIRE_AFTER_SEC,
      metaInfo
    } = {}) {
      const orderIdStr = String(merchantOrderId || merchantTransactionId || '').trim();
      if (!VALID_MERCHANT_ID_REGEX.test(orderIdStr)) {
        throw createValidationError(
          'merchantOrderId must be 1-63 chars matching /^[A-Za-z0-9_-]{1,63}$/.'
        );
      }

      const resolvedPaise = Math.round(Number(amountInPaise ?? amount));
      if (!Number.isInteger(resolvedPaise) || resolvedPaise < MIN_AMOUNT_PAISE) {
        throw createValidationError(`Payment amount must be an integer >= ${MIN_AMOUNT_PAISE} paise.`);
      }

      if (!redirectUrl || typeof redirectUrl !== 'string') {
        throw createValidationError('redirectUrl is required for PhonePe PG v2 checkout initiation.');
      }

      const rawExpire = Number(expireAfter);
      const resolvedExpire = Number.isFinite(rawExpire)
        ? Math.min(MAX_EXPIRE_AFTER_SEC, Math.max(MIN_EXPIRE_AFTER_SEC, Math.round(rawExpire)))
        : DEFAULT_EXPIRE_AFTER_SEC;

      const payload = {
        merchantOrderId: orderIdStr,
        amount: resolvedPaise,
        expireAfter: resolvedExpire,
        paymentFlow: {
          type: 'PG_CHECKOUT',
          message: String(message || 'UMANARAYNI Order Payment').slice(0, 255),
          merchantUrls: {
            redirectUrl: redirectUrl.trim()
          }
        },
        metaInfo: sanitizeMetaInfo(orderIdStr, metaInfo)
      };

      const response = await executeWithAuth((accessToken, cfg) =>
        httpClient.post(`${cfg.baseUrl}/checkout/v2/pay`, payload, {
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `O-Bearer ${accessToken}`,
            'Accept': 'application/json'
          },
          timeout: 15000
        })
      );

      const resData = response?.data || {};
      const gatewayRedirectUrl = resData.redirectUrl || null;

      return {
        success: Boolean(gatewayRedirectUrl),
        redirectUrl: gatewayRedirectUrl,
        gatewayOrderId: resData.orderId || null,
        state: resData.state || 'PENDING',
        expireAt: resData.expireAt || null,
        merchantTransactionId: orderIdStr,
        merchantOrderId: orderIdStr,
        rawResponse: resData
      };
    },

    /**
     * Checks PG v2 Order Status (`GET /checkout/v2/order/{merchantOrderId}/status?details=true&errorContext=true`).
     * CRITICAL: Any network error, HTTP 4xx/5xx, timeout, or malformed JSON returns
     * `{ success: false, transientError: true, state: 'PENDING' }` so callers NEVER falsely fail an order.
     */
    async checkStatus(params) {
      const merchantOrderId =
        params !== null && typeof params === 'object'
          ? String(params.merchantOrderId || params.merchantTransactionId || params.orderId || '').trim()
          : String(params || '').trim();

      if (!merchantOrderId) {
        return {
          success: false,
          transientError: true,
          state: 'PENDING',
          code: 'MISSING_ORDER_ID',
          message: 'merchantOrderId is required for status check.',
          data: null
        };
      }

      try {
        const response = await executeWithAuth((accessToken, cfg) =>
          httpClient.get(
            `${cfg.baseUrl}/checkout/v2/order/${encodeURIComponent(merchantOrderId)}/status?details=true&errorContext=true`,
            {
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `O-Bearer ${accessToken}`,
                'Accept': 'application/json'
              },
              timeout: 10000
            }
          )
        );

        const data = response?.data;
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          return {
            success: false,
            transientError: true,
            state: 'PENDING',
            code: 'MALFORMED_STATUS_RESPONSE',
            message: 'Malformed non-object status response from PhonePe PG v2.',
            data: null
          };
        }

        const rootState = typeof data.state === 'string' ? data.state.trim().toUpperCase() : '';
        if (!['COMPLETED', 'FAILED', 'PENDING'].includes(rootState)) {
          return {
            success: false,
            transientError: true,
            state: 'PENDING',
            code: 'UNKNOWN_GATEWAY_STATE',
            message: `Unrecognized PhonePe PG v2 order state: "${data.state}"`,
            data
          };
        }

        const paymentDetails = Array.isArray(data.paymentDetails) ? data.paymentDetails : [];
        const transactionId = extractPaymentTransactionId(paymentDetails);
        const amountPaise = Number.isFinite(Number(data.amount)) ? Number(data.amount) : null;
        const normalizedDetails = {
          ...data,
          transactionId,
          gatewayOrderId: data.orderId || null,
          amountPaise
        };

        return {
          success: rootState === 'COMPLETED',
          transientError: false,
          state: rootState,
          code:
            rootState === 'COMPLETED'
              ? 'PAYMENT_SUCCESS'
              : rootState === 'FAILED'
                ? 'PAYMENT_FAILED'
                : 'PAYMENT_PENDING',
          message:
            paymentDetails[0]?.detailedErrorCode ||
            paymentDetails[0]?.errorCode ||
            rootState,
          amountPaise,
          gatewayOrderId: data.orderId || null,
          transactionId,
          paymentDetails,
          data: normalizedDetails,
          raw: data
        };
      } catch (err) {
        return {
          success: false,
          transientError: true,
          state: 'PENDING',
          code: err?.response?.data?.code || 'STATUS_API_UNAVAILABLE',
          message: err?.response?.data?.message || err.message || 'Status API unavailable',
          data: null
        };
      }
    },

    /**
     * Verifies PhonePe PG v2 S2S Webhook Authorization / Checksum Signature and decodes event payload.
     * Supports:
     *   - SHA Mode (Primary): Authorization == hex(SHA256(`${username}:${password}`))
     *   - HMAC Mode (Secondary if configured): x-phonepe-checksum-signature (+ optional key-id)
     */
    verifyCallback({ headers = {}, body = {}, rawBody } = {}) {
      const cfg = getPhonePeV2Config();
      const normHeaders = normalizeHeaders(headers);

      const hasAnyShaCred = Boolean(cfg.webhookUsername || cfg.webhookPassword);
      const hasFullSha = Boolean(cfg.webhookUsername && cfg.webhookPassword);
      const hasHmac = Boolean(cfg.webhookHmacSecret);

      // Fail closed if credentials are absent or half-configured
      if ((hasAnyShaCred && !hasFullSha) || (!hasFullSha && !hasHmac)) {
        return {
          isValid: false,
          authFailed: true,
          httpStatus: 401,
          decoded: null,
          reason: 'Webhook authentication credentials are not configured'
        };
      }

      let shaPassed = false;
      let shaAttempted = false;
      if (hasFullSha && normHeaders['authorization'] !== undefined && normHeaders['authorization'] !== '') {
        shaAttempted = true;
        const expectedSha = crypto
          .createHash('sha256')
          .update(`${cfg.webhookUsername}:${cfg.webhookPassword}`)
          .digest('hex');
        const incomingAuth = normHeaders['authorization'].trim();
        if (!timingSafeEqualString(incomingAuth, expectedSha)) {
          return {
            isValid: false,
            authFailed: true,
            httpStatus: 401,
            decoded: null,
            reason: 'Webhook Authorization header SHA256 mismatch'
          };
        }
        shaPassed = true;
      } else if (hasFullSha && !hasHmac) {
        return {
          isValid: false,
          authFailed: true,
          httpStatus: 401,
          decoded: null,
          reason: 'Missing webhook Authorization header'
        };
      }

      let hmacPassed = false;
      let hmacAttempted = false;
      const incomingSig = normHeaders['x-phonepe-checksum-signature'];
      if (hasHmac && (incomingSig !== undefined || !hasFullSha)) {
        hmacAttempted = true;
        if (!incomingSig) {
          return {
            isValid: false,
            authFailed: true,
            httpStatus: 401,
            decoded: null,
            reason: 'Missing x-phonepe-checksum-signature header'
          };
        }

        if (cfg.webhookKeyId) {
          const incomingKeyId = normHeaders['x-phonepe-checksum-key-id'] || '';
          if (!timingSafeEqualString(incomingKeyId.trim(), cfg.webhookKeyId)) {
            return {
              isValid: false,
              authFailed: true,
              httpStatus: 401,
              decoded: null,
              reason: 'Webhook checksum key ID mismatch'
            };
          }
        }

        if (rawBody === undefined || rawBody === null) {
          return {
            isValid: false,
            authFailed: true,
            httpStatus: 401,
            decoded: null,
            reason: 'Missing raw request body for HMAC webhook verification'
          };
        }

        const rawBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
        const expectedHmac = crypto
          .createHmac('sha256', cfg.webhookHmacSecret)
          .update(rawBuf)
          .digest('hex');

        if (!timingSafeEqualString(incomingSig.trim().toLowerCase(), expectedHmac)) {
          return {
            isValid: false,
            authFailed: true,
            httpStatus: 401,
            decoded: null,
            reason: 'Webhook HMAC signature mismatch'
          };
        }
        hmacPassed = true;
      }

      if (!shaPassed && !hmacPassed) {
        return {
          isValid: false,
          authFailed: true,
          httpStatus: 401,
          decoded: null,
          reason: shaAttempted || hmacAttempted
            ? 'Webhook authentication failed'
            : 'Missing required webhook authentication header'
        };
      }

      let parsedBody = body;
      if ((!parsedBody || (typeof parsedBody === 'object' && Object.keys(parsedBody).length === 0)) && rawBody) {
        try {
          parsedBody = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
        } catch (_) {
          parsedBody = null;
        }
      } else if (typeof parsedBody === 'string') {
        try {
          parsedBody = JSON.parse(parsedBody);
        } catch (_) {
          parsedBody = null;
        }
      }

      if (!parsedBody || typeof parsedBody !== 'object') {
        return {
          isValid: false,
          authFailed: false,
          httpStatus: 400,
          decoded: null,
          reason: 'Malformed JSON webhook payload'
        };
      }

      // Per PG v2 spec: always use `event`, ignore deprecated `type`
      const event = typeof parsedBody.event === 'string' ? parsedBody.event.trim() : '';
      if (!SUPPORTED_WEBHOOK_EVENTS.has(event)) {
        return {
          isValid: false,
          authFailed: false,
          httpStatus: 400,
          decoded: parsedBody,
          reason: `Unsupported or missing PG v2 webhook event: "${event}"`
        };
      }

      const payload = parsedBody.payload;
      if (!payload || typeof payload !== 'object') {
        return {
          isValid: false,
          authFailed: false,
          httpStatus: 400,
          decoded: parsedBody,
          reason: 'Missing webhook payload object'
        };
      }

      const state = typeof payload.state === 'string' ? payload.state.trim().toUpperCase() : '';
      const paymentDetails = Array.isArray(payload.paymentDetails) ? payload.paymentDetails : [];
      const transactionId = extractPaymentTransactionId(paymentDetails);
      const amountPaise = Number.isFinite(Number(payload.amount)) ? Number(payload.amount) : null;
      const isRefundEvent = event.startsWith('pg.refund.');

      return {
        isValid: true,
        decoded: parsedBody,
        event,
        isRefundEvent,
        state,
        success: event === 'checkout.order.completed' && state === 'COMPLETED',
        refundSuccess: event === 'pg.refund.completed' && state === 'COMPLETED',
        merchantTransactionId: payload.merchantOrderId || payload.originalMerchantOrderId || null,
        merchantOrderId: payload.merchantOrderId || null,
        originalMerchantOrderId: payload.originalMerchantOrderId || null,
        merchantRefundId: payload.merchantRefundId || null,
        refundId: payload.refundId || null,
        gatewayOrderId: payload.orderId || null,
        transactionId,
        amount: amountPaise,
        amountPaise,
        paymentDetails,
        code: `${event}:${state || 'UNKNOWN'}`,
        message: paymentDetails[0]?.detailedErrorCode || paymentDetails[0]?.errorCode || state || event
      };
    },

    /**
     * Initiates a PG v2 refund (`POST /payments/v2/refund`).
     */
    async refund({
      merchantRefundId,
      originalMerchantOrderId,
      merchantTransactionId,
      amountInPaise,
      amount
    } = {}) {
      const refId = String(merchantRefundId || '').trim();
      const origOrderId = String(originalMerchantOrderId || merchantTransactionId || '').trim();
      const resolvedPaise = Math.round(Number(amountInPaise ?? amount));

      if (!VALID_MERCHANT_ID_REGEX.test(refId)) {
        throw createValidationError(
          'merchantRefundId must be 1-63 chars matching /^[A-Za-z0-9_-]{1,63}$/.'
        );
      }
      if (!origOrderId) {
        throw createValidationError('originalMerchantOrderId is required for refund.');
      }
      if (!Number.isInteger(resolvedPaise) || resolvedPaise < MIN_AMOUNT_PAISE) {
        throw createValidationError(`Refund amount must be an integer >= ${MIN_AMOUNT_PAISE} paise.`);
      }

      const response = await executeWithAuth((accessToken, cfg) =>
        httpClient.post(
          `${cfg.baseUrl}/payments/v2/refund`,
          {
            merchantRefundId: refId,
            originalMerchantOrderId: origOrderId,
            amount: resolvedPaise
          },
          {
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `O-Bearer ${accessToken}`,
              'Accept': 'application/json'
            },
            timeout: 15000
          }
        )
      );

      const data = response?.data || {};
      return {
        success: true,
        refundId: data.refundId || null,
        amount: Number.isFinite(Number(data.amount)) ? Number(data.amount) : resolvedPaise,
        state: data.state || 'PENDING',
        merchantRefundId: refId,
        originalMerchantOrderId: origOrderId,
        raw: data
      };
    },

    /**
     * Queries PG v2 refund status (`GET /payments/v2/refund/{merchantRefundId}/status`).
     */
    async checkRefundStatus(params) {
      const merchantRefundId =
        params !== null && typeof params === 'object'
          ? String(params.merchantRefundId || '').trim()
          : String(params || '').trim();

      if (!merchantRefundId) {
        throw createValidationError('merchantRefundId is required for checkRefundStatus.');
      }

      const response = await executeWithAuth((accessToken, cfg) =>
        httpClient.get(
          `${cfg.baseUrl}/payments/v2/refund/${encodeURIComponent(merchantRefundId)}/status`,
          {
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `O-Bearer ${accessToken}`,
              'Accept': 'application/json'
            },
            timeout: 10000
          }
        )
      );

      const data = response?.data || {};
      const state = typeof data.state === 'string' ? data.state.trim().toUpperCase() : 'PENDING';
      return {
        success: state === 'COMPLETED',
        state,
        refundId: data.refundId || null,
        amount: Number.isFinite(Number(data.amount)) ? Number(data.amount) : null,
        merchantRefundId,
        originalMerchantOrderId: data.originalMerchantOrderId || null,
        raw: data
      };
    }
  });
}

module.exports = {
  createPhonePeV2Adapter,
  getPhonePeV2Config,
  clearTokenCache,
  OAUTH_PROACTIVE_REFRESH_BUFFER_SEC
};
