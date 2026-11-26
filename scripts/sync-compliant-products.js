/**
 * ==============================================================================
 * UMANARAYNI AYURVEDA — COMPLIANT COPY DATABASE SYNC UTILITY (PRODUCTS & HERBS)
 * ==============================================================================
 *
 * Syncs ASCI / Drugs & Magic Remedies compliant Ayurvedic personal-care copy from
 * data/products.json and data/herbs.json (plus fallback sanitization rules for
 * custom catalog rows) into live MySQL `products` and `herbs` tables.
 *
 * SAFETY GUARDS:
 * - DRY-RUN BY DEFAULT: Audits MySQL and displays every proposed diff without
 *   writing anything to the database.
 * - NEVER modifies live pricing (`price`, `mrp`, `discountPercent`), inventory
 *   (`stockCount`, `reservedStock`, `inStock`), media (`image`, `gallery`), or ratings.
 * - Requires BOTH `--execute` AND `--confirm="UPDATE_COMPLIANT_COPY"` to write.
 * - Automatically triggers `runBackup()` before executing any DB writes.
 * - Never prints secrets, passwords, or `.env` contents.
 * ==============================================================================
 */

require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { runBackup } = require('./backup');
const { harmonizeText } = require('./harmonize-db-products');

const PRODUCT_COPY_FIELDS = [
  'name',
  'subtitle',
  'tagline',
  'badge',
  'shortDescription',
  'description',
  'keyBenefits',
  'featuredIngredients',
  'ingredientsDetails',
  'howToUse',
  'usageSteps',
  'suitableFor',
  'certifications',
  'faqs'
];

const HERB_COPY_FIELDS = [
  'name',
  'tagline',
  'shortBenefit',
  'role',
  'benefits',
  'presentIn'
];

// Fallback compliant phrase sanitization for any custom/extra catalog rows not listed in JSON
const FALLBACK_COPY_RULES = [
  { pattern: /anti-bacterial pimple defense/gi, replacement: 'Clarifying Botanical Oil Control' },
  { pattern: /\banti-bacterial\b/gi, replacement: 'clarifying botanical' },
  { pattern: /acne-causing bacteria/gi, replacement: 'excess sebum and surface impurities' },
  { pattern: /pimple-causing excess sebum/gi, replacement: 'excess sebum' },
  { pattern: /\bpimple removal\b/gi, replacement: 'excess oil control and clearer-looking skin' },
  { pattern: /Does it help with pimples and acne spots\?/gi, replacement: 'Is it suitable for oily and blemish-prone skin?' },
  { pattern: /\bpimples and breakout prevention\b/gi, replacement: 'keeping oily, blemish-prone pores clean and balanced' },
  { pattern: /\bacne and pimples\b/gi, replacement: 'oily and blemish-prone skin' },
  { pattern: /\bacne-prone\b/gi, replacement: 'oily and combination' },
  { pattern: /\bpimples\b/gi, replacement: 'excess oil buildup' },
  { pattern: /\bacne redness\b/gi, replacement: 'surface skin redness feel' },
  { pattern: /\bpimple redness\b/gi, replacement: 'post-cleanse redness feel' },
  { pattern: /\bmicrobial inflammation\b/gi, replacement: 'excess oil and congested pores' },
  { pattern: /\bskin inflammation\b/gi, replacement: 'skin sensitivity' },
  { pattern: /\bcell healing\b/gi, replacement: 'skin conditioning' },
  { pattern: /\bsunburn\b/gi, replacement: 'sun-exposed skin' },
  { pattern: /post-shaving burns/gi, replacement: 'post-shaving warmth' },
  { pattern: /\bsoothes burns\b/gi, replacement: 'refreshes sun-exposed skin' },
  { pattern: /\bsun-damaged skin\b/gi, replacement: 'sun-exposed skin' },
  { pattern: /prevents premature graying/gi, replacement: 'supports natural dark sheen' },
  { pattern: /Dandruff Defender & Root Strengthener/gi, replacement: 'Scalp Clarifier & Root Strengthener' },
  { pattern: /Dandruff Defense & Root Anchor/gi, replacement: 'Scalp Clarifying & Root Care' },
  { pattern: /\bcontrols dandruff\b/gi, replacement: 'helps wash away loose surface flakes' },
  { pattern: /\bcontrol dandruff\b/gi, replacement: 'cleanse loose surface flakes' },
  { pattern: /soothes scalp itchiness/gi, replacement: 'comforts dry scalps' },
  { pattern: /reduces stress-induced shedding/gi, replacement: 'comforts the scalp during massage' },
  { pattern: /reduces hair fall triggered by stress & exhaustion/gi, replacement: 'supports comfortable scalp conditioning during massage' },
  { pattern: /reduces hair fall triggered by stress/gi, replacement: 'supports calm scalp comfort during massage' },
  { pattern: /reduce hair fall/gi, replacement: 'reduce brushing breakage' },
  { pattern: /stimulating dormant hair follicles/gi, replacement: 'conditioning the scalp and hair roots' },
  { pattern: /Revitalizes dormant and thinning hair patches/gi, replacement: 'Deeply conditions weak-looking strands for fuller appearance' },
  { pattern: /Blemish Clearing/gi, replacement: 'Complexion Clarifying' }
];

function sanitizeFallbackText(value) {
  if (typeof value !== 'string') return value;
  let result = harmonizeText(value);
  for (const rule of FALLBACK_COPY_RULES) {
    result = result.replace(rule.pattern, rule.replacement);
  }
  return result;
}

function sanitizeFallbackValue(val) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') return sanitizeFallbackText(val);
  if (Array.isArray(val)) return val.map(sanitizeFallbackValue);
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = sanitizeFallbackValue(v);
    }
    return out;
  }
  return val;
}

function canonicalizeJsonValue(val) {
  if (val === null || val === undefined || typeof val !== 'object') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map(canonicalizeJsonValue);
  }
  const sorted = {};
  for (const key of Object.keys(val).sort()) {
    sorted[key] = canonicalizeJsonValue(val[key]);
  }
  return sorted;
}

function normalizeForComparison(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        return JSON.stringify(canonicalizeJsonValue(JSON.parse(trimmed)));
      } catch {
        return val;
      }
    }
    return val;
  }
  if (typeof val === 'object') {
    return JSON.stringify(canonicalizeJsonValue(val));
  }
  return String(val);
}

function formatDbValue(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function loadJsonMap(relPath) {
  const fullPath = path.join(__dirname, '..', relPath);
  if (!fs.existsSync(fullPath)) return new Map();
  const rows = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  return new Map(rows.map(item => [item.id, item]));
}

function collectTableChanges(tableName, dbRows, canonicalMap, copyFields) {
  const changes = [];

  for (const row of dbRows) {
    const canonical = canonicalMap.get(row.id);
    const updates = {};

    for (const field of copyFields) {
      if (!(field in row)) continue;
      const currentRaw = row[field];
      const currentNorm = normalizeForComparison(currentRaw);

      let proposedVal;
      if (canonical && canonical[field] !== undefined) {
        proposedVal = sanitizeFallbackValue(canonical[field]);
      } else {
        if (currentRaw === null || currentRaw === undefined) continue;
        let parsed = currentRaw;
        if (typeof currentRaw === 'string' && (currentRaw.trim().startsWith('[') || currentRaw.trim().startsWith('{'))) {
          try {
            parsed = JSON.parse(currentRaw);
          } catch {
            parsed = currentRaw;
          }
        }
        proposedVal = sanitizeFallbackValue(parsed);
      }

      const proposedNorm = normalizeForComparison(proposedVal);
      if (currentNorm !== proposedNorm) {
        updates[field] = {
          original: formatDbValue(currentRaw) || '',
          proposed: formatDbValue(proposedVal)
        };
      }
    }

    if (Object.keys(updates).length > 0) {
      changes.push({ table: tableName, id: row.id, name: row.name, updates });
    }
  }

  return changes;
}

async function syncCompliantProducts() {
  const args = process.argv.slice(2);
  const isExecute = args.includes('--execute');
  const confirmArg = args.find(a => a.startsWith('--confirm='));
  const confirmVal = confirmArg ? confirmArg.split('=')[1].replace(/["']/g, '') : '';

  console.log('================================================================');
  console.log('🌿 UMANARAYNI AYURVEDA — COMPLIANT CATALOG COPY SYNC');
  console.log('================================================================');
  console.log(`Execution Mode: ${isExecute ? '⚠️  LIVE WRITE EXECUTION' : '🔍 DRY RUN (Default - No DB writes)'}`);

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
    const productMap = loadJsonMap(path.join('data', 'products.json'));
    const herbMap = loadJsonMap(path.join('data', 'herbs.json'));

    const [dbProducts] = await pool.query('SELECT * FROM `products`');
    let dbHerbs = [];
    try {
      const [hRows] = await pool.query('SELECT * FROM `herbs`');
      dbHerbs = hRows;
    } catch {
      console.log('ℹ️  Skipping `herbs` table (not present).');
    }

    const productChanges = collectTableChanges('products', dbProducts, productMap, PRODUCT_COPY_FIELDS);
    const herbChanges = collectTableChanges('herbs', dbHerbs, herbMap, HERB_COPY_FIELDS);
    const allChanges = [...productChanges, ...herbChanges];

    if (allChanges.length === 0) {
      console.log('\n✅ All live MySQL `products` and `herbs` rows already match compliant copy!');
      return;
    }

    console.log(`\n📋 Found ${allChanges.length} record(s) with non-compliant or out-of-sync copy:\n`);
    for (const item of allChanges) {
      console.log(`----------------------------------------------------------------`);
      console.log(`[${item.table}] ID: ${item.id} ("${item.name}")`);
      for (const [col, diff] of Object.entries(item.updates)) {
        const curSnap = diff.original.length > 100 ? diff.original.slice(0, 97) + '...' : diff.original;
        const propSnap = diff.proposed.length > 100 ? diff.proposed.slice(0, 97) + '...' : diff.proposed;
        console.log(`  🔹 Field [${col}]:`);
        console.log(`     Current:  ${curSnap}`);
        console.log(`     Proposed: ${propSnap}`);
      }
    }
    console.log(`----------------------------------------------------------------\n`);

    if (!isExecute) {
      console.log('ℹ️  DRY RUN COMPLETED. Zero rows modified.');
      console.log('To apply these updates safely (with automatic backup first), run:');
      console.log('  node scripts/sync-compliant-products.js --execute --confirm="UPDATE_COMPLIANT_COPY"\n');
      return;
    }

    if (confirmVal !== 'UPDATE_COMPLIANT_COPY') {
      console.error('❌ EXECUTION ABORTED: Missing or mismatched confirmation flag.');
      console.error('Required flag: --confirm="UPDATE_COMPLIANT_COPY"');
      process.exit(1);
    }

    console.log('🛡️  Running mandatory pre-update backup before writing to MySQL...');
    const backupRes = await runBackup();
    console.log(`✅ Backup created cleanly (${backupRes.filename || 'done'}).\n`);

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      let updatedCount = 0;
      for (const item of allChanges) {
        const setClauses = [];
        const params = [];
        for (const [col, diff] of Object.entries(item.updates)) {
          setClauses.push(`\`${col}\` = ?`);
          params.push(diff.proposed);
        }
        params.push(item.id);
        await conn.query(`UPDATE \`${item.table}\` SET ${setClauses.join(', ')} WHERE \`id\` = ?`, params);
        updatedCount++;
        console.log(`   ✅ Updated ${item.table}.${item.id} (${Object.keys(item.updates).length} field(s))`);
      }

      await conn.commit();
      console.log(`\n🎉 Successfully updated ${updatedCount} record(s) in MySQL.`);
    } catch (txErr) {
      await conn.rollback();
      console.error('❌ Transaction rolled back:', txErr.message);
      throw txErr;
    } finally {
      conn.release();
    }
  } catch (err) {
    console.error('❌ Sync failed:', err.message || err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  syncCompliantProducts();
}

module.exports = { syncCompliantProducts, sanitizeFallbackText, sanitizeFallbackValue, normalizeForComparison };
