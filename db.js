require('dotenv').config();
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const { verifyOtpHash } = require('./services/otpSecurityService');

// Initialize the MySQL Connection Pool
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'umanarayani',
  waitForConnections: true,
  connectionLimit: process.env.DB_CONNECTION_LIMIT ? Number(process.env.DB_CONNECTION_LIMIT) : 10,
  maxIdle: process.env.DB_MAX_IDLE ? Number(process.env.DB_MAX_IDLE) : 10,
  idleTimeout: 60000, // close idle connections after 60s
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
  timezone: 'Z', // Enforce UTC timezone to prevent timestamp drift
  charset: 'utf8mb4',
});

/**
 * Returns array of normalized designated admin email addresses
 */
function getAdminEmails() {
  const envVal = process.env.ADMIN_EMAIL || '';
  return envVal.split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
}

const REQUIRED_RUNTIME_TABLES = [
  'users',
  'herbs',
  'products',
  'reviews',
  'orders',
  'site_stats',
  'password_resets',
  'addresses',
  'promo_codes',
  'admin_audit_logs',
  'admin_break_glass_tokens'
];

/**
 * Performs a read-only runtime check that expected migrated tables/columns exist.
 * Never executes CREATE / ALTER / INDEX DDL so least-privilege app users (SELECT, INSERT, UPDATE, DELETE) start cleanly.
 */
async function verifyRuntimeSchemaReadOnly() {
  try {
    const dbName = process.env.DB_NAME || 'umanarayani';
    const [tableRows] = await pool.query(
      'SELECT TABLE_NAME AS tableName FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?',
      [dbName]
    );
    const existingTables = new Set(tableRows.map((r) => String(r.tableName || '').toLowerCase()));
    const missingTables = REQUIRED_RUNTIME_TABLES.filter((t) => !existingTables.has(t));
    if (missingTables.length > 0) {
      console.warn(`⚠️  [DB] Missing schema tables (${missingTables.join(', ')}). Run "npm run migrate" using migration DB credentials.`);
    }

    const [colRows] = await pool.query(
      `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('users', 'orders', 'products', 'reviews')`,
      [dbName]
    );
    const colsByTable = {};
    for (const r of colRows) {
      const t = String(r.tableName || '').toLowerCase();
      if (!colsByTable[t]) colsByTable[t] = new Set();
      colsByTable[t].add(String(r.columnName || ''));
    }

    const expectedColumns = {
      users: ['phone_number', 'is_verified', 'otp_code', 'otp_expiry', 'role', 'totp_secret', 'totp_enabled', 'otp_attempts', 'otp_last_sent_at', 'password_changed_at'],
      orders: ['transactionId', 'upiReference', 'gatewayOrderId', 'refundId', 'refundStatus', 'stockReserved', 'promoCode', 'reconciliationNote', 'reconciledAt', 'reconciledBy', 'paymentProcessedAt', 'shipping_address_json', 'city', 'state', 'pincode'],
      products: ['stockCount', 'reservedStock'],
      reviews: ['userId', 'orderId', 'status', 'moderatedBy', 'moderatedAt', 'moderationNote']
    };
    const missingCols = [];
    for (const [tbl, reqCols] of Object.entries(expectedColumns)) {
      if (!existingTables.has(tbl)) continue;
      const present = colsByTable[tbl] || new Set();
      for (const col of reqCols) {
        if (!present.has(col)) missingCols.push(`${tbl}.${col}`);
      }
    }
    if (missingCols.length > 0) {
      console.warn(`⚠️  [DB] Missing schema columns (${missingCols.join(', ')}). Run "npm run migrate" with migration DB privileges.`);
    }
    return { missingTables, missingCols };
  } catch (err) {
    console.warn('⚠️  [DB] Read-only schema verification skipped:', err.message);
    return { missingTables: [], missingCols: [] };
  }
}

/**
 * Safely performs DML-only startup user role & hygiene alignment (no DDL).
 */
async function syncRuntimeUserDefaults() {
  try {
    await pool.query('UPDATE users SET is_verified = TRUE WHERE is_verified IS NULL');
    await pool.query("UPDATE users SET avatar = '🌿' WHERE avatar = '?' OR avatar IS NULL OR avatar = ''");

    const adminEmails = getAdminEmails();
    if (adminEmails.length > 0) {
      await pool.query("UPDATE users SET role = 'admin' WHERE LOWER(email) IN (?)", [adminEmails]);
      await pool.query("UPDATE users SET role = 'user' WHERE (LOWER(email) NOT IN (?) OR email IS NULL) AND role = 'admin'", [adminEmails]);
    }
  } catch (err) {
    console.warn('⚠️  [DB] Could not sync runtime user defaults (non-fatal):', err.message);
  }
}

async function ensureUserOtpColumns() {
  await syncRuntimeUserDefaults();
}

async function ensureOrderColumns() {
  await verifyRuntimeSchemaReadOnly();
}

async function ensureAddressTable() {
  await verifyRuntimeSchemaReadOnly();
}

async function ensureStockColumns() {
  await verifyRuntimeSchemaReadOnly();
}

async function ensurePromoCodeTable() {
  await verifyRuntimeSchemaReadOnly();
}

async function ensureAdminAuditLogTable() {
  await verifyRuntimeSchemaReadOnly();
}

async function ensurePasswordResetsTable() {
  await verifyRuntimeSchemaReadOnly();
}

/**
 * Records an immutable audit log entry for administrative actions
 */
async function recordAdminAuditLog({ adminId, adminEmail, action, resourceType, resourceId, details, req }) {
  try {
    let ip = null;
    let ua = null;
    if (req) {
      const fwd = req.headers['x-forwarded-for'];
      ip = fwd ? fwd.split(',')[0].trim() : (req.ip || (req.socket && req.socket.remoteAddress));
      ua = (req.headers['user-agent'] || '').slice(0, 255);
    }
    const detailsJson = details ? JSON.stringify(details) : null;

    await pool.query(`
      INSERT INTO admin_audit_logs (admin_id, admin_email, action, resource_type, resource_id, details, ip_address, user_agent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [adminId ? String(adminId) : null, adminEmail || 'system', action, resourceType || 'general', resourceId ? String(resourceId) : null, detailsJson, ip, ua]);
  } catch (err) {
    console.warn('[Audit Log Error]: Failed to write admin audit log:', err.message);
  }
}

/**
 * Helper to test the connection pool on startup
 */
async function testConnection() {
  try {
    const connection = await pool.getConnection();
    console.log(' Connected to MySQL database via connection pool.');
    connection.release();
    await verifyRuntimeSchemaReadOnly();
    await syncRuntimeUserDefaults();
    return true;
  } catch (error) {
    const detail = error.code ? `${error.code}${error.message ? `: ${error.message}` : ''}` : error.message || 'Connection error';
    console.warn(`⚠️  MySQL connection pool check failed (${detail})`);
    if (error.code === 'ER_BAD_DB_ERROR') {
      console.warn(`   Database '${process.env.DB_NAME || 'umanarayani'}' does not exist. Create it with: CREATE DATABASE ${process.env.DB_NAME || 'umanarayani'};`);
    } else if (error.code === 'ER_ACCESS_DENIED_ERROR') {
      console.warn('   Access denied: Verify DB_USER and DB_PASSWORD in your .env file.');
    } else {
      console.warn('   Ensure MySQL is running and your credentials in .env are correct.');
    }
    return false;
  }
}

/**
 * Finds user by email or phone number
 */
async function findUserByIdentifier(identifier) {
  if (!identifier) return null;
  const clean = identifier.toString().trim();
  const isEmail = clean.includes('@');

  if (isEmail) {
    const [rows] = await pool.query(
      'SELECT * FROM users WHERE LOWER(email) = LOWER(?)',
      [clean]
    );
    return rows[0] || null;
  } else {
    const digitsOnly = clean.replace(/[^0-9+]/g, '');
    const [rows] = await pool.query(
      'SELECT * FROM users WHERE phone_number = ? OR phone_number = ?',
      [clean, digitsOnly]
    );
    return rows[0] || null;
  }
}

/**
 * Saves a hashed OTP and expiry timestamp for a user, resetting attempt counters
 */
async function saveUserOtp(identifier, hashedOtp, expiryDate) {
  if (!identifier) return false;
  const clean = identifier.toString().trim();
  const isEmail = clean.includes('@');

  if (isEmail) {
    const [res] = await pool.query(
      'UPDATE users SET otp_code = ?, otp_expiry = ?, otp_attempts = 0, otp_last_sent_at = NOW() WHERE LOWER(email) = LOWER(?)',
      [hashedOtp, expiryDate, clean]
    );
    return res.affectedRows > 0;
  } else {
    const digitsOnly = clean.replace(/[^0-9+]/g, '');
    const [res] = await pool.query(
      'UPDATE users SET otp_code = ?, otp_expiry = ?, otp_attempts = 0, otp_last_sent_at = NOW() WHERE phone_number = ? OR phone_number = ?',
      [hashedOtp, expiryDate, clean, digitsOnly]
    );
    return res.affectedRows > 0;
  }
}

/**
 * Verifies if entered OTP matches and hasn't expired (5-minute validity)
 * Uses constant-time HMAC-SHA256 comparison and enforces 5 attempts max limit.
 */
async function verifyUserOtp(identifier, enteredOtp) {
  if (!identifier || !enteredOtp) {
    return { success: false, message: 'Identifier and OTP code are required.' };
  }

  const user = await findUserByIdentifier(identifier);
  if (!user) {
    return { success: false, message: 'User account not found.' };
  }

  if (!user.otp_code || !user.otp_expiry) {
    return { success: false, message: 'No active OTP found. Please request a new code.' };
  }

  const now = new Date();
  const expiry = new Date(user.otp_expiry);
  if (now > expiry) {
    return { success: false, message: 'OTP code has expired. Please request a new one.' };
  }

  const cleanOtp = enteredOtp.toString().trim();
  const isMatch = await verifyOtpHash(cleanOtp, user.otp_code, bcrypt.compare);

  if (!isMatch) {
    const attempts = (Number(user.otp_attempts) || 0) + 1;
    if (attempts >= 5) {
      await pool.query('UPDATE users SET otp_code = NULL, otp_expiry = NULL, otp_attempts = 0 WHERE id = ?', [user.id]);
      return { success: false, message: 'Too many failed verification attempts (5/5). This OTP has been invalidated for security. Please request a new code.' };
    } else {
      await pool.query('UPDATE users SET otp_attempts = ? WHERE id = ?', [attempts, user.id]);
      return { success: false, message: `Invalid OTP code. (${attempts}/5 attempts used). Please check and try again.` };
    }
  }

  // OTP verified: mark user verified, set role, and clear OTP
  const adminEmails = getAdminEmails();
  const isMatchAdmin = Boolean(user.email && adminEmails.includes(user.email.trim().toLowerCase()));
  const targetRole = isMatchAdmin ? 'admin' : (user.role === 'admin' ? 'admin' : 'user');

  await pool.query(
    'UPDATE users SET is_verified = TRUE, otp_code = NULL, otp_expiry = NULL, otp_attempts = 0, role = ? WHERE id = ?',
    [targetRole, user.id]
  );

  user.is_verified = 1;
  user.otp_code = null;
  user.otp_expiry = null;
  user.otp_attempts = 0;
  user.role = targetRole;

  return { success: true, user };
}

/**
 * Clears any pending OTP for a user
 */
async function clearUserOtp(userId) {
  await pool.query('UPDATE users SET otp_code = NULL, otp_expiry = NULL WHERE id = ?', [userId]);
}

/**
 * Finds an order by its unique UPI UTR / Transaction ID
 */
async function findOrderByTransactionId(transactionId) {
  if (!transactionId) return null;
  const [rows] = await pool.query(
    'SELECT * FROM orders WHERE transactionId = ? LIMIT 1',
    [transactionId.trim()]
  );
  return rows[0] || null;
}

/**
 * Safely records a verified UPI QR code payment and order with race-condition defense
 * Uses 100% parameterized queries (?) and handles ER_DUP_ENTRY gracefully
 */
async function recordQrPayment(orderData) {
  const {
    orderId,
    userId,
    customerName,
    customerEmail,
    customerPhone,
    shippingAddress,
    items,
    subtotal,
    discount,
    tax,
    shippingFee,
    total,
    transactionId
  } = orderData;

  const cleanTxId = (transactionId || '').toString().trim();

  // Enforce mandatory field presence
  if (!cleanTxId || !customerName || !customerEmail || !items || !total) {
    throw new Error('Missing mandatory fields for QR payment record');
  }

  // Pre-emptive duplicate transaction check to avoid unnecessary insert attempts
  const [existing] = await pool.query(
    'SELECT id, customerName, total, created_at FROM orders WHERE transactionId = ? LIMIT 1',
    [cleanTxId]
  );

  if (existing.length > 0) {
    return {
      success: false,
      duplicate: true,
      existingOrderId: existing[0].id,
      message: `Transaction/UTR '${cleanTxId}' has already been processed for order ${existing[0].id}.`
    };
  }

  try {
    const paymentStatus = orderData.paymentStatus || 'Awaiting_Verification';
    const orderStatus = orderData.orderStatus || 'Awaiting_Verification';
    const stockReserved = orderData.stockReserved !== undefined ? Boolean(orderData.stockReserved) : true;

    const cleanUpiRef = orderData.upiReference ? String(orderData.upiReference).trim().slice(0, 64) || null : null;

    const sql = `
      INSERT INTO orders (
        id, userId, customerName, customerEmail, customerPhone, shippingAddress,
        items, subtotal, discount, tax, shippingFee, total, paymentMethod, transactionId, upiReference,
        paymentStatus, orderStatus, stockReserved
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UPI_QR', ?, ?, ?, ?, ?)
    `;

    const params = [
      orderId,
      userId || null,
      customerName,
      customerEmail,
      customerPhone || '',
      shippingAddress || '',
      typeof items === 'string' ? items : JSON.stringify(items),
      Number(subtotal || total),
      Number(discount || 0),
      Number(tax || 0),
      Number(shippingFee || 0),
      Number(total),
      cleanTxId,
      cleanUpiRef,
      paymentStatus,
      orderStatus,
      stockReserved
    ];

    await pool.query(sql, params);

    return {
      success: true,
      orderId,
      transactionId: cleanTxId,
      message: 'Order and QR payment recorded successfully'
    };
  } catch (err) {
    // Gracefully catch MySQL duplicate entry error (ER_DUP_ENTRY / 1062) for concurrent submissions
    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      console.warn(`[DB Duplicate Prevented] Transaction ID collision detected: ${cleanTxId}`);
      return {
        success: false,
        duplicate: true,
        message: `Transaction reference '${cleanTxId}' was just recorded by another request.`
      };
    }
    // Re-throw unexpected DB errors to be caught by route-level try/catch
    throw err;
  }
}

// ==================== SAVED ADDRESSES MANAGEMENT ====================

/**
 * Retrieves all saved addresses for a given user, with default address first
 */
async function getUserAddresses(userId) {
  if (!userId) return [];
  const [rows] = await pool.query(
    'SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, created_at DESC',
    [userId]
  );
  return rows.map(r => ({
    ...r,
    is_default: Boolean(r.is_default)
  }));
}

/**
 * Gets user's default delivery address
 */
async function getUserDefaultAddress(userId) {
  if (!userId) return null;
  const [rows] = await pool.query(
    'SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, created_at DESC LIMIT 1',
    [userId]
  );
  if (!rows[0]) return null;
  return {
    ...rows[0],
    is_default: Boolean(rows[0].is_default)
  };
}

/**
 * Adds a new address for a user. If marked default or first address, sets as default.
 */
async function addUserAddress(userId, addressData) {
  if (!userId) throw new Error('User ID is required to save address');
  const addressId = `addr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const [existing] = await pool.query(
    'SELECT COUNT(*) as count FROM addresses WHERE user_id = ?',
    [userId]
  );
  const isFirst = Number(existing[0].count) === 0;
  const isDefault = isFirst || Boolean(addressData.is_default || addressData.isDefault);

  if (isDefault) {
    await pool.query('UPDATE addresses SET is_default = FALSE WHERE user_id = ?', [userId]);
  }

  await pool.query(`
    INSERT INTO addresses (
      id, user_id, label, name, phone, email,
      address_line1, address_line2, landmark, city, state, pincode, is_default
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    addressId,
    userId,
    addressData.label || 'Home',
    addressData.name || addressData.fullName,
    addressData.phone || addressData.mobile,
    addressData.email,
    addressData.address_line1 || addressData.addressLine1,
    addressData.address_line2 || addressData.addressLine2 || null,
    addressData.landmark || null,
    addressData.city,
    addressData.state,
    addressData.pincode,
    isDefault
  ]);

  return {
    id: addressId,
    user_id: userId,
    label: addressData.label || 'Home',
    name: addressData.name || addressData.fullName,
    phone: addressData.phone || addressData.mobile,
    email: addressData.email,
    address_line1: addressData.address_line1 || addressData.addressLine1,
    address_line2: addressData.address_line2 || addressData.addressLine2 || null,
    landmark: addressData.landmark || null,
    city: addressData.city,
    state: addressData.state,
    pincode: addressData.pincode,
    is_default: isDefault
  };
}

/**
 * Updates an existing user address.
 */
async function updateUserAddress(userId, addressId, addressData) {
  if (!userId || !addressId) throw new Error('User ID and Address ID are required');

  const [existing] = await pool.query(
    'SELECT * FROM addresses WHERE id = ? AND user_id = ?',
    [addressId, userId]
  );
  if (existing.length === 0) {
    return null;
  }

  const isDefault = Boolean(addressData.is_default || addressData.isDefault);
  if (isDefault) {
    await pool.query('UPDATE addresses SET is_default = FALSE WHERE user_id = ?', [userId]);
  }

  await pool.query(`
    UPDATE addresses SET
      label = ?,
      name = ?,
      phone = ?,
      email = ?,
      address_line1 = ?,
      address_line2 = ?,
      landmark = ?,
      city = ?,
      state = ?,
      pincode = ?,
      is_default = ?,
      updated_at = NOW()
    WHERE id = ? AND user_id = ?
  `, [
    addressData.label !== undefined ? addressData.label : existing[0].label,
    addressData.name || addressData.fullName || existing[0].name,
    addressData.phone || addressData.mobile || existing[0].phone,
    addressData.email !== undefined ? addressData.email : existing[0].email,
    addressData.address_line1 || addressData.addressLine1 || existing[0].address_line1,
    addressData.address_line2 !== undefined ? addressData.address_line2 : existing[0].address_line2,
    addressData.landmark !== undefined ? addressData.landmark : existing[0].landmark,
    addressData.city || existing[0].city,
    addressData.state || existing[0].state,
    addressData.pincode || existing[0].pincode,
    isDefault ? true : existing[0].is_default,
    addressId,
    userId
  ]);

  const [updated] = await pool.query('SELECT * FROM addresses WHERE id = ?', [addressId]);
  return {
    ...updated[0],
    is_default: Boolean(updated[0].is_default)
  };
}

/**
 * Deletes a user address. If the deleted address was default, marks the most recent remaining as default.
 */
async function deleteUserAddress(userId, addressId) {
  if (!userId || !addressId) return false;

  const [target] = await pool.query(
    'SELECT is_default FROM addresses WHERE id = ? AND user_id = ?',
    [addressId, userId]
  );
  if (target.length === 0) return false;

  const wasDefault = Boolean(target[0].is_default);
  await pool.query('DELETE FROM addresses WHERE id = ? AND user_id = ?', [addressId, userId]);

  if (wasDefault) {
    await pool.query(`
      UPDATE addresses SET is_default = TRUE 
      WHERE user_id = ? 
      ORDER BY created_at DESC LIMIT 1
    `, [userId]);
  }

  return true;
}

/**
 * Sets a specific address as default for a user
 */
async function setDefaultUserAddress(userId, addressId) {
  if (!userId || !addressId) return false;
  await pool.query('UPDATE addresses SET is_default = FALSE WHERE user_id = ?', [userId]);
  const [res] = await pool.query(
    'UPDATE addresses SET is_default = TRUE WHERE id = ? AND user_id = ?',
    [addressId, userId]
  );
  return res.affectedRows > 0;
}

// ==================== SECURE FORGOT PASSWORD & RECOVERY ====================

/**
 * Creates a new password reset request record with a hashed 6-digit OTP.
 * Invalidates any existing pending reset requests for this user.
 */
async function createPasswordResetRequest({ userId, identifier, channel, otpHash, otpExpiresAt }) {
  if (!userId || !identifier || !otpHash) {
    throw new Error('userId, identifier, and otpHash are required');
  }

  // Invalidate any previous unconsumed reset requests for this user
  await pool.query(
    'UPDATE password_resets SET is_used = TRUE WHERE user_id = ? AND is_used = FALSE',
    [userId]
  );

  const id = `pr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await pool.query(`
    INSERT INTO password_resets (
      id, user_id, identifier, channel, otp_hash, otp_expires_at, otp_attempts, is_used
    ) VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 5 MINUTE), 0, FALSE)
  `, [
    id,
    userId,
    identifier.trim().toLowerCase(),
    channel === 'sms' ? 'sms' : 'email',
    otpHash
  ]);

  return id;
}

/**
 * Retrieves the latest active (unconsumed, unexpired) password reset record by identifier.
 */
async function getActivePasswordResetByOtp(identifier) {
  if (!identifier) return null;
  const clean = identifier.trim().toLowerCase();
  const digitsOnly = clean.replace(/[^0-9+]/g, '');

  const [rows] = await pool.query(`
    SELECT * FROM password_resets 
    WHERE (LOWER(identifier) = LOWER(?) OR identifier = ?) 
      AND is_used = FALSE 
      AND otp_expires_at > NOW() 
      AND otp_hash IS NOT NULL
    ORDER BY created_at DESC 
    LIMIT 1
  `, [clean, digitsOnly]);

  return rows[0] || null;
}

/**
 * Increments failed OTP verification attempts on a password reset record.
 * Returns the new attempt count.
 */
async function incrementResetOtpAttempts(resetId) {
  if (!resetId) return 0;
  await pool.query(
    'UPDATE password_resets SET otp_attempts = otp_attempts + 1 WHERE id = ?',
    [resetId]
  );
  const [rows] = await pool.query(
    'SELECT otp_attempts FROM password_resets WHERE id = ?',
    [resetId]
  );
  return rows[0] ? Number(rows[0].otp_attempts) : 0;
}

/**
 * Invalidates a password reset record immediately.
 */
async function invalidatePasswordReset(resetId) {
  if (!resetId) return;
  await pool.query(
    'UPDATE password_resets SET is_used = TRUE, otp_hash = NULL, reset_token_hash = NULL WHERE id = ?',
    [resetId]
  );
}

/**
 * Stores a single-use hashed reset token after OTP is successfully verified.
 * Clears the OTP hash and sets token expiration (10 minutes).
 */
async function storePasswordResetToken(resetId, tokenHash, tokenExpiresAt) {
  if (!resetId || !tokenHash) return false;
  const [res] = await pool.query(`
    UPDATE password_resets SET
      reset_token_hash = ?,
      token_expires_at = DATE_ADD(NOW(), INTERVAL 10 MINUTE),
      otp_hash = NULL,
      updated_at = NOW()
    WHERE id = ? AND is_used = FALSE
  `, [tokenHash, resetId]);
  return res.affectedRows > 0;
}

/**
 * Retrieves an active password reset record by its hashed reset token.
 */
async function getActivePasswordResetByToken(tokenHash) {
  if (!tokenHash) return null;
  const [rows] = await pool.query(`
    SELECT * FROM password_resets 
    WHERE reset_token_hash = ? 
      AND is_used = FALSE 
      AND token_expires_at > NOW() 
    LIMIT 1
  `, [tokenHash]);
  return rows[0] || null;
}

/**
 * Completes a password reset:
 * Updates the user's password, sets password_changed_at = NOW(),
 * clears active OTPs on users, and marks all reset records for that user as consumed.
 */
async function completePasswordReset(userIdOrObj, maybeNewHashedPassword) {
  let userId, newHashedPassword;
  if (typeof userIdOrObj === 'object' && userIdOrObj !== null) {
    userId = userIdOrObj.userId;
    newHashedPassword = userIdOrObj.newHashedPassword;
  } else {
    userId = userIdOrObj;
    newHashedPassword = maybeNewHashedPassword;
  }
  if (!userId || !newHashedPassword) return false;

  await pool.query(`
    UPDATE users SET
      password = ?,
      password_changed_at = NOW(),
      otp_code = NULL,
      otp_expiry = NULL,
      otp_attempts = 0
    WHERE id = ?
  `, [newHashedPassword, userId]);

  await pool.query(
    'UPDATE password_resets SET is_used = TRUE, reset_token_hash = NULL WHERE user_id = ?',
    [userId]
  );

  return true;
}

/**
 * Cleans up expired password reset records older than 24 hours.
 */
async function cleanupExpiredPasswordResets() {
  try {
    const [res] = await pool.query(
      'DELETE FROM password_resets WHERE created_at < NOW() - INTERVAL 24 HOUR'
    );
    return res.affectedRows || 0;
  } catch (err) {
    console.warn('[DB Cleanup Error] Could not purge expired password resets:', err.message);
    return 0;
  }
}

async function ensureProductRatingAndReviewSchema() {
  await verifyRuntimeSchemaReadOnly();
}

/**
 * Recomputes products.rating and products.ratingCount strictly from approved reviews.
 * Resets both to 0 when no approved reviews exist.
 */
async function recalculateProductRating(productId, executor = pool) {
  if (!productId) return { rating: 0, ratingCount: 0 };
  const [rows] = await executor.query(
    "SELECT COUNT(*) AS countReviews, COALESCE(ROUND(AVG(rating), 2), 0) AS avgRating FROM reviews WHERE productId = ? AND status = 'approved'",
    [productId]
  );
  const count = Number(rows[0]?.countReviews || 0);
  const avg = count > 0 ? Number(Number(rows[0].avgRating).toFixed(2)) : 0;
  await executor.query(
    'UPDATE products SET rating = ?, ratingCount = ? WHERE id = ?',
    [avg, count, productId]
  );
  return { rating: avg, ratingCount: count };
}

module.exports = {
  pool,
  db: pool,
  query: (sql, params) => pool.query(sql, params),
  execute: (sql, params) => pool.execute(sql, params),
  testConnection,
  verifyRuntimeSchemaReadOnly,
  syncRuntimeUserDefaults,
  ensureUserOtpColumns,
  ensureOrderColumns,
  ensureStockColumns,
  ensurePromoCodeTable,
  ensureAdminAuditLogTable,
  ensureAddressTable,
  ensurePasswordResetsTable,
  ensureProductRatingAndReviewSchema,
  recalculateProductRating,
  recordAdminAuditLog,
  findUserByIdentifier,
  findOrderByTransactionId,
  recordQrPayment,
  saveUserOtp,
  verifyUserOtp,
  clearUserOtp,
  getAdminEmails,
  getUserAddresses,
  getUserDefaultAddress,
  addUserAddress,
  updateUserAddress,
  deleteUserAddress,
  setDefaultUserAddress,
  createPasswordResetRequest,
  getActivePasswordResetByOtp,
  incrementResetOtpAttempts,
  invalidatePasswordReset,
  storePasswordResetToken,
  getActivePasswordResetByToken,
  completePasswordReset,
  cleanupExpiredPasswordResets,
};
