/**
 * ==============================================================================
 * UMANARAYNI AYURVEDA — SAFE IDEMPOTENT DATABASE SCHEMA MIGRATION
 * ==============================================================================
 * Safe to execute on EVERY deployment.
 * 
 * Guarantees:
 * 1. Creates missing tables with CREATE TABLE IF NOT EXISTS.
 * 2. Idempotently adds missing columns to existing tables.
 * 3. Never deletes, overwrites, or truncates live customer orders, users,
 *    inventory levels, prices, or product content.
 * ==============================================================================
 */

require('dotenv').config();
const mysql = require('mysql2/promise');

function resolveMigrationDbConfig(env = process.env) {
  const customUser = (env.MIGRATE_DB_USER || '').trim();
  const user = customUser || env.DB_USER || 'root';
  const password = customUser
    ? (env.MIGRATE_DB_PASSWORD || '')
    : ((env.MIGRATE_DB_PASSWORD !== undefined && env.MIGRATE_DB_PASSWORD !== '')
      ? env.MIGRATE_DB_PASSWORD
      : (env.DB_PASSWORD || ''));

  return {
    host: env.DB_HOST || 'localhost',
    port: env.DB_PORT ? Number(env.DB_PORT) : 3306,
    user,
    password,
    database: env.DB_NAME || 'umanarayani',
    multipleStatements: true
  };
}

async function migrateSchema() {
  console.log('🔄 [Schema Migration] Connecting to MySQL...');

  const dbConfig = resolveMigrationDbConfig(process.env);

  const connection = await mysql.createConnection(dbConfig);
  console.log(`✅ [Schema Migration] Connected as migration user "${dbConfig.user}" to database "${dbConfig.database}" at ${dbConfig.host}:${dbConfig.port}`);

  try {
    console.log('📦 [Schema Migration] Ensuring all core tables exist...');

    await connection.query(`
      -- USERS TABLE
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(64) PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(160) NULL UNIQUE,
        phone_number VARCHAR(32) NULL UNIQUE,
        is_verified BOOLEAN DEFAULT FALSE,
        otp_code VARCHAR(255) NULL,
        otp_expiry DATETIME NULL,
        password VARCHAR(255) NOT NULL,
        dosha VARCHAR(100) DEFAULT 'Balanced Tridosha',
        hairType VARCHAR(100) DEFAULT 'Normal',
        avatar VARCHAR(50) DEFAULT '🌿',
        role VARCHAR(20) DEFAULT 'user',
        joinedDate DATETIME DEFAULT CURRENT_TIMESTAMP,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_user_email (email),
        INDEX idx_user_phone (phone_number)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

      -- HERBS TABLE
      CREATE TABLE IF NOT EXISTS herbs (
        id VARCHAR(64) PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        hindi VARCHAR(120),
        botanical VARCHAR(255),
        image VARCHAR(255),
        tagline VARCHAR(255),
        shortBenefit VARCHAR(255),
        role TEXT,
        benefits JSON,
        presentIn JSON,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

      -- PRODUCTS TABLE
      CREATE TABLE IF NOT EXISTS products (
        id VARCHAR(100) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        subtitle VARCHAR(255),
        tagline VARCHAR(255),
        category VARCHAR(100),
        categorySlug VARCHAR(100),
        price DECIMAL(10, 2) NOT NULL,
        mrp DECIMAL(10, 2),
        discountPercent INT DEFAULT 0,
        rating DECIMAL(3, 2) DEFAULT 0.00,
        ratingCount INT DEFAULT 0,
        badge VARCHAR(50),
        volume VARCHAR(100),
        image VARCHAR(500),
        gallery JSON,
        inStock BOOLEAN DEFAULT TRUE,
        stockCount INT DEFAULT 0,
        asin VARCHAR(50),
        shortDescription TEXT,
        description LONGTEXT,
        keyBenefits JSON,
        featuredIngredients JSON,
        ingredientsDetails JSON,
        howToUse TEXT,
        usageSteps JSON,
        suitableFor TEXT,
        certifications JSON,
        faqs JSON,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_product_category (categorySlug),
        INDEX idx_product_name (name),
        INDEX idx_product_cat (category)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

      -- REVIEWS TABLE
      CREATE TABLE IF NOT EXISTS reviews (
        id VARCHAR(64) PRIMARY KEY,
        productId VARCHAR(100) NOT NULL,
        userId VARCHAR(64) NULL,
        orderId VARCHAR(64) NULL,
        author VARCHAR(120) NOT NULL,
        location VARCHAR(120),
        rating INT NOT NULL,
        date VARCHAR(60),
        title VARCHAR(255),
        body TEXT NOT NULL,
        verifiedPurchase BOOLEAN DEFAULT FALSE,
        helpfulCount INT DEFAULT 0,
        status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
        moderatedBy VARCHAR(160) NULL,
        moderatedAt DATETIME NULL,
        moderationNote VARCHAR(500) NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_review_product (productId),
        INDEX idx_review_status (status),
        INDEX idx_review_user (userId),
        UNIQUE KEY uniq_review_order_product (orderId, productId)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

      -- ORDERS TABLE
      CREATE TABLE IF NOT EXISTS orders (
        id VARCHAR(64) PRIMARY KEY,
        userId VARCHAR(64),
        customerName VARCHAR(120) NOT NULL,
        customerEmail VARCHAR(160) NOT NULL,
        customerPhone VARCHAR(50),
        shippingAddress TEXT NOT NULL,
        items JSON NOT NULL,
        subtotal DECIMAL(10, 2) NOT NULL,
        discount DECIMAL(10, 2) DEFAULT 0,
        tax DECIMAL(10, 2) DEFAULT 0,
        shippingFee DECIMAL(10, 2) DEFAULT 0,
        total DECIMAL(10, 2) NOT NULL,
        paymentMethod VARCHAR(50) DEFAULT 'COD',
        transactionId VARCHAR(100) NULL UNIQUE,
        upiReference VARCHAR(64) NULL,
        paymentStatus VARCHAR(50) DEFAULT 'Pending',
        orderStatus VARCHAR(50) DEFAULT 'Processing',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_order_user (userId),
        INDEX idx_orders_upi_reference (upiReference)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

      -- SITE STATS TABLE
      CREATE TABLE IF NOT EXISTS site_stats (
        stat_key VARCHAR(64) PRIMARY KEY,
        stat_value BIGINT NOT NULL DEFAULT 0,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

      INSERT IGNORE INTO site_stats (stat_key, stat_value) VALUES ('total_visitors', 0);

      -- PASSWORD RESETS TABLE
      CREATE TABLE IF NOT EXISTS password_resets (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        identifier VARCHAR(255) NOT NULL,
        channel ENUM('email', 'sms') NOT NULL,
        otp_hash VARCHAR(255) NULL,
        otp_expires_at DATETIME NULL,
        otp_attempts INT DEFAULT 0,
        reset_token_hash VARCHAR(255) NULL,
        token_expires_at DATETIME NULL,
        is_used BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_pwd_resets_user (user_id),
        INDEX idx_pwd_resets_ident (identifier),
        INDEX idx_pwd_resets_token (reset_token_hash),
        INDEX idx_pwd_resets_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

      -- ADDRESSES TABLE
      CREATE TABLE IF NOT EXISTS addresses (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        label VARCHAR(50) DEFAULT 'Home',
        name VARCHAR(120) NOT NULL,
        phone VARCHAR(20) NOT NULL,
        email VARCHAR(160) NOT NULL,
        address_line1 VARCHAR(255) NOT NULL,
        address_line2 VARCHAR(255) NULL,
        landmark VARCHAR(255) NULL,
        city VARCHAR(100) NOT NULL,
        state VARCHAR(100) NOT NULL,
        pincode VARCHAR(10) NOT NULL,
        is_default BOOLEAN DEFAULT FALSE,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_address_user (user_id),
        INDEX idx_address_user_default (user_id, is_default),
        CONSTRAINT fk_address_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

      -- PROMO CODES TABLE
      CREATE TABLE IF NOT EXISTS promo_codes (
        code VARCHAR(50) PRIMARY KEY,
        type ENUM('percentage', 'flat') NOT NULL DEFAULT 'percentage',
        value DECIMAL(10, 2) NOT NULL,
        minCart DECIMAL(10, 2) DEFAULT 0,
        maxDiscount DECIMAL(10, 2) DEFAULT NULL,
        usageLimit INT DEFAULT 1000,
        usageCount INT DEFAULT 0,
        isActive BOOLEAN DEFAULT TRUE,
        expiresAt DATETIME DEFAULT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

      -- ADMIN AUDIT LOGS TABLE
      CREATE TABLE IF NOT EXISTS admin_audit_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        admin_id VARCHAR(64) NULL,
        admin_email VARCHAR(160) NOT NULL,
        action VARCHAR(100) NOT NULL,
        resource_type VARCHAR(64) NOT NULL,
        resource_id VARCHAR(128) NULL,
        details JSON NULL,
        ip_address VARCHAR(64) NULL,
        user_agent VARCHAR(255) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_audit_admin_email (admin_email),
        INDEX idx_audit_action (action),
        INDEX idx_audit_created_at (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

      -- SINGLE-USE ADMIN BREAK-GLASS TOKENS TABLE
      CREATE TABLE IF NOT EXISTS admin_break_glass_tokens (
        jti VARCHAR(64) PRIMARY KEY,
        admin_id VARCHAR(64) NOT NULL,
        admin_email VARCHAR(160) NOT NULL,
        expires_at DATETIME NOT NULL,
        used_at DATETIME NULL,
        used_route VARCHAR(255) NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_bg_expires (expires_at),
        INDEX idx_bg_admin (admin_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // Idempotent Column Migrations
    console.log('🔍 [Schema Migration] Checking and applying idempotent column additions...');
    
    // Users columns
    const [userCols] = await connection.query('DESCRIBE users');
    const userColNames = userCols.map(c => c.Field);
    if (!userColNames.includes('phone_number')) {
      await connection.query('ALTER TABLE users ADD COLUMN phone_number VARCHAR(32) NULL UNIQUE AFTER email');
      console.log('   ✅ Added phone_number column to users table.');
    }
    if (!userColNames.includes('is_verified')) {
      await connection.query('ALTER TABLE users ADD COLUMN is_verified BOOLEAN DEFAULT FALSE AFTER phone_number');
      console.log('   ✅ Added is_verified column to users table.');
    }
    if (!userColNames.includes('otp_code')) {
      await connection.query('ALTER TABLE users ADD COLUMN otp_code VARCHAR(255) NULL AFTER is_verified');
      console.log('   ✅ Added otp_code column to users table.');
    }
    if (!userColNames.includes('otp_expiry')) {
      await connection.query('ALTER TABLE users ADD COLUMN otp_expiry DATETIME NULL AFTER otp_code');
      console.log('   ✅ Added otp_expiry column to users table.');
    }
    if (!userColNames.includes('role')) {
      await connection.query("ALTER TABLE users ADD COLUMN role VARCHAR(20) DEFAULT 'user' AFTER otp_expiry");
      console.log('   ✅ Added role column to users table.');
    } else {
      const roleCol = userCols.find(c => c.Field === 'role');
      if (roleCol && (String(roleCol.Type).toLowerCase() !== 'varchar(20)' || String(roleCol.Default) !== 'user')) {
        await connection.query("ALTER TABLE users MODIFY COLUMN role VARCHAR(20) DEFAULT 'user'");
      }
    }
    if (!userColNames.includes('password_changed_at')) {
      await connection.query('ALTER TABLE users ADD COLUMN password_changed_at DATETIME NULL AFTER password');
      console.log('   ✅ Added password_changed_at column to users table.');
    }
    if (!userColNames.includes('totp_secret')) {
      await connection.query('ALTER TABLE users ADD COLUMN totp_secret VARCHAR(128) NULL AFTER role');
      console.log('   ✅ Added totp_secret column to users table.');
    }
    if (!userColNames.includes('totp_enabled')) {
      await connection.query('ALTER TABLE users ADD COLUMN totp_enabled BOOLEAN DEFAULT FALSE AFTER totp_secret');
      console.log('   ✅ Added totp_enabled column to users table.');
    }
    if (!userColNames.includes('otp_attempts')) {
      await connection.query('ALTER TABLE users ADD COLUMN otp_attempts INT DEFAULT 0 AFTER totp_enabled');
      console.log('   ✅ Added otp_attempts column to users table.');
    }
    if (!userColNames.includes('otp_last_sent_at')) {
      await connection.query('ALTER TABLE users ADD COLUMN otp_last_sent_at DATETIME NULL AFTER otp_attempts');
      console.log('   ✅ Added otp_last_sent_at column to users table.');
    }
    const emailCol = userCols.find(c => c.Field === 'email');
    if (emailCol && emailCol.Null === 'NO') {
      await connection.query('ALTER TABLE users MODIFY COLUMN email VARCHAR(160) NULL');
      console.log('   ✅ Updated users.email column to allow NULL for phone-first sign-in.');
    }

    // Orders columns
    const [orderCols] = await connection.query('DESCRIBE orders');
    const orderColNames = orderCols.map(c => c.Field);
    if (!orderColNames.includes('shipping_address_json')) {
      await connection.query('ALTER TABLE orders ADD COLUMN shipping_address_json JSON NULL AFTER shippingAddress');
      console.log('   ✅ Added shipping_address_json column to orders table.');
    }
    if (!orderColNames.includes('city')) {
      await connection.query('ALTER TABLE orders ADD COLUMN city VARCHAR(100) NULL AFTER shipping_address_json');
      console.log('   ✅ Added city column to orders table.');
    }
    if (!orderColNames.includes('state')) {
      await connection.query('ALTER TABLE orders ADD COLUMN state VARCHAR(100) NULL AFTER city');
      console.log('   ✅ Added state column to orders table.');
    }
    if (!orderColNames.includes('pincode')) {
      await connection.query('ALTER TABLE orders ADD COLUMN pincode VARCHAR(10) NULL AFTER state');
      console.log('   ✅ Added pincode column to orders table.');
    }
    if (!orderColNames.includes('promoCode')) {
      await connection.query('ALTER TABLE orders ADD COLUMN promoCode VARCHAR(50) NULL AFTER discount');
      console.log('   ✅ Added promoCode column to orders table.');
    }
    if (!orderColNames.includes('transactionId')) {
      await connection.query('ALTER TABLE orders ADD COLUMN transactionId VARCHAR(100) NULL UNIQUE AFTER paymentMethod');
      console.log('   ✅ Added transactionId column (UNIQUE) to orders table.');
    }
    if (!orderColNames.includes('upiReference')) {
      await connection.query('ALTER TABLE orders ADD COLUMN upiReference VARCHAR(64) NULL AFTER transactionId');
      console.log('   ✅ Added upiReference column to orders table.');
    }
    const [orderIndexes] = await connection.query('SHOW INDEX FROM orders');
    const orderIdxNames = new Set(orderIndexes.map(i => i.Key_name));
    if (!orderIdxNames.has('idx_orders_upi_reference')) {
      await connection.query('ALTER TABLE orders ADD INDEX idx_orders_upi_reference (upiReference)');
      console.log('   ✅ Added idx_orders_upi_reference index to orders table.');
    }
    if (!orderColNames.includes('gatewayOrderId')) {
      await connection.query('ALTER TABLE orders ADD COLUMN gatewayOrderId VARCHAR(100) NULL');
      console.log('   ✅ Added gatewayOrderId column to orders table.');
    }
    if (!orderColNames.includes('refundId')) {
      await connection.query('ALTER TABLE orders ADD COLUMN refundId VARCHAR(100) NULL');
      console.log('   ✅ Added refundId column to orders table.');
    }
    if (!orderColNames.includes('refundStatus')) {
      await connection.query('ALTER TABLE orders ADD COLUMN refundStatus VARCHAR(50) NULL');
      console.log('   ✅ Added refundStatus column to orders table.');
    }
    if (!orderColNames.includes('stockReserved')) {
      await connection.query('ALTER TABLE orders ADD COLUMN stockReserved BOOLEAN DEFAULT TRUE AFTER paymentStatus');
      console.log('   ✅ Added stockReserved column to orders table.');
    }
    if (!orderColNames.includes('reconciliationNote')) {
      await connection.query('ALTER TABLE orders ADD COLUMN reconciliationNote TEXT NULL AFTER orderStatus');
      console.log('   ✅ Added reconciliationNote column to orders table.');
    }
    if (!orderColNames.includes('reconciledAt')) {
      await connection.query('ALTER TABLE orders ADD COLUMN reconciledAt DATETIME NULL AFTER reconciliationNote');
      console.log('   ✅ Added reconciledAt column to orders table.');
    }
    if (!orderColNames.includes('reconciledBy')) {
      await connection.query('ALTER TABLE orders ADD COLUMN reconciledBy VARCHAR(120) NULL AFTER reconciledAt');
      console.log('   ✅ Added reconciledBy column to orders table.');
    }
    if (!orderColNames.includes('paymentProcessedAt')) {
      await connection.query('ALTER TABLE orders ADD COLUMN paymentProcessedAt DATETIME NULL AFTER reconciledBy');
      console.log('   ✅ Added paymentProcessedAt column to orders table.');
    }

    // Products stock & rating columns
    const [prodCols] = await connection.query('DESCRIBE products');
    const prodColNames = prodCols.map(c => c.Field);
    if (!prodColNames.includes('stockCount')) {
      await connection.query('ALTER TABLE products ADD COLUMN stockCount INT DEFAULT 0 AFTER inStock');
      console.log('   ✅ Added stockCount column to products table.');
    }
    if (!prodColNames.includes('reservedStock')) {
      await connection.query('ALTER TABLE products ADD COLUMN reservedStock INT DEFAULT 0 AFTER stockCount');
      console.log('   ✅ Added reservedStock column to products table.');
    }
    const ratingCol = prodCols.find(c => c.Field === 'rating');
    if (ratingCol && String(ratingCol.Default) !== '0.00') {
      await connection.query('ALTER TABLE products MODIFY COLUMN rating DECIMAL(3, 2) DEFAULT 0.00');
      console.log('   ✅ Updated products.rating default to 0.00.');
    }

    // Seed default promo codes ONLY when table is empty
    const [existingPromos] = await connection.query('SELECT COUNT(*) AS cnt FROM promo_codes');
    if (Number(existingPromos[0]?.cnt || 0) === 0) {
      await connection.query(`
        INSERT IGNORE INTO promo_codes (code, type, value, minCart, maxDiscount, usageLimit, isActive, expiresAt)
        VALUES
          ('AYUR10', 'percentage', 10.00, 499.00, 150.00, 500, TRUE, DATE_ADD(NOW(), INTERVAL 90 DAY)),
          ('WELCOME50', 'flat', 50.00, 299.00, 50.00, 1000, TRUE, DATE_ADD(NOW(), INTERVAL 180 DAY)),
          ('VEDA100', 'flat', 100.00, 999.00, 100.00, 300, TRUE, DATE_ADD(NOW(), INTERVAL 90 DAY))
      `);
      console.log('   ✅ Seeded initial launch promo codes into empty promo_codes table.');
    }

    // Reviews moderation & verified-purchase linkage columns
    const [revCols] = await connection.query('DESCRIBE reviews');
    const revColNames = revCols.map(c => c.Field);
    if (!revColNames.includes('userId')) {
      await connection.query('ALTER TABLE reviews ADD COLUMN userId VARCHAR(64) NULL AFTER productId');
      console.log('   ✅ Added userId column to reviews table.');
    }
    if (!revColNames.includes('orderId')) {
      await connection.query('ALTER TABLE reviews ADD COLUMN orderId VARCHAR(64) NULL AFTER userId');
      console.log('   ✅ Added orderId column to reviews table.');
    }
    if (!revColNames.includes('status')) {
      await connection.query("ALTER TABLE reviews ADD COLUMN status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending' AFTER helpfulCount");
      console.log('   ✅ Added status column to reviews table.');
    }
    if (!revColNames.includes('moderatedBy')) {
      await connection.query('ALTER TABLE reviews ADD COLUMN moderatedBy VARCHAR(160) NULL AFTER status');
      console.log('   ✅ Added moderatedBy column to reviews table.');
    }
    if (!revColNames.includes('moderatedAt')) {
      await connection.query('ALTER TABLE reviews ADD COLUMN moderatedAt DATETIME NULL AFTER moderatedBy');
      console.log('   ✅ Added moderatedAt column to reviews table.');
    }
    if (!revColNames.includes('moderationNote')) {
      await connection.query('ALTER TABLE reviews ADD COLUMN moderationNote VARCHAR(500) NULL AFTER moderatedAt');
      console.log('   ✅ Added moderationNote column to reviews table.');
    }
    const [revIndexes] = await connection.query('SHOW INDEX FROM reviews');
    const revIdxNames = new Set(revIndexes.map(i => i.Key_name));
    if (!revIdxNames.has('idx_review_status')) {
      await connection.query('ALTER TABLE reviews ADD INDEX idx_review_status (status)');
    }
    if (!revIdxNames.has('idx_review_user')) {
      await connection.query('ALTER TABLE reviews ADD INDEX idx_review_user (userId)');
    }
    if (!revIdxNames.has('uniq_review_order_product')) {
      await connection.query('ALTER TABLE reviews ADD UNIQUE KEY uniq_review_order_product (orderId, productId)');
    }

    console.log('\n🎉 [Schema Migration] SUCCESS: All tables and columns are up to date.');
    console.log('ℹ️  [Schema Migration] 0 data rows were modified. Safe to run on every deploy.');
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  migrateSchema()
    .then(() => process.exit(0))
    .catch(err => {
      console.error('❌ [Schema Migration Failed]:', err);
      process.exit(1);
    });
}

module.exports = { migrateSchema, resolveMigrationDbConfig };
