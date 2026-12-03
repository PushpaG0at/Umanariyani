# Least-Privilege MySQL User Roles & GRANT Guide

Umanarayni Ayurveda separates MySQL database privileges into four narrowly scoped roles so a compromised runtime process cannot alter schemas or drop tables, and scheduled backups never require global `PROCESS` or `SUPER` privileges.

Replace `umanarayani` with your `DB_NAME`, `'localhost'` with your DB host (or RDS/VPC subnet IP), and use strong randomly generated passwords in production.

---

## 1. Runtime Application User (`DB_USER` / `DB_PASSWORD`)

Used by the Express storefront (`server.js`) and normal application traffic. Zero DDL (`CREATE`, `ALTER`, `DROP`, `INDEX`, `REFERENCES`) or administrative privileges are granted.

```sql
CREATE USER IF NOT EXISTS 'umanarayani_app'@'localhost'
  IDENTIFIED BY '<STRONG_RUNTIME_PASSWORD>';

GRANT SELECT, INSERT, UPDATE, DELETE
  ON umanarayani.*
  TO 'umanarayani_app'@'localhost';

FLUSH PRIVILEGES;
```

---

## 2. Schema Migration User (`MIGRATE_DB_USER` / `MIGRATE_DB_PASSWORD`)

Used strictly when running `npm run migrate` (`scripts/migrate-schema.js`). Supports creating missing tables, adding nullable columns/indexes, foreign-key references, and idempotent seed checks (`INSERT IGNORE` into `site_stats` / `promo_codes`). If omitted from `.env`, `npm run migrate` falls back to `DB_USER` / `DB_PASSWORD`.

```sql
CREATE USER IF NOT EXISTS 'umanarayani_migrator'@'localhost'
  IDENTIFIED BY '<STRONG_MIGRATION_PASSWORD>';

GRANT SELECT, INSERT, CREATE, ALTER, INDEX, REFERENCES
  ON umanarayani.*
  TO 'umanarayani_migrator'@'localhost';

FLUSH PRIVILEGES;
```

---

## 3. Backup User (`BACKUP_DB_USER` / `BACKUP_DB_PASSWORD`)

Used by `scripts/backup.js` (`npm run backup`) and pre-cleanup backup guards (`scripts/cleanup-fake-social-proof.js`, `scripts/cleanup-test-data.js`, `scripts/harmonize-db-products.js`, `scripts/sync-compliant-products.js`). If omitted from `.env`, backups fall back to `DB_USER` / `DB_PASSWORD`.

Because `scripts/backup.js` runs `mysqldump` with `--single-transaction --quick --no-tablespaces` and **omits `--routines`** (verified schema routines/views/triggers = `0`), this user never needs global `PROCESS`, `SUPER`, `RELOAD`, or `SHOW_ROUTINE` privileges:

```sql
CREATE USER IF NOT EXISTS 'umanarayani_backup'@'localhost'
  IDENTIFIED BY '<STRONG_BACKUP_PASSWORD>';

GRANT SELECT, LOCK TABLES, SHOW VIEW, TRIGGER
  ON umanarayani.*
  TO 'umanarayani_backup'@'localhost';

FLUSH PRIVILEGES;
```

---

## 4. Disaster Recovery / Restore User (Maintenance Only)

Used manually by operators during disaster recovery (`npm run restore` / `scripts/restore-database.js`) or staging restore verification. Keep these elevated privileges out of runtime `.env` in day-to-day operation (`DROP TABLE IF EXISTS`, `CREATE TABLE`, `LOCK TABLES ... WRITE`, `INSERT` from `mysqldump` output).

```sql
CREATE USER IF NOT EXISTS 'umanarayani_restore'@'localhost'
  IDENTIFIED BY '<STRONG_RESTORE_PASSWORD>';

GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, LOCK TABLES, TRIGGER
  ON umanarayani.*
  TO 'umanarayani_restore'@'localhost';

FLUSH PRIVILEGES;
```

---

## Verification

Run the automated least-privilege verification suite locally (tests each minimal role against an isolated scratch MySQL database and cleans up all temporary users/databases in `finally`; skips live user-creation tests cleanly if the runner MySQL account lacks `CREATE USER` / `GRANT OPTION` privileges):

```bash
node scripts/test-db-privileges.js
```
