import { createClient } from '@libsql/client';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Database target, in priority order:
//   1. TURSO_DATABASE_URL (+ TURSO_AUTH_TOKEN) → hosted Turso/libSQL database.
//      Used in production so data persists and is shared across function
//      instances. Still SQLite dialect, so all queries are unchanged.
//   2. DB_PATH → an explicit local SQLite file (tests).
//   3. Vercel without Turso → ephemeral /tmp copy of the committed demo DB.
//   4. Otherwise → backend/finance.db (local development).
const remoteUrl = (process.env.TURSO_DATABASE_URL || process.env.LIBSQL_URL || '').trim();
const authToken = (process.env.TURSO_AUTH_TOKEN || process.env.LIBSQL_AUTH_TOKEN || '').trim() || undefined;

export const isRemoteDb = Boolean(remoteUrl);

let url;
if (isRemoteDb) {
  url = /^(libsql|https?|wss?):/i.test(remoteUrl) ? remoteUrl : `libsql://${remoteUrl}`;
} else {
  const dbPath =
    process.env.DB_PATH ||
    (process.env.VERCEL ? '/tmp/finance.db' : path.join(__dirname, '..', 'finance.db'));

  if (process.env.VERCEL && !process.env.DB_PATH && !fs.existsSync(dbPath)) {
    const seedPath = path.join(__dirname, '..', 'demo.db');
    if (fs.existsSync(seedPath)) {
      fs.copyFileSync(seedPath, dbPath);
    }
  }
  url = `file:${dbPath}`;
}

const client = createClient({ url, authToken });

// --------------------------------------------------------------------------- //
// Thin async query helpers. @libsql/client is Promise-based for both the local
// file driver and remote Turso; rows are converted to plain objects with
// BigInt integers normalised to Number so responses serialise as JSON.
// --------------------------------------------------------------------------- //

function rowToObject(columns, row) {
  const out = {};
  for (let i = 0; i < columns.length; i += 1) {
    const value = row[i];
    out[columns[i]] = typeof value === 'bigint' ? Number(value) : value;
  }
  return out;
}

export async function all(sql, args = []) {
  const result = await client.execute({ sql, args });
  return result.rows.map((row) => rowToObject(result.columns, row));
}

export async function get(sql, args = []) {
  const rows = await all(sql, args);
  return rows[0];
}

export async function run(sql, args = []) {
  const result = await client.execute({ sql, args });
  return { changes: Number(result.rowsAffected || 0), lastInsertRowid: result.lastInsertRowid };
}

// Runs several statements atomically (single transaction).
export async function batch(statements) {
  if (!statements.length) return;
  await client.batch(
    statements.map((statement) =>
      typeof statement === 'string'
        ? statement
        : { sql: statement.sql, args: statement.args || [] }
    ),
    'write'
  );
}

// --------------------------------------------------------------------------- //
// Schema + migrations
// --------------------------------------------------------------------------- //

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    type TEXT NOT NULL CHECK(type IN ('income','expense')),
    amount REAL NOT NULL CHECK(amount > 0),
    category TEXT NOT NULL,
    description TEXT,
    date TEXT NOT NULL,
    recurring_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS budgets (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    category TEXT NOT NULL,
    amount REAL NOT NULL CHECK(amount > 0),
    month TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT,
    UNIQUE(user_id, category, month)
  );

  CREATE TABLE IF NOT EXISTS recurring (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    type TEXT NOT NULL CHECK(type IN ('income','expense')),
    amount REAL NOT NULL CHECK(amount > 0),
    category TEXT NOT NULL,
    description TEXT,
    day_of_month INTEGER NOT NULL CHECK(day_of_month BETWEEN 1 AND 31),
    start_month TEXT,
    end_month TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`;

const INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date);
  CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
  CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category);
  CREATE INDEX IF NOT EXISTS idx_transactions_recurring ON transactions(recurring_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id);
  CREATE INDEX IF NOT EXISTS idx_budgets_user ON budgets(user_id);
  CREATE INDEX IF NOT EXISTS idx_recurring_user ON recurring(user_id);
  CREATE INDEX IF NOT EXISTS idx_budgets_month ON budgets(month);
  CREATE INDEX IF NOT EXISTS idx_recurring_active ON recurring(active);
`;

async function hasColumn(table, column) {
  const columns = await all(`PRAGMA table_info(${table})`);
  return columns.some((col) => col.name === column);
}

// One-time migration from a pre-accounts database: add the user_id owner
// column to each table and rebuild `budgets` so its uniqueness is per user
// (two people can budget the same category/month independently).
async function migrateAddOwnerColumns() {
  if (!(await hasColumn('transactions', 'user_id'))) {
    await run('ALTER TABLE transactions ADD COLUMN user_id TEXT');
  }
  if (!(await hasColumn('recurring', 'user_id'))) {
    await run('ALTER TABLE recurring ADD COLUMN user_id TEXT');
  }
  if (!(await hasColumn('budgets', 'user_id'))) {
    await batch([
      `CREATE TABLE budgets_migrated (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        category TEXT NOT NULL,
        amount REAL NOT NULL CHECK(amount > 0),
        month TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT,
        UNIQUE(user_id, category, month)
      )`,
      `INSERT INTO budgets_migrated (id, user_id, category, amount, month, created_at, updated_at)
         SELECT id, NULL, category, amount, month, created_at, updated_at FROM budgets`,
      'DROP TABLE budgets',
      'ALTER TABLE budgets_migrated RENAME TO budgets',
    ]);
    // The old budgets table (and its month index) was dropped; INDEX_SQL
    // below recreates the indexes on the new table.
  }
}

// Auto-migrate from a legacy data.json file if it exists (local only).
async function migrateLegacyJson() {
  const jsonPath = path.join(__dirname, '..', 'data.json');
  if (!fs.existsSync(jsonPath)) return;

  try {
    const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
    const statements = [];

    for (const t of raw.transactions || []) {
      statements.push({
        sql: 'INSERT OR IGNORE INTO transactions (id, type, amount, category, description, date, recurring_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        args: [
          String(t.id),
          t.type,
          t.amount,
          t.category,
          t.description || '',
          t.date,
          t.recurring_id || null,
          t.created_at || new Date().toISOString(),
          t.updated_at || null,
        ],
      });
    }
    for (const b of raw.budgets || []) {
      statements.push({
        sql: 'INSERT OR IGNORE INTO budgets (id, category, amount, month, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        args: [
          String(b.id),
          b.category,
          b.amount,
          b.month,
          b.created_at || new Date().toISOString(),
          b.updated_at || null,
        ],
      });
    }
    for (const r of raw.recurring || []) {
      statements.push({
        sql: 'INSERT OR IGNORE INTO recurring (id, type, amount, category, description, day_of_month, start_month, end_month, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        args: [
          String(r.id),
          r.type,
          r.amount,
          r.category,
          r.description || '',
          r.day_of_month || 1,
          r.start_month || null,
          r.end_month || null,
          r.active !== false ? 1 : 0,
          r.created_at || new Date().toISOString(),
          r.updated_at || null,
        ],
      });
    }

    await batch(statements);
    fs.renameSync(jsonPath, `${jsonPath}.migrated`);
    console.log(
      `Migrated data.json → database (${(raw.transactions || []).length} txns, ${(raw.budgets || []).length} budgets, ${(raw.recurring || []).length} recurring)`
    );
  } catch (err) {
    console.error('Migration from data.json failed:', err.message);
  }
}

let setupPromise = null;

async function setup() {
  if (!isRemoteDb && !process.env.VERCEL) {
    await run('PRAGMA journal_mode = WAL');
  }
  await client.executeMultiple(SCHEMA_SQL);
  await migrateAddOwnerColumns();
  await client.executeMultiple(INDEX_SQL);
  if (!isRemoteDb) await migrateLegacyJson();

  const row = await get('SELECT COUNT(*) as n FROM transactions');
  console.log(
    `${isRemoteDb ? 'Turso/libSQL' : 'SQLite'} ready (${row?.n ?? 0} transactions)`
  );
}

export function initDatabase() {
  if (!setupPromise) setupPromise = setup();
  return setupPromise;
}

export const newId = () => crypto.randomUUID();

// --------------------------------------------------------------------------- //
// Generic data access — every row is owned by a user.
// --------------------------------------------------------------------------- //

// Every row belongs to an owner (users.id). `userId` is null only in local
// open mode (before any account exists) and matches legacy/unowned rows via
// SQLite's null-safe `IS`. Production always requires an account, so `userId`
// is never null there and two users can never see each other's data.

export async function getAll(type, userId = null) {
  const valid = ['transactions', 'budgets', 'recurring'];
  if (!valid.includes(type)) return [];
  return all(`SELECT * FROM ${type} WHERE user_id IS ?`, [userId]);
}

export async function create(type, item, userId = null) {
  const id = newId();
  const now = new Date().toISOString();

  if (type === 'transactions') {
    await run(
      'INSERT INTO transactions (id, user_id, type, amount, category, description, date, recurring_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        id,
        userId,
        item.type,
        item.amount,
        item.category,
        item.description || '',
        item.date,
        item.recurring_id || null,
        now,
      ]
    );
    return get('SELECT * FROM transactions WHERE id = ?', [id]);
  }

  if (type === 'budgets') {
    await run(
      'INSERT INTO budgets (id, user_id, category, amount, month, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, userId, item.category, item.amount, item.month, now]
    );
    return get('SELECT * FROM budgets WHERE id = ?', [id]);
  }

  if (type === 'recurring') {
    await run(
      'INSERT INTO recurring (id, user_id, type, amount, category, description, day_of_month, start_month, end_month, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        id,
        userId,
        item.type,
        item.amount,
        item.category,
        item.description || '',
        item.day_of_month,
        item.start_month || null,
        item.end_month || null,
        item.active !== false ? 1 : 0,
        now,
      ]
    );
    return get('SELECT * FROM recurring WHERE id = ?', [id]);
  }

  throw new Error(`Unknown table: ${type}`);
}

// Mutable columns per table — the single source of truth for dynamic
// UPDATE statements, so a column name can never be built from raw input keys.
const TABLE_COLUMNS = {
  transactions: ['type', 'amount', 'category', 'description', 'date', 'recurring_id'],
  budgets: ['category', 'amount', 'month'],
  recurring: ['type', 'amount', 'category', 'description', 'day_of_month', 'start_month', 'end_month', 'active'],
};

function patchColumns(type, patch) {
  const allowed = TABLE_COLUMNS[type];
  if (!allowed) throw new Error(`Unknown table: ${type}`);
  return Object.keys(patch).filter((k) => patch[k] !== undefined && allowed.includes(k));
}

export async function upsert(type, matcher, item, userId = null) {
  if (type === 'budgets') {
    const existing = await get(
      'SELECT * FROM budgets WHERE user_id IS ? AND category = ? AND month = ?',
      [userId, item.category, item.month]
    );
    if (existing) {
      const now = new Date().toISOString();
      await run('UPDATE budgets SET amount = ?, updated_at = ? WHERE id = ?', [
        item.amount,
        now,
        existing.id,
      ]);
      return { item: await get('SELECT * FROM budgets WHERE id = ?', [existing.id]), created: false };
    }
    const created = await create('budgets', item, userId);
    return { item: created, created: true };
  }

  // Generic fallback
  const existing = (await getAll(type, userId)).find(matcher);
  if (existing) {
    const now = new Date().toISOString();
    const cols = patchColumns(type, item);
    if (cols.length > 0) {
      const setClause = cols.map((c) => `${c} = ?`).join(', ');
      await run(
        `UPDATE ${type} SET ${setClause}, updated_at = ? WHERE id = ?`,
        [...cols.map((c) => item[c]), now, existing.id]
      );
    }
    return { item: await get(`SELECT * FROM ${type} WHERE id = ?`, [existing.id]), created: false };
  }
  const created = await create(type, item, userId);
  return { item: created, created: true };
}

export async function update(type, id, patch, userId = null) {
  const valid = ['transactions', 'budgets', 'recurring'];
  if (!valid.includes(type)) return null;

  const existing = await get(`SELECT * FROM ${type} WHERE id = ? AND user_id IS ?`, [
    String(id),
    userId,
  ]);
  if (!existing) return null;

  const cols = patchColumns(type, patch);
  if (cols.length === 0) return existing;

  const now = new Date().toISOString();
  const setClause = cols.map((c) => `${c} = ?`).join(', ');
  await run(`UPDATE ${type} SET ${setClause}, updated_at = ? WHERE id = ? AND user_id IS ?`, [
    ...cols.map((c) => patch[c]),
    now,
    String(id),
    userId,
  ]);

  return get(`SELECT * FROM ${type} WHERE id = ?`, [String(id)]);
}

export async function remove(type, id, userId = null) {
  const valid = ['transactions', 'budgets', 'recurring'];
  if (!valid.includes(type)) return false;

  const result = await run(`DELETE FROM ${type} WHERE id = ? AND user_id IS ?`, [
    String(id),
    userId,
  ]);
  return result.changes > 0;
}

export async function query(type, filters = {}, userId = null) {
  const valid = ['transactions', 'budgets', 'recurring'];
  if (!valid.includes(type)) return [];

  let sql = `SELECT * FROM ${type} WHERE user_id IS ?`;
  const params = [userId];

  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && value !== '') {
      sql += ` AND ${key} = ?`;
      params.push(value);
    }
  }

  return all(sql, params);
}

// One-time gift to the very first account: rows created before accounts
// existed (owner NULL) become theirs, so existing local data isn't lost.
export async function claimUnownedData(userId) {
  let claimed = 0;
  for (const table of ['transactions', 'budgets', 'recurring']) {
    const result = await run(`UPDATE ${table} SET user_id = ? WHERE user_id IS NULL`, [userId]);
    claimed += result.changes;
  }
  return claimed;
}
