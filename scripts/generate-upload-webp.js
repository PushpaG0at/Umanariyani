/**
 * UMANARAYNI AYURVEDA — SAFE EXISTING UPLOADS WEBP BACKFILL SCRIPT
 * Non-destructively generates -400w.webp and -800w.webp variants for existing
 * images in public/uploads/ and data/uploads/ without modifying or overwriting originals.
 *
 * Usage:
 *   node scripts/generate-upload-webp.js --dry-run
 *   node scripts/generate-upload-webp.js
 *   node scripts/generate-upload-webp.js --dir=/custom/uploads --overwrite
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  isEligibleRasterImage,
  getVariantPaths,
  generateWebpVariantsBatch
} = require('../services/webpGenerator');

const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { dryRun: false, overwrite: false, dirs: [] };
  for (const arg of argv) {
    if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--overwrite') args.overwrite = true;
    else if (arg.startsWith('--dir=')) {
      const rawDir = arg.slice(6).trim();
      if (rawDir) args.dirs.push(path.resolve(ROOT_DIR, rawDir));
    }
  }
  if (args.dirs.length === 0) {
    args.dirs = [
      path.join(ROOT_DIR, 'public', 'uploads'),
      path.join(ROOT_DIR, 'data', 'uploads')
    ];
  }
  return args;
}

function collectFilesRecursive(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(full));
    } else if (entry.isFile() && isEligibleRasterImage(full)) {
      results.push(full);
    }
  }
  return results;
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  console.log('================================================================');
  console.log('UMANARAYNI AYURVEDA — UPLOAD WEBP VARIANT BACKFILL');
  console.log(`Mode: ${args.dryRun ? 'DRY RUN (no files written)' : 'EXECUTE'}${args.overwrite ? ' (overwrite existing variants)' : ''}`);
  console.log('Originals: NEVER modified or overwritten.');
  console.log('================================================================\n');

  const candidateFiles = [];
  for (const dir of args.dirs) {
    if (!fs.existsSync(dir)) {
      console.log(`[Skip] Directory does not exist: ${dir}`);
      continue;
    }
    const found = collectFilesRecursive(dir);
    console.log(`[Scan] ${dir}: ${found.length} eligible raster image(s)`);
    candidateFiles.push(...found);
  }

  if (candidateFiles.length === 0) {
    console.log('\nNo eligible PNG/JPG/JPEG images found in target upload directories.');
    return;
  }

  const res = await generateWebpVariantsBatch(candidateFiles, {
    overwrite: args.overwrite,
    dryRun: args.dryRun
  });

  if (args.dryRun) {
    console.log(`\n[Dry Run] Would generate variants for ${res.processed} image(s):`);
    for (const j of res.jobs || []) {
      const names = j.targets.map((t) => path.basename(t.outPath)).join(', ');
      console.log(`  - ${path.relative(ROOT_DIR, j.srcPath)} -> ${names}`);
    }
    return;
  }

  if (res.encoder === 'none') {
    console.error(`\n[Warning] ${res.warning}`);
    console.error('Install `webp` (`sudo apt-get install webp` / cwebp), `ffmpeg`, `sharp`, or Chrome/Chromium on the host and re-run.');
    process.exitCode = 1;
    return;
  }

  console.log(`\nCompleted using encoder "${res.encoder}":`);
  console.log(`  Processed originals: ${res.processed}`);
  console.log(`  Created WebP files:  ${res.variantsCreated || 0}`);
  for (const j of res.jobs || []) {
    const details = j.targets.map((t) => {
      const kb = Math.round(fs.statSync(t.outPath).size / 1024);
      return `${path.basename(t.outPath)} (${kb}KB)`;
    }).join(' | ');
    console.log(`  [OK] ${path.relative(ROOT_DIR, j.srcPath)} -> ${details}`);
  }
}

run().catch((err) => {
  console.error('Upload WebP backfill failed:', err);
  process.exit(1);
});
