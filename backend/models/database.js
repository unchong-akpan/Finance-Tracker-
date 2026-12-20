import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Vercel's function filesystem is read-only and wiped between deploys, but
// /tmp is writable (and lives for the lifetime of a warm instance). There we
// run SQLite from a fresh copy of the committed demo database so the app
// starts with data; locally nothing changes (finance.db next to the backend).
const dbPath =
  process.env.DB_PATH ||
  (process.env.VERCEL ? '/tmp/finance.db' : path.join(__dirname, '..', 'finance.db'));

if (process.env.VERCEL && !fs.existsSync(dbPath)) {
  const seedPath = path.join(__dirname, '..', 'demo.db');
  if (fs.existsSync(seedPath)) {
    fs.copyFileSync(seedPath, dbPath);
  }
}

const db = new DatabaseSync(dbPath);

// Enable WAL for better concurrency
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

// Schema
db.exec(`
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

  CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date);
  CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
  CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category);
  CREATE INDEX IF NOT EXISTS idx_transactions_recurring ON transactions(recurring_id);
  CREATE INDEX IF NOT EXISTS idx_recurring_active ON recurring(active);

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// --- Per-user isolation migration -----------------------------------------
// Older databases kept everyone's data in one shared table with no owner.
// Add a user_id owner column to each table, and rebuild `budgets` so its
// uniqueness is per user (two people can each budget the same category/month).
function hasColumn(table, column) {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((col) => col.name === column);
}

if (!hasColumn('transactions', 'user_id')) {
  db.exec('ALTER TABLE transactions ADD COLUMN user_id TEXT');
}
if (!hasColumn('recurring', 'user_id')) {
  db.exec('ALTER TABLE recurring ADD COLUMN user_id TEXT');
}
if (!hasColumn('budgets', 'user_id')) {
  db.exec(`
    BEGIN;
    CREATE TABLE budgets_migrated (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      category TEXT NOT NULL,
      amount REAL NOT NULL CHECK(amount > 0),
      month TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      UNIQUE(user_id, category, month)
    );
    INSERT INTO budgets_migrated (id, user_id, category, amount, month, created_at, updated_at)
      SELECT id, NULL, category, amount, month, created_at, updated_at FROM budgets;
    DROP TABLE budgets;
    ALTER TABLE budgets_migrated RENAME TO budgets;
    COMMIT;
  `);
}

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id);
  CREATE INDEX IF NOT EXISTS idx_budgets_user ON budgets(user_id);
  CREATE INDEX IF NOT EXISTS idx_recurring_user ON recurring(user_id);
  CREATE INDEX IF NOT EXISTS idx_budgets_month ON budgets(month);
`);

// Auto-migrate from data.json if it exists
const jsonPath = path.join(__dirname, '..', 'data.json');
if (fs.existsSync(jsonPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));

    db.exec('BEGIN');
    try {
      // Transactions
      const tStmt = db.prepare(`INSERT OR IGNORE INTO transactions (id, type, amount, category, description, date, recurring_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const t of raw.transactions || []) {
        tStmt.run(String(t.id), t.type, t.amount, t.category, t.description || '', t.date, t.recurring_id || null, t.created_at || new Date().toISOString(), t.updated_at || null);
      }

      // Budgets
      const bStmt = db.prepare(`INSERT OR IGNORE INTO budgets (id, category, amount, month, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`);
      for (const b of raw.budgets || []) {
        bStmt.run(String(b.id), b.category, b.amount, b.month, b.created_at || new Date().toISOString(), b.updated_at || null);
      }

      // Recurring
      const rStmt = db.prepare(`INSERT OR IGNORE INTO recurring (id, type, amount, category, description, day_of_month, start_month, end_month, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const r of raw.recurring || []) {
        rStmt.run(String(r.id), r.type, r.amount, r.category, r.description || '', r.day_of_month || 1, r.start_month || null, r.end_month || null, r.active !== false ? 1 : 0, r.created_at || new Date().toISOString(), r.updated_at || null);
      }

      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    fs.renameSync(jsonPath, jsonPath + '.migrated');
    console.log(`Migrated data.json → finance.db (${(raw.transactions || []).length} txns, ${(raw.budgets || []).length} budgets, ${(raw.recurring || []).length} recurring)`);
  } catch (err) {
    console.error('Migration from data.json failed:', err.message);
  }
}

export const newId = () => crypto.randomUUID();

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

export async function initDatabase() {
  const count = db.prepare('SELECT COUNT(*) as n FROM transactions').get().n;
  console.log(`SQLite ready (${count} transactions)`);
}

// Every row belongs to an owner (users.id). `userId` is null only in local
// open mode (before any account exists) and matches legacy/unowned rows via
// SQLite's null-safe `IS`. Production always requires an account, so `userId`
// is never null there and two users can never see each other's data.

export async function getAll(type, userId = null) {
  const valid = ['transactions', 'budgets', 'recurring'];
  if (!valid.includes(type)) return [];
  return db.prepare(`SELECT * FROM ${type} WHERE user_id IS ?`).all(userId);
}

export async function create(type, item, userId = null) {
  const id = newId();
  const now = new Date().toISOString();

  if (type === 'transactions') {
    db.prepare('INSERT INTO transactions (id, user_id, type, amount, category, description, date, recurring_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, item.type, item.amount, item.category, item.description || '', item.date, item.recurring_id || null, now);
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  }

  if (type === 'budgets') {
    db.prepare('INSERT INTO budgets (id, user_id, category, amount, month, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, userId, item.category, item.amount, item.month, now);
    return db.prepare('SELECT * FROM budgets WHERE id = ?').get(id);
  }

  if (type === 'recurring') {
    db.prepare('INSERT INTO recurring (id, user_id, type, amount, category, description, day_of_month, start_month, end_month, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, item.type, item.amount, item.category, item.description || '', item.day_of_month, item.start_month || null, item.end_month || null, item.active !== false ? 1 : 0, now);
    return db.prepare('SELECT * FROM recurring WHERE id = ?').get(id);
  }

  throw new Error(`Unknown table: ${type}`);
}

export async function upsert(type, matcher, item, userId = null) {
  if (type === 'budgets') {
    const existing = db.prepare('SELECT * FROM budgets WHERE user_id IS ? AND category = ? AND month = ?').get(userId, item.category, item.month);
    if (existing) {
      const now = new Date().toISOString();
      db.prepare('UPDATE budgets SET amount = ?, updated_at = ? WHERE id = ?').run(item.amount, now, existing.id);
      return { item: db.prepare('SELECT * FROM budgets WHERE id = ?').get(existing.id), created: false };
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
      const setClause = cols.map(c => `${c} = ?`).join(', ');
      db.prepare(`UPDATE ${type} SET ${setClause}, updated_at = ? WHERE id = ?`).run(...cols.map(c => item[c]), now, existing.id);
    }
    return { item: db.prepare(`SELECT * FROM ${type} WHERE id = ?`).get(existing.id), created: false };
  }
  const created = await create(type, item, userId);
  return { item: created, created: true };
}

export async function update(type, id, patch, userId = null) {
  const valid = ['transactions', 'budgets', 'recurring'];
  if (!valid.includes(type)) return null;

  const existing = db.prepare(`SELECT * FROM ${type} WHERE id = ? AND user_id IS ?`).get(String(id), userId);
  if (!existing) return null;

  const cols = patchColumns(type, patch);
  if (cols.length === 0) return existing;

  const now = new Date().toISOString();
  const setClause = cols.map(c => `${c} = ?`).join(', ');
  db.prepare(`UPDATE ${type} SET ${setClause}, updated_at = ? WHERE id = ? AND user_id IS ?`).run(...cols.map(c => patch[c]), now, String(id), userId);

  return db.prepare(`SELECT * FROM ${type} WHERE id = ?`).get(String(id));
}

export async function remove(type, id, userId = null) {
  const valid = ['transactions', 'budgets', 'recurring'];
  if (!valid.includes(type)) return false;

  const result = db.prepare(`DELETE FROM ${type} WHERE id = ? AND user_id IS ?`).run(String(id), userId);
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

  return db.prepare(sql).all(...params);
}

// One-time gift to the very first account: rows created before accounts
// existed (owner NULL) become theirs, so existing local data isn't lost.
export function claimUnownedData(userId) {
  let claimed = 0;
  for (const table of ['transactions', 'budgets', 'recurring']) {
    claimed += db.prepare(`UPDATE ${table} SET user_id = ? WHERE user_id IS NULL`).run(userId).changes;
  }
  return claimed;
}

export { db };
