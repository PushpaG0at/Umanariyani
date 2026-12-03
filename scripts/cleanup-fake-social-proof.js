/**
 * ==============================================================================
 * UMANARAYNI AYURVEDA — PRODUCTION FAKE SOCIAL PROOF CLEANUP UTILITY
 * ==============================================================================
 *
 * Removes seeded/fake reviews and resets stored fake product ratings/counts
 * and fake promotional badges/visitor counters back to genuine data-only values.
 *
 * SAFETY GUARDS:
 * 1. DRY-RUN BY DEFAULT: Lists all stored product ratings/counts, candidate
 *    seeded/fake reviews matching explicit printed criteria, and any protected
 *    real paid-order reviews without modifying a single database row.
 * 2. Requires BOTH `--execute` AND `--confirm="CLEANUP_FAKE_SOCIAL_PROOF"` to
 *    perform any database writes.
 * 3. Mandatory Backup FIRST: writes a pre-cleanup JSON snapshot AND invokes
 *    `runBackup()` before starting the transaction.
 * 4. Hard Real-Order Protection: reviews linked (`orderId`) to any real
 *    Paid (`paymentStatus = 'Paid'`) or Delivered (`orderStatus = 'Delivered'`)
 *    order are ALWAYS protected and never modified or deleted.
 * ==============================================================================
 */

require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { runBackup } = require('./backup');

const CONFIRM_PHRASE = 'CLEANUP_FAKE_SOCIAL_PROOF';

// Explicit, printed matching criteria for seeded / fake social proof
const SEED_REVIEW_IDS = [
  'rev_1', 'rev_2', 'rev_3', 'rev_4', 'rev_5', 'rev_6', 'rev_7'
];

const FAKE_REVIEWER_NAMES = [
  'Ananya Sharma',
  'Vikram Joshi',
  'Meera Nair',
  'Rohan Kapoor',
  'Pooja Verma',
  'Sanya Gupta',
  'Aditya Mehta',
  'Review Tester'
];

const FAKE_ACCOUNT_EMAILS = [
  'pushpendra@example.com',
  'jojo@gmail.com'
];

const FAKE_ACCOUNT_PATTERNS = [
  '%@example.com',
  '%@test.com',
  '%tester%',
  '%audit_test%'
];

const FAKE_SOCIAL_BADGES = [
  'Bestseller',
  "Amazon's Choice"
];

function isRealPaidOrDeliveredOrder(orderRow) {
  if (!orderRow || !orderRow.id) return false;
  const pStatus = String(orderRow.paymentStatus || '').toLowerCase();
  const oStatus = String(orderRow.orderStatus || '').toLowerCase();
  const isSettled = pStatus === 'paid' || oStatus === 'delivered';
  const isInvalid = ['cancelled', 'failed', 'expired'].includes(oStatus) ||
                    ['failed', 'refunded', 'refund required', 'refund pending', 'cancelled', 'expired'].includes(pStatus);
  return isSettled && !isInvalid;
}

function classifyReviewCandidate(rev, fakeUserIdSet, protectedOrderMap) {
  const matchedOrder = rev.orderId ? protectedOrderMap.get(String(rev.orderId)) : null;
  if (isRealPaidOrDeliveredOrder(matchedOrder)) {
    return {
      isCandidate: false,
      protectedRealOrder: true,
      reasons: [`Linked to settled order ${matchedOrder.id} (${matchedOrder.paymentStatus}/${matchedOrder.orderStatus})`]
    };
  }

  const reasons = [];
  if (SEED_REVIEW_IDS.includes(String(rev.id))) {
    reasons.push(`Seed review ID (${rev.id})`);
  }
  if (FAKE_REVIEWER_NAMES.some((n) => n.toLowerCase() === String(rev.author || '').trim().toLowerCase())) {
    reasons.push(`Seed/fake reviewer name ("${rev.author}")`);
  }
  if (rev.userId && fakeUserIdSet.has(String(rev.userId))) {
    reasons.push(`Fake/test account userId (${rev.userId})`);
  }

  return {
    isCandidate: reasons.length > 0,
    protectedRealOrder: false,
    reasons
  };
}

function printExplicitCriteria() {
  console.log('\n📋 EXPLICIT CLEANUP CRITERIA:');
  console.log(`   - Seed Review IDs:        [${SEED_REVIEW_IDS.join(', ')}]`);
  console.log(`   - Seed/Fake Authors:      [${FAKE_REVIEWER_NAMES.join(', ')}]`);
  console.log(`   - Seed/Fake User Emails:  [${FAKE_ACCOUNT_EMAILS.join(', ')}, ${FAKE_ACCOUNT_PATTERNS.join(', ')}]`);
  console.log(`   - Fake Product Badges:    [${FAKE_SOCIAL_BADGES.join(', ')}]`);
  console.log('   - Products Aggregate:     Recalculated strictly from surviving approved reviews (0.00 / 0 if none)');
  console.log('   - Protected Records:      ANY review with orderId matching a Paid or Delivered order is NEVER deleted.\n');
}

function assertValidBackupArtifact(backupRes, backupsDir) {
  if (!backupRes || typeof backupRes !== 'object' || backupRes.success === false || backupRes.error) {
    throw new Error('Mandatory SQL backup returned an invalid or unsuccessful result');
  }
  const resolvedPath = backupRes.filepath
    ? path.resolve(String(backupRes.filepath))
    : (backupRes.filename ? path.join(backupsDir, path.basename(String(backupRes.filename))) : '');
  if (!resolvedPath || !fs.existsSync(resolvedPath)) {
    throw new Error(`Mandatory SQL backup file does not exist on disk (${resolvedPath || 'empty path'})`);
  }
  const stat = fs.statSync(resolvedPath);
  if (!stat.isFile() || stat.size <= 0) {
    throw new Error(`Mandatory SQL backup file is empty or invalid (${resolvedPath})`);
  }
  return {
    sqlBackupFile: (backupRes.filename && String(backupRes.filename).trim()) || path.basename(resolvedPath),
    resolvedPath
  };
}

async function cleanupFakeSocialProof(options = {}) {
  const args = Array.isArray(options.argv) ? options.argv : process.argv.slice(2);
  const backupFn = typeof options.runBackupFn === 'function' ? options.runBackupFn : runBackup;
  const isExecute = args.includes('--execute');
  const confirmArg = args.find((a) => a.startsWith('--confirm='));
  const confirmVal = confirmArg ? confirmArg.slice('--confirm='.length).replace(/^["']|["']$/g, '') : '';

  console.log('======================================================================');
  console.log('🛡️  UMANARAYNI AYURVEDA — FAKE SOCIAL PROOF CLEANUP UTILITY');
  console.log('======================================================================');
  console.log(`Execution Mode: ${isExecute ? '⚠️  LIVE EXECUTION' : '🔍 DRY RUN (Default — Zero DB modifications)'}`);
  printExplicitCriteria();

  const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'umanarayani',
    waitForConnections: true,
    connectionLimit: 5
  });

  try {
    // 1. Inspect stored product ratings & counts
    const [products] = await pool.query(
      'SELECT id, name, rating, ratingCount, badge FROM products ORDER BY id ASC'
    );

    // 2. Inspect fake/test user accounts (to correlate userId matches cleanly)
    const [fakeUsers] = await pool.query(`
      SELECT id, name, email FROM users
      WHERE LOWER(email) IN (?)
         OR LOWER(email) LIKE ?
         OR LOWER(email) LIKE ?
         OR LOWER(email) LIKE ?
         OR LOWER(email) LIKE ?
         OR id IN ('usr_pushpendra', 'usr_1793127713717')
    `, [FAKE_ACCOUNT_EMAILS, ...FAKE_ACCOUNT_PATTERNS]);
    const fakeUserIdSet = new Set(fakeUsers.map((u) => String(u.id)));

    // 3. Inspect all reviews and any linked orders
    const [reviews] = await pool.query('SELECT * FROM reviews ORDER BY created_at ASC');
    const orderIds = Array.from(new Set(reviews.map((r) => r.orderId).filter(Boolean)));
    const orderMap = new Map();
    if (orderIds.length > 0) {
      const [orderRows] = await pool.query(
        'SELECT id, userId, customerEmail, paymentStatus, orderStatus FROM orders WHERE id IN (?)',
        [orderIds]
      );
      for (const ord of orderRows) {
        orderMap.set(String(ord.id), ord);
      }
    }

    const candidates = [];
    const protectedRealReviews = [];
    const untouchedOtherReviews = [];

    for (const r of reviews) {
      const verdict = classifyReviewCandidate(r, fakeUserIdSet, orderMap);
      if (verdict.isCandidate) {
        candidates.push({ review: r, reasons: verdict.reasons });
      } else if (verdict.protectedRealOrder) {
        protectedRealReviews.push({ review: r, reasons: verdict.reasons });
      } else {
        untouchedOtherReviews.push({ review: r });
      }
    }

    const candidateIdSet = new Set(candidates.map((c) => c.review.id));
    const [siteStatRows] = await pool.query(
      "SELECT stat_key, stat_value FROM site_stats WHERE stat_key = 'total_visitors'"
    );
    const currentVisitorStat = siteStatRows[0] ? Number(siteStatRows[0].stat_value) : 0;

    // 4. Print each product's current stored rating/ratingCount vs surviving approved reviews
    console.log('📦 STORED PRODUCT RATINGS & COUNTS:');
    for (const p of products) {
      const survivingApproved = reviews.filter((r) =>
        r.productId === p.id &&
        !candidateIdSet.has(r.id) &&
        String(r.status || 'pending').toLowerCase() === 'approved'
      );
      const nextCount = survivingApproved.length;
      const nextRating = nextCount > 0
        ? (survivingApproved.reduce((s, r) => s + Number(r.rating || 0), 0) / nextCount).toFixed(2)
        : '0.00';
      const badgeReset = FAKE_SOCIAL_BADGES.includes(p.badge) ? ` | badge "${p.badge}" -> ""` : '';
      console.log(
        `   • ${p.id} ("${p.name}"): stored rating=${p.rating}, ratingCount=${p.ratingCount}` +
        ` -> reset/derived: rating=${nextRating}, ratingCount=${nextCount}${badgeReset}`
      );
    }

    // 5. List seeded/fake candidate reviews & protected reviews
    console.log(`\n⭐ SEEDED / FAKE REVIEW CANDIDATES TO DELETE (${candidates.length}):`);
    if (candidates.length === 0) {
      console.log('   (None found)');
    } else {
      for (const item of candidates) {
        const r = item.review;
        console.log(
          `   • [${r.id}] product=${r.productId} | author="${r.author}" | rating=${r.rating} | ` +
          `orderId=${r.orderId || 'NULL'} | status=${r.status || 'N/A'} | matched: ${item.reasons.join('; ')}`
        );
      }
    }

    console.log(`\n🔒 PROTECTED REAL PAID-ORDER REVIEWS (${protectedRealReviews.length} — NEVER TOUCHED):`);
    if (protectedRealReviews.length === 0) {
      console.log('   (None found)');
    } else {
      for (const item of protectedRealReviews) {
        const r = item.review;
        console.log(
          `   • [${r.id}] product=${r.productId} | author="${r.author}" | orderId=${r.orderId} | ${item.reasons.join('; ')}`
        );
      }
    }

    if (untouchedOtherReviews.length > 0) {
      console.log(`\nℹ️  OTHER UNMATCHED REVIEWS (${untouchedOtherReviews.length} — NOT deleted by seed criteria):`);
      for (const item of untouchedOtherReviews) {
        const r = item.review;
        console.log(`   • [${r.id}] product=${r.productId} | author="${r.author}" | orderId=${r.orderId || 'NULL'} | status=${r.status || 'N/A'}`);
      }
    }

    console.log(`\n📊 SITE_STATS ('total_visitors'): current=${currentVisitorStat} -> reset target=0\n`);

    // 6. DRY-RUN EXIT
    if (!isExecute) {
      console.log('----------------------------------------------------------------------');
      console.log('✅ DRY RUN COMPLETE: 0 database rows modified.');
      console.log('To apply these changes safely (with backup first), run:');
      console.log(`  node scripts/cleanup-fake-social-proof.js --execute --confirm="${CONFIRM_PHRASE}"`);
      console.log('----------------------------------------------------------------------\n');
      return {
        executed: false,
        candidateReviewCount: candidates.length,
        protectedRealOrderCount: protectedRealReviews.length,
        productCount: products.length
      };
    }

    // 7. CONFIRMATION GUARD
    if (confirmVal !== CONFIRM_PHRASE) {
      console.error('🚫 EXECUTION ABORTED: Invalid or missing confirmation phrase.');
      console.error(`   Expected: --confirm="${CONFIRM_PHRASE}"`);
      console.error(`   Received: "${confirmVal}"`);
      process.exit(1);
    }

    // 8. MANDATORY BACKUP BEFORE MUTATING (FAIL-CLOSED)
    console.log('📦 SAFETY GUARD: Taking database & JSON snapshot backup BEFORE executing cleanup...');
    const backupsDir = path.join(__dirname, '..', 'backups');
    if (!fs.existsSync(backupsDir)) {
      fs.mkdirSync(backupsDir, { recursive: true });
    }
    const snapshotFile = path.join(backupsDir, `social-proof-precleanup-${Date.now()}.json`);
    fs.writeFileSync(snapshotFile, JSON.stringify({
      capturedAt: new Date().toISOString(),
      products,
      reviews,
      fakeUsers: fakeUsers.map((u) => ({ id: u.id, name: u.name, email: u.email })),
      siteStats: siteStatRows
    }, null, 2));
    if (!fs.existsSync(snapshotFile) || fs.statSync(snapshotFile).size <= 0) {
      throw new Error('EXECUTION ABORTED: Pre-cleanup JSON snapshot failed to write.');
    }
    console.log(`✅ JSON pre-cleanup snapshot written: ${path.basename(snapshotFile)}`);

    let sqlBackupFile = null;
    try {
      const backupRes = await backupFn();
      const verifiedBackup = assertValidBackupArtifact(backupRes, backupsDir);
      sqlBackupFile = verifiedBackup.sqlBackupFile;
      console.log(`✅ Full SQL database backup completed: ${sqlBackupFile}`);
    } catch (backupErr) {
      console.error('🚫 EXECUTION ABORTED: Mandatory SQL backup failed before cleanup:', backupErr.message);
      throw backupErr;
    }

    // Ensure moderation/orderId columns exist if cleanup is executed before app restart
    const [revCols] = await pool.query('DESCRIBE reviews');
    const revColSet = new Set(revCols.map((c) => c.Field));
    if (!revColSet.has('userId')) {
      await pool.query('ALTER TABLE reviews ADD COLUMN userId VARCHAR(64) NULL AFTER productId');
    }
    if (!revColSet.has('orderId')) {
      await pool.query('ALTER TABLE reviews ADD COLUMN orderId VARCHAR(64) NULL AFTER userId');
    }
    if (!revColSet.has('status')) {
      await pool.query("ALTER TABLE reviews ADD COLUMN status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending' AFTER helpfulCount");
    }

    // 9. ATOMIC CLEANUP TRANSACTION
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      // Double-check candidate IDs inside transaction & exclude any review linked to Paid/Delivered order
      let deletedReviews = 0;
      const safeDeleteIds = candidates.map((c) => c.review.id);
      if (safeDeleteIds.length > 0) {
        const [delRes] = await conn.query(`
          DELETE FROM reviews
          WHERE id IN (?)
            AND (
              orderId IS NULL
              OR NOT EXISTS (
                SELECT 1 FROM orders o
                WHERE o.id = reviews.orderId
                  AND (LOWER(COALESCE(o.paymentStatus, '')) = 'paid' OR LOWER(COALESCE(o.orderStatus, '')) = 'delivered')
                  AND LOWER(COALESCE(o.orderStatus, '')) NOT IN ('cancelled', 'failed', 'expired')
                  AND LOWER(COALESCE(o.paymentStatus, '')) NOT IN ('failed', 'refunded', 'refund required', 'refund pending', 'cancelled', 'expired')
              )
            )
        `, [safeDeleteIds]);
        deletedReviews = delRes.affectedRows;
      }

      // Clear fake social-proof badges
      const [badgeRes] = await conn.query(
        'UPDATE products SET badge = ? WHERE badge IN (?)',
        ['', FAKE_SOCIAL_BADGES]
      );

      // Reset products.rating and products.ratingCount strictly from surviving approved reviews (0 if none)
      const [allProdIds] = await conn.query('SELECT id FROM products');
      for (const p of allProdIds) {
        const [agg] = await conn.query(
          "SELECT COUNT(*) AS cnt, COALESCE(ROUND(AVG(rating), 2), 0) AS avgRating FROM reviews WHERE productId = ? AND status = 'approved' AND verifiedPurchase = TRUE AND orderId IS NOT NULL",
          [p.id]
        );
        const cnt = Number(agg[0]?.cnt || 0);
        const avg = cnt > 0 ? Number(Number(agg[0].avgRating).toFixed(2)) : 0;
        await conn.query('UPDATE products SET rating = ?, ratingCount = ? WHERE id = ?', [avg, cnt, p.id]);
      }

      // Reset seeded visitor counter
      await conn.query(
        "UPDATE site_stats SET stat_value = 0 WHERE stat_key = 'total_visitors'"
      );

      // Write audit log if admin_audit_logs table exists
      try {
        await conn.query(`
          INSERT INTO admin_audit_logs (admin_id, admin_email, action, resource_type, resource_id, details)
          VALUES (NULL, 'cli-cleanup-script', 'CLEANUP_FAKE_SOCIAL_PROOF', 'system', 'social_proof', ?)
        `, [JSON.stringify({
          deletedReviews,
          clearedBadges: badgeRes.affectedRows,
          snapshotFile: path.basename(snapshotFile),
          sqlBackupFile
        })]);
      } catch (_) {}

      await conn.commit();

      console.log('\n🎉 PRODUCTION SOCIAL PROOF CLEANUP COMPLETED:');
      console.log(`   - Seeded/fake reviews deleted:   ${deletedReviews}`);
      console.log(`   - Fake badges cleared:           ${badgeRes.affectedRows}`);
      console.log(`   - Products aggregates reset:     ${allProdIds.length}`);
      console.log(`   - Protected real-order reviews:  ${protectedRealReviews.length} preserved untouched\n`);

      return {
        executed: true,
        deletedReviews,
        clearedBadges: badgeRes.affectedRows,
        productsReset: allProdIds.length,
        protectedRealOrderCount: protectedRealReviews.length,
        snapshotFile
      };
    } catch (txErr) {
      await conn.rollback();
      throw txErr;
    } finally {
      conn.release();
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  cleanupFakeSocialProof()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('❌ Cleanup utility failed:', err);
      process.exit(1);
    });
}

module.exports = {
  cleanupFakeSocialProof,
  assertValidBackupArtifact,
  classifyReviewCandidate,
  isRealPaidOrDeliveredOrder,
  SEED_REVIEW_IDS,
  FAKE_REVIEWER_NAMES,
  FAKE_ACCOUNT_EMAILS,
  CONFIRM_PHRASE
};
