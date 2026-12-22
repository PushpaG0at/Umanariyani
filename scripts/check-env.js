/**
 * ==============================================================================
 * UMANARAYNI AYURVEDA — ENVIRONMENT VALIDATION UTILITY (npm run check:env)
 * ==============================================================================
 * Validates .env configuration against production readiness criteria without
 * starting the Express web server or connecting to live network services.
 * 
 * SECURITY MANDATE:
 * - NEVER prints or logs secret values, passwords, keys, or token contents.
 * - Prints ONLY variable NAMES and pass/fail status.
 * - Strictly limits length (>= 32 chars) checks to generated secrets
 *   (SESSION_SECRET, OTP_HMAC_SECRET, RESET_TOKEN_SECRET, HUMAN_VERIFY_SECRET).
 * - Third-party credentials (SMTP_PASS, TURNSTILE_SECRET_KEY, AWS_SECRET_ACCESS_KEY)
 *   are validated strictly for presence/non-emptiness, never arbitrary length.
 * - Placeholder check uses whole-word regex to avoid rejecting valid random hex strings.
 * ==============================================================================
 */

require('dotenv').config();

const REQUIRED_PROD_VARS = [
  'SESSION_SECRET',
  'DB_USER',
  'DB_NAME',
  'OTP_HMAC_SECRET',
  'RESET_TOKEN_SECRET',
  'HUMAN_VERIFY_SECRET',
  'TURNSTILE_SITE_KEY',
  'TURNSTILE_SECRET_KEY',
  'SMTP_EMAIL',
  'SMTP_PASS',
  'ADMIN_EMAIL',
  'ADMIN_ALERT_EMAIL',
  'S3_BACKUP_BUCKET',
  'AWS_REGION',
  'ALLOWED_ORIGINS'
];

// Generated secrets requiring high entropy (minimum 32 characters, no placeholders)
const GENERATED_SECRETS = [
  'SESSION_SECRET',
  'OTP_HMAC_SECRET',
  'RESET_TOKEN_SECRET',
  'HUMAN_VERIFY_SECRET'
];

// Whole-word regex to catch obvious boilerplate placeholders without rejecting valid random hex containing words like '2026'
const PLACEHOLDER_REGEX = /\b(example|replace|changeme|placeholder|secret|your_secret)\b/i;

function runEnvCheck() {
  console.log('================================================================');
  console.log('🔍 UMANARAYNI AYURVEDA — PRE-FLIGHT ENVIRONMENT AUDIT');
  console.log('================================================================');

  let hasErrors = false;
  let hasWarnings = false;

  const missingVars = [];
  const weakSecrets = [];
  const invalidOrigins = [];

  // 1. Presence check for required production variables
  for (const varName of REQUIRED_PROD_VARS) {
    const val = process.env[varName];
    if (!val || typeof val !== 'string' || val.trim().length === 0) {
      missingVars.push(varName);
      hasErrors = true;
    }
  }

  const parsedAdminEmails = (process.env.ADMIN_EMAIL || '')
    .split(',')
    .map(e => e.trim())
    .filter(e => e.includes('@'));
  if (!missingVars.includes('ADMIN_EMAIL') && parsedAdminEmails.length === 0) {
    missingVars.push('ADMIN_EMAIL (must contain at least one valid email address)');
    hasErrors = true;
  }

  // 2. Cryptographic strength check strictly for self-generated secrets
  for (const secretKey of GENERATED_SECRETS) {
    const val = process.env[secretKey];
    if (val && typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length < 32) {
        weakSecrets.push(`${secretKey}: Too short (minimum 32 characters required)`);
        hasErrors = true;
      } else if (PLACEHOLDER_REGEX.test(trimmed)) {
        weakSecrets.push(`${secretKey}: Contains predictable placeholder pattern`);
        hasErrors = true;
      }
    }
  }

  // 3. Allowed origins validation (production must not contain http:// or raw IP)
  const allowedOriginsRaw = process.env.ALLOWED_ORIGINS;
  if (allowedOriginsRaw) {
    const origins = allowedOriginsRaw.split(',').map(o => o.trim()).filter(Boolean);
    for (const origin of origins) {
      if (origin.startsWith('http://') && !origin.includes('localhost') && !origin.includes('127.0.0.1')) {
        invalidOrigins.push(`${origin} (Insecure HTTP not permitted in production)`);
        hasErrors = true;
      }
      if (/^https?:\/\/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(origin)) {
        invalidOrigins.push(`${origin} (Raw IP origin not permitted in production)`);
        hasErrors = true;
      }
    }
  }

  // Report results without exposing ANY secret values
  console.log('\n1. Required Production Variables Check:');
  for (const varName of REQUIRED_PROD_VARS) {
    const isPresent = Boolean(process.env[varName] && process.env[varName].trim().length > 0);
    if (isPresent) {
      console.log(`   ✅ ${varName}: PRESENT`);
    } else {
      console.log(`   ❌ ${varName}: MISSING`);
    }
  }

  console.log('\n2. Generated Secrets Strength Check (>= 32 chars & no placeholder words):');
  for (const secretKey of GENERATED_SECRETS) {
    const val = process.env[secretKey];
    if (!val || val.trim().length === 0) {
      console.log(`   ⚠️  ${secretKey}: NOT SET`);
    } else {
      const isWeak = weakSecrets.some(w => w.startsWith(secretKey));
      if (isWeak) {
        console.log(`   ❌ ${secretKey}: WEAK`);
      } else {
        console.log(`   ✅ ${secretKey}: STRONG`);
      }
    }
  }

  console.log('\n3. Third-Party Credentials Presence (Checked for non-empty only):');
  const thirdPartyKeys = ['SMTP_EMAIL', 'SMTP_PASS', 'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY'];
  for (const key of thirdPartyKeys) {
    const isPresent = Boolean(process.env[key] && process.env[key].trim().length > 0);
    console.log(`   ${isPresent ? '✅' : '❌'} ${key}: ${isPresent ? 'CONFIGURED' : 'NOT CONFIGURED'}`);
  }

  // 4. PhonePe gateway conditional validation (required ONLY when PHONEPE_ENABLED=true)
  console.log('\n4. Payment Gateway Readiness (Conditional on PHONEPE_ENABLED):');
  const rawPhonePeEnabled = (process.env.PHONEPE_ENABLED || '').trim().toLowerCase();
  const isPhonePeOn = ['true', '1', 'yes'].includes(rawPhonePeEnabled);
  const apiVersion = (process.env.PHONEPE_API_VERSION || 'v1').trim().toLowerCase();

  if (!['v1', 'v2'].includes(apiVersion)) {
    console.log(`   ❌ PHONEPE_API_VERSION invalid (must be v1 or v2).`);
    missingVars.push('PHONEPE_API_VERSION');
    hasErrors = true;
  } else if (!isPhonePeOn) {
    console.log(`   ℹ️  PHONEPE_ENABLED is false/disabled (api=${apiVersion}): PhonePe credentials optional (audit skipped).`);
  } else if (apiVersion === 'v2') {
    const v2Missing = [];
    for (const k of ['PHONEPE_CLIENT_ID', 'PHONEPE_CLIENT_SECRET', 'PHONEPE_CLIENT_VERSION']) {
      if (!process.env[k] || !process.env[k].trim()) {
        v2Missing.push(k);
      }
    }
    const hasWebhookSha = Boolean(
      process.env.PHONEPE_WEBHOOK_USERNAME && process.env.PHONEPE_WEBHOOK_USERNAME.trim() &&
      process.env.PHONEPE_WEBHOOK_PASSWORD && process.env.PHONEPE_WEBHOOK_PASSWORD.trim()
    );
    const hasWebhookHmac = Boolean(
      process.env.PHONEPE_WEBHOOK_HMAC_SECRET && process.env.PHONEPE_WEBHOOK_HMAC_SECRET.trim()
    );
    if (!hasWebhookSha && !hasWebhookHmac) {
      v2Missing.push('PHONEPE_WEBHOOK_USERNAME+PHONEPE_WEBHOOK_PASSWORD (or PHONEPE_WEBHOOK_HMAC_SECRET)');
    }

    if (v2Missing.length === 0) {
      console.log('   ✅ PHONEPE_ENABLED=true (api=v2): OAuth v2 & webhook credentials CONFIGURED.');
    } else {
      console.log(`   ❌ PHONEPE_ENABLED=true (api=v2) missing required variables: ${v2Missing.join(', ')}`);
      missingVars.push(...v2Missing);
      hasErrors = true;
    }
  } else {
    const hasV1 = Boolean(
      process.env.PHONEPE_MERCHANT_ID && process.env.PHONEPE_MERCHANT_ID.trim() &&
      process.env.PHONEPE_SALT_KEY && process.env.PHONEPE_SALT_KEY.trim() &&
      process.env.PHONEPE_SALT_INDEX && process.env.PHONEPE_SALT_INDEX.trim()
    );
    if (hasV1) {
      console.log('   ✅ PHONEPE_ENABLED=true (api=v1): Standard v1 credentials CONFIGURED.');
    } else {
      console.log('   ❌ PHONEPE_ENABLED=true (api=v1) but PhonePe v1 credentials are NOT CONFIGURED.');
      missingVars.push('PHONEPE_MERCHANT_ID/PHONEPE_SALT_KEY/PHONEPE_SALT_INDEX');
      hasErrors = true;
    }
  }

  // 5. Optional Migration DB Credentials (for separated least-privilege runtime DB user)
  console.log('\n5. Database Migration Credentials (Optional Override for npm run migrate):');
  const migrateDbUser = (process.env.MIGRATE_DB_USER || '').trim();
  const migrateDbPass = process.env.MIGRATE_DB_PASSWORD;
  if (!migrateDbUser) {
    console.log('   ℹ️  MIGRATE_DB_USER: NOT SET (npm run migrate will fall back to DB_USER / DB_PASSWORD).');
  } else {
    console.log('   ✅ MIGRATE_DB_USER: CONFIGURED (used by npm run migrate).');
    if (migrateDbPass === undefined || migrateDbPass === '') {
      console.log('   ⚠️  MIGRATE_DB_PASSWORD: EMPTY (set MIGRATE_DB_PASSWORD unless migration user uses socket/empty auth).');
      hasWarnings = true;
    } else {
      console.log('   ✅ MIGRATE_DB_PASSWORD: CONFIGURED.');
    }
  }

  // 6. Optional Backup DB Credentials (used by scripts/backup.js and cleanup pre-write backup guards)
  console.log('\n6. Database Backup Credentials (Optional Override for npm run backup):');
  const backupDbUser = (process.env.BACKUP_DB_USER || '').trim();
  const backupDbPass = process.env.BACKUP_DB_PASSWORD;
  if (!backupDbUser) {
    console.log('   ℹ️  BACKUP_DB_USER: NOT SET (npm run backup and cleanup guards will fall back to DB_USER / DB_PASSWORD).');
  } else {
    console.log('   ✅ BACKUP_DB_USER: CONFIGURED (used by scripts/backup.js and cleanup backup guards).');
    if (backupDbPass === undefined || backupDbPass === '') {
      console.log('   ⚠️  BACKUP_DB_PASSWORD: EMPTY (set BACKUP_DB_PASSWORD unless backup user uses socket/empty auth).');
      hasWarnings = true;
    } else {
      console.log('   ✅ BACKUP_DB_PASSWORD: CONFIGURED.');
    }
  }

  // 7. Optional Direct UPI Intent Configuration
  console.log('\n7. Direct UPI App Intent Configuration (Optional):');
  const upiVpa = (process.env.UPI_VPA || '').trim();
  const upiPayeeName = (process.env.UPI_PAYEE_NAME || '').trim();
  if (!upiVpa) {
    console.log('   ℹ️  UPI_VPA: NOT SET (optional; direct upi:// intent & Copy UPI ID remain hidden).');
  } else if (/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(upiVpa)) {
    console.log('   ✅ UPI_VPA: CONFIGURED (valid handle format).');
  } else {
    console.log('   ❌ UPI_VPA: INVALID FORMAT (must match handle@bank).');
    missingVars.push('UPI_VPA (invalid format)');
    hasErrors = true;
  }
  console.log(`   ${upiPayeeName ? '✅' : 'ℹ️ '} UPI_PAYEE_NAME: ${upiPayeeName ? 'CONFIGURED' : 'NOT SET (optional)'}`);

  // 8. Optional Product Share Feature Flag (default false until SSR share previews deploy)
  console.log('\n8. Storefront Share Feature Flag (Optional):');
  const rawShareEnabled = (process.env.SHARE_ENABLED || '').trim().toLowerCase();
  const isShareOn = ['true', '1', 'yes'].includes(rawShareEnabled);
  console.log(`   ℹ️  SHARE_ENABLED: ${isShareOn ? 'true (product & quick-view share controls visible)' : 'false (default; share controls hidden)'}`);

  console.log('\n================================================================');
  if (hasErrors) {
    console.error('❌ ENVIRONMENT AUDIT FAILED');
    if (missingVars.length > 0) {
      console.error(`   Missing variables (${missingVars.length}): ${missingVars.join(', ')}`);
    }
    if (weakSecrets.length > 0) {
      console.error(`   Weak secrets (${weakSecrets.length}):`);
      weakSecrets.forEach(w => console.error(`     - ${w}`));
    }
    if (invalidOrigins.length > 0) {
      console.error(`   Invalid origins (${invalidOrigins.length}):`);
      invalidOrigins.forEach(o => console.error(`     - ${o}`));
    }
    console.error('\nPlease update your .env file before deploying to production.');
    console.error('================================================================\n');
    process.exit(1);
  } else {
    console.log('✅ ENVIRONMENT AUDIT PASSED: All production variables are present and secure.');
    console.log('================================================================\n');
    process.exit(0);
  }
}

runEnvCheck();
