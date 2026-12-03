/**
 * UMANARAYNI AYURVEDA — Least-Privilege MySQL Roles & Backup User Verification
 *
 * 1. Verifies BACKUP_DB_USER / BACKUP_DB_PASSWORD resolution & fallback in scripts/backup.js.
 * 2. Verifies mysqldump uses --no-tablespaces, omits --routines, uses spawn arg arrays + MYSQL_PWD,
 *    and that cleanup/sync backup guards invoke runBackup() from scripts/backup.js.
 * 3. Against local MySQL (if the configured runner user can CREATE DATABASE / CREATE USER / GRANT):
 *    Creates an isolated scratch DB and four temporary least-privilege users (migration, runtime,
 *    backup, restore), tests permitted AND denied operations (including live runBackup() and mysql
 *    restore), and cleans up every temporary user/DB/file in `finally`. Never alters existing grants.
 *    Skips live grant tests cleanly if the runner MySQL user lacks CREATE USER / GRANT OPTION.
 */

require('dotenv').config();
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const mysql = require('mysql2/promise');

const { resolveBackupDbConfig, runBackup } = require('./backup');

const ROOT_DIR = path.resolve(__dirname, '..');

function randomSuffix() {
  return crypto.randomBytes(4).toString('hex');
}

function randomTestPassword() {
  return `Up#${crypto.randomBytes(16).toString('hex')}9z!`;
}

async function assertDenied(fn, label) {
  let failed = false;
  try {
    await fn();
  } catch (err) {
    failed = true;
    const msg = String(err.message || '');
    assert(
      /denied|command denied|Access denied|ER_TABLEACCESS_DENIED_ERROR|ER_DBACCESS_DENIED_ERROR|ER_SPECIFIC_ACCESS_DENIED_ERROR|ER_COLUMNACCESS_DENIED_ERROR/i.test(msg),
      `Expected MySQL privilege error for [${label}], got: ${msg}`
    );
  }
  assert(failed, `Security violation: [${label}] succeeded but MUST be denied!`);
}

function runMysqlFileImport({ host, port, user, password, database, sqlFilePath }) {
  const sqlContent = fs.readFileSync(sqlFilePath);
  const env = { ...process.env };
  if (password) env.MYSQL_PWD = password;
  else delete env.MYSQL_PWD;

  return spawnSync('mysql', ['-h', String(host), '-P', String(port), '-u', user, database], {
    input: sqlContent,
    env,
    encoding: 'utf8',
    timeout: 30000
  });
}

async function runPrivilegeTests() {
  console.log('\n=== LEAST-PRIVILEGE MYSQL ROLE & BACKUP VERIFICATION ===\n');

  // 1. Unit checks: BACKUP_DB_USER resolution, fallback, and safe flags
  console.log('1) Verifying resolveBackupDbConfig() and safe backup script wiring...');
  const fallbackCfg = resolveBackupDbConfig({
    DB_HOST: '127.0.0.1',
    DB_PORT: '3306',
    DB_USER: 'app_user',
    DB_PASSWORD: 'app_secret_placeholder',
    DB_NAME: 'umanarayani'
  });
  assert.strictEqual(fallbackCfg.user, 'app_user');
  assert.strictEqual(fallbackCfg.password, 'app_secret_placeholder');

  const overrideCfg = resolveBackupDbConfig({
    DB_HOST: '127.0.0.1',
    DB_PORT: '3307',
    DB_USER: 'app_user',
    DB_PASSWORD: 'app_secret_placeholder',
    BACKUP_DB_USER: 'umanarayani_backup',
    BACKUP_DB_PASSWORD: 'backup_secret_placeholder',
    DB_NAME: 'umanarayani'
  });
  assert.strictEqual(overrideCfg.user, 'umanarayani_backup');
  assert.strictEqual(overrideCfg.password, 'backup_secret_placeholder');
  assert.strictEqual(overrideCfg.port, 3307);

  const customUserEmptyPassCfg = resolveBackupDbConfig({
    DB_USER: 'app_user',
    DB_PASSWORD: 'app_secret_placeholder',
    BACKUP_DB_USER: 'socket_backup_user'
  });
  assert.strictEqual(customUserEmptyPassCfg.user, 'socket_backup_user');
  assert.strictEqual(customUserEmptyPassCfg.password, '');

  const backupSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'backup.js'), 'utf8');
  assert(backupSrc.includes("'--no-tablespaces'"), 'backup.js must pass --no-tablespaces');
  assert(!backupSrc.includes("'--routines'"), 'backup.js must omit --routines');
  assert(!backupSrc.includes('-p"${dbPass}"'), 'backup.js must not interpolate passwords on shell CLI');
  assert(backupSrc.includes('MYSQL_PWD'), 'backup.js must pass password via MYSQL_PWD');

  for (const guardFile of [
    'cleanup-fake-social-proof.js',
    'cleanup-test-data.js',
    'harmonize-db-products.js',
    'sync-compliant-products.js'
  ]) {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'scripts', guardFile), 'utf8');
    assert(src.includes("require('./backup')"), `${guardFile} must share ./backup guard`);
    assert(!src.includes('mysqldump'), `${guardFile} must not duplicate mysqldump shell commands`);
  }
  console.log('   [PASS] Credential resolution, --no-tablespaces, no --routines, and cleanup guard delegation.');

  // Check docs & env files contain all 4 documented roles
  const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
  assert(envExample.includes('BACKUP_DB_USER='), '.env.example must document BACKUP_DB_USER');
  assert(envExample.includes('BACKUP_DB_PASSWORD='), '.env.example must document BACKUP_DB_PASSWORD');
  const checkEnvSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'check-env.js'), 'utf8');
  assert(checkEnvSrc.includes('BACKUP_DB_USER'), 'check-env.js must inspect BACKUP_DB_USER');
  const privDoc = fs.readFileSync(path.join(ROOT_DIR, 'docs', 'DATABASE_PRIVILEGES.md'), 'utf8');
  for (const needle of ['umanarayani_app', 'umanarayani_migrator', 'umanarayani_backup', 'umanarayani_restore', '--no-tablespaces']) {
    assert(privDoc.includes(needle), `docs/DATABASE_PRIVILEGES.md missing '${needle}'`);
  }
  console.log('   [PASS] Documentation and env checks verified.');

  // 2. Live MySQL least-privilege grant tests on an isolated scratch DB
  const host = process.env.DB_HOST || 'localhost';
  const port = process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306;
  const adminUser = process.env.DB_USER || 'root';
  const adminPassword = process.env.DB_PASSWORD || '';

  let adminConn = null;
  try {
    adminConn = await mysql.createConnection({ host, port, user: adminUser, password: adminPassword });
  } catch (connErr) {
    console.log(`   [SKIP] Live MySQL unavailable (${connErr.code || connErr.message}); skipping live grant checks.`);
    return;
  }

  const suffix = randomSuffix();
  const scratchDb = `um_priv_test_${suffix}`;
  const users = {
    runtime: `um_rt_${suffix}`,
    migrate: `um_mg_${suffix}`,
    backup: `um_bk_${suffix}`,
    restore: `um_rs_${suffix}`
  };
  const testPass = randomTestPassword();
  const savedEnv = {
    DB_HOST: process.env.DB_HOST,
    DB_PORT: process.env.DB_PORT,
    DB_NAME: process.env.DB_NAME,
    DB_USER: process.env.DB_USER,
    DB_PASSWORD: process.env.DB_PASSWORD,
    BACKUP_DB_USER: process.env.BACKUP_DB_USER,
    BACKUP_DB_PASSWORD: process.env.BACKUP_DB_PASSWORD,
    S3_BACKUP_BUCKET: process.env.S3_BACKUP_BUCKET,
    NOTIFY_BACKUP_SUCCESS: process.env.NOTIFY_BACKUP_SUCCESS
  };
  const createdBackupFiles = [];

  try {
    // Probe whether adminConn holds CREATE USER + GRANT privileges without touching any real DB/user
    const probeUser = `um_probe_${suffix}`;
    try {
      await adminConn.query(`CREATE DATABASE \`${scratchDb}\``);
      await adminConn.query(`CREATE USER '${probeUser}'@'localhost' IDENTIFIED BY ?`, [testPass]);
      await adminConn.query(`GRANT SELECT ON \`${scratchDb}\`.* TO '${probeUser}'@'localhost'`);
      await adminConn.query(`DROP USER IF EXISTS '${probeUser}'@'localhost'`);
    } catch (privErr) {
      await adminConn.query(`DROP USER IF EXISTS '${probeUser}'@'localhost'`).catch(() => {});
      await adminConn.query(`DROP DATABASE IF EXISTS \`${scratchDb}\``).catch(() => {});
      console.log(`   [SKIP] Runner MySQL account lacks CREATE DATABASE / CREATE USER / GRANT privileges (${privErr.code || privErr.message}).`);
      return;
    }

    console.log(`\n2) Testing minimal MySQL GRANT roles in isolated scratch database '${scratchDb}'...`);

    for (const u of Object.values(users)) {
      await adminConn.query(`CREATE USER '${u}'@'localhost' IDENTIFIED BY ?`, [testPass]);
    }

    await adminConn.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${scratchDb}\`.* TO '${users.runtime}'@'localhost'`);
    await adminConn.query(`GRANT SELECT, INSERT, CREATE, ALTER, INDEX, REFERENCES ON \`${scratchDb}\`.* TO '${users.migrate}'@'localhost'`);
    await adminConn.query(`GRANT SELECT, LOCK TABLES, SHOW VIEW, TRIGGER ON \`${scratchDb}\`.* TO '${users.backup}'@'localhost'`);
    await adminConn.query(`GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, LOCK TABLES, TRIGGER ON \`${scratchDb}\`.* TO '${users.restore}'@'localhost'`);
    await adminConn.query('FLUSH PRIVILEGES');

    // A) Test Migration user
    const migConn = await mysql.createConnection({ host, port, user: users.migrate, password: testPass, database: scratchDb });
    try {
      await migConn.query(`
        CREATE TABLE items (
          id INT AUTO_INCREMENT PRIMARY KEY,
          name VARCHAR(120) NOT NULL,
          price DECIMAL(10, 2) NOT NULL,
          INDEX idx_items_name (name)
        ) ENGINE=InnoDB
      `);
      await migConn.query(`
        CREATE TABLE item_notes (
          id INT AUTO_INCREMENT PRIMARY KEY,
          item_id INT NOT NULL,
          note VARCHAR(255) NULL,
          CONSTRAINT fk_item_notes_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
        ) ENGINE=InnoDB
      `);
      await migConn.query(`ALTER TABLE items ADD COLUMN sku VARCHAR(40) NULL`);
      await migConn.query(`INSERT IGNORE INTO items (id, name, price, sku) VALUES (1, 'Pure Aloe', 399.00, 'ALOE1')`);
      const [rows] = await migConn.query('SELECT COUNT(*) AS cnt FROM items');
      assert.strictEqual(rows[0].cnt, 1);
      await assertDenied(() => migConn.query('DROP TABLE item_notes'), 'migration user DROP TABLE');
    } finally {
      await migConn.end();
    }
    console.log('   [PASS] Migration user: CREATE/ALTER/INDEX/REFERENCES/SELECT/INSERT allowed; DROP denied.');

    // B) Test Runtime user
    const rtConn = await mysql.createConnection({ host, port, user: users.runtime, password: testPass, database: scratchDb });
    try {
      await rtConn.query(`INSERT INTO items (name, price, sku) VALUES ('Bhringraj Oil', 649.00, 'HAIR1')`);
      await rtConn.query(`UPDATE items SET price = 629.00 WHERE sku = 'HAIR1'`);
      const [rtRows] = await rtConn.query('SELECT name, price FROM items ORDER BY id ASC');
      assert.strictEqual(rtRows.length, 2);
      await rtConn.query(`DELETE FROM items WHERE sku = 'HAIR1'`);

      await assertDenied(() => rtConn.query('CREATE TABLE rogue_tbl (id INT)'), 'runtime user CREATE TABLE');
      await assertDenied(() => rtConn.query('ALTER TABLE items ADD COLUMN extra VARCHAR(20)'), 'runtime user ALTER TABLE');
      await assertDenied(() => rtConn.query('DROP TABLE item_notes'), 'runtime user DROP TABLE');
    } finally {
      await rtConn.end();
    }
    console.log('   [PASS] Runtime user: SELECT/INSERT/UPDATE/DELETE allowed; CREATE/ALTER/DROP denied.');

    // C) Test Backup user (via real runBackup() using BACKUP_DB_USER + --no-tablespaces, no --routines)
    const bkConn = await mysql.createConnection({ host, port, user: users.backup, password: testPass, database: scratchDb });
    try {
      const [bkRows] = await bkConn.query('SELECT COUNT(*) AS cnt FROM items');
      assert.strictEqual(bkRows[0].cnt, 1);
      await assertDenied(() => bkConn.query(`INSERT INTO items (name, price) VALUES ('Hack', 1)`), 'backup user INSERT');
      await assertDenied(() => bkConn.query(`DELETE FROM items WHERE id = 1`), 'backup user DELETE');
      await assertDenied(() => bkConn.query(`CREATE TABLE rogue_bk (id INT)`), 'backup user CREATE TABLE');
    } finally {
      await bkConn.end();
    }

    const mysqldumpProbe = spawnSync('mysqldump', ['--version'], { encoding: 'utf8' });
    const mysqlCliProbe = spawnSync('mysql', ['--version'], { encoding: 'utf8' });
    if (mysqldumpProbe.error || mysqldumpProbe.status !== 0 || mysqlCliProbe.error || mysqlCliProbe.status !== 0) {
      console.log('   [SKIP] mysqldump/mysql CLI not found on PATH; skipping live CLI dump & restore test.');
    } else {
      process.env.DB_HOST = host;
      process.env.DB_PORT = String(port);
      process.env.DB_NAME = scratchDb;
      process.env.DB_USER = users.runtime; // Intentionally low-priv to confirm BACKUP_DB_USER is used cleanly
      process.env.DB_PASSWORD = testPass;
      process.env.BACKUP_DB_USER = users.backup;
      process.env.BACKUP_DB_PASSWORD = testPass;
      delete process.env.S3_BACKUP_BUCKET;
      delete process.env.NOTIFY_BACKUP_SUCCESS;

      const backupRes = await runBackup();
      assert(backupRes && backupRes.filepath && fs.existsSync(backupRes.filepath), 'runBackup() must write dump file');
      createdBackupFiles.push(backupRes.filepath);
      const sqlDump = fs.readFileSync(backupRes.filepath, 'utf8');
      assert(sqlDump.includes('CREATE TABLE `items`'), 'SQL dump must include items schema');
      assert(sqlDump.includes('Pure Aloe'), 'SQL dump must include items row data');
      console.log('   [PASS] Backup user: live runBackup() with BACKUP_DB_USER (--no-tablespaces, no --routines) succeeded; writes denied.');

      // D) Test Restore user: drop scratch table as restore user and restore full dump using restore user!
      const rsConn = await mysql.createConnection({ host, port, user: users.restore, password: testPass, database: scratchDb });
      try {
        await rsConn.query('DROP TABLE IF EXISTS item_notes');
        await rsConn.query('DROP TABLE IF EXISTS items');
      } finally {
        await rsConn.end();
      }

      const restoreProc = runMysqlFileImport({
        host,
        port,
        user: users.restore,
        password: testPass,
        database: scratchDb,
        sqlFilePath: backupRes.filepath
      });
      assert.strictEqual(
        restoreProc.status,
        0,
        `Restore user mysql import failed (exit=${restoreProc.status}): ${(restoreProc.stderr || '').slice(0, 400)}`
      );

      const verifyConn = await mysql.createConnection({ host, port, user: users.runtime, password: testPass, database: scratchDb });
      try {
        const [restoredRows] = await verifyConn.query('SELECT name, sku FROM items');
        assert.strictEqual(restoredRows.length, 1);
        assert.strictEqual(restoredRows[0].sku, 'ALOE1');
      } finally {
        await verifyConn.end();
      }
      console.log('   [PASS] Restore user: full dump restore succeeded and restored rows verified.');
    }

    console.log('\n✅ ALL LEAST-PRIVILEGE MYSQL ROLE TESTS PASSED!\n');
  } finally {
    Object.entries(savedEnv).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    for (const f of createdBackupFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
    }
    if (adminConn) {
      for (const u of Object.values(users)) {
        await adminConn.query(`DROP USER IF EXISTS '${u}'@'localhost'`).catch(() => {});
      }
      await adminConn.query(`DROP DATABASE IF EXISTS \`${scratchDb}\``).catch(() => {});
      await adminConn.end().catch(() => {});
    }
  }
}

runPrivilegeTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n❌ Least-Privilege DB Verification Failed:', err.message);
    process.exit(1);
  });
