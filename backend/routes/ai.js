import { Router } from 'express';
import { db } from '../models/database.js';
import {
  validate,
  aiAnalyzeSchema,
  aiSuggestSchema,
  aiApplySchema,
  aiChatSchema,
} from '../lib/validate.js';
import { ALL_CATEGORIES, categoriesForType } from '../lib/categories.js';
import { ownerId } from '../lib/auth.js';

const router = Router();
const AI_SERVICE_URL = process.env.AI_SERVICE_URL || 'http://127.0.0.1:5055';
const AI_TIMEOUT_MS = 15000;

function aiError(message, status = 500) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function callAi(pathname, { method = 'GET', body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  try {
    const response = await fetch(`${AI_SERVICE_URL}${pathname}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw aiError(data.error || data.detail || `AI service returned ${response.status}`, response.status);
    }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') {
      throw aiError('AI service timed out. Please try again.', 504);
    }
    if (/fetch failed|ECONNREFUSED|ECONNRESET|connect/i.test(String(error.message))) {
      throw aiError('AI service is not running. Start it with "npm run ai".', 503);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function sendError(res, error) {
  res.status(error.status || 500).json({ error: error.message || 'AI request failed' });
}

// --------------------------------------------------------------------------- //
// Chat context: everything the assistant needs to answer money questions
// --------------------------------------------------------------------------- //

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function monthLabel(ym) {
  const [year, month] = String(ym || '').split('-');
  const name = MONTH_NAMES[Number(month) - 1];
  return name ? `${name} ${year}` : String(ym || '');
}

function formatMoney(value, currency = 'USD') {
  const symbol = String(currency || 'USD').toUpperCase() === 'NGN' ? '₦' : '$';
  const amount = Number(value) || 0;
  return `${symbol}${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

// The chat engine proposes operations without touching the database. Resolve
// the ones that need a real record (latest transaction, the budget row) here
// so the browser's confirm button has an id to act on and the wording is exact.
function enrichAction(data, currency = 'USD', userId = null) {
  const action = data?.action;
  if (!action || !action.type) return data;

  if (action.type === 'delete_transaction') {
    const row = db
      .prepare(
        'SELECT id, type, amount, category, description, date FROM transactions WHERE user_id IS ? ORDER BY date DESC, created_at DESC LIMIT 1'
      )
      .get(userId);
    if (!row) {
      return { ...data, action: null, reply: "You don't have any transactions to delete." };
    }
    const amount = round2(row.amount);
    return {
      ...data,
      action: { type: 'delete_transaction', transaction: { ...row, amount } },
      reply:
        `I can delete your most recent transaction: ${formatMoney(amount, currency)} ` +
        `${row.category} on ${row.date}. Press Delete to confirm.`,
    };
  }

  if (action.type === 'delete_budget') {
    const month = action.month || isoMonth(0);
    const row = db
      .prepare(
        'SELECT id, category, amount, month FROM budgets WHERE user_id IS ? AND category = ? AND month = ?'
      )
      .get(userId, action.category, month);
    if (!row) {
      return {
        ...data,
        action: null,
        reply: `You don't have a ${action.category} budget set for ${monthLabel(month)}.`,
      };
    }
    const amount = round2(row.amount);
    return {
      ...data,
      action: { type: 'delete_budget', budget: { ...row, amount } },
      reply:
        `I can delete your ${row.category} budget of ${formatMoney(amount, currency)} ` +
        `for ${monthLabel(row.month)}. Press Delete to confirm.`,
    };
  }

  return data;
}

function isoMonth(offset = 0) {
  const d = new Date();
  d.setDate(1); // normalise first so month arithmetic never overflows
  d.setMonth(d.getMonth() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function todayIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function buildChatContext(currency = 'USD', userId = null) {
  const month = isoMonth(0);
  const totals = { income: 0, expenses: 0, balance: 0, count: 0 };

  for (const row of db
    .prepare(
      'SELECT type, SUM(amount) AS total, COUNT(*) AS n FROM transactions WHERE user_id IS ? GROUP BY type'
    )
    .all(userId)) {
    if (row.type === 'income') totals.income = round2(row.total);
    else totals.expenses = round2(row.total);
    totals.count += row.n;
  }
  totals.balance = round2(totals.income - totals.expenses);

  const monthTotals = { income: 0, expenses: 0, balance: 0 };
  for (const row of db
    .prepare(
      "SELECT type, SUM(amount) AS total FROM transactions WHERE user_id IS ? AND date LIKE ? GROUP BY type"
    )
    .all(userId, `${month}%`)) {
    if (row.type === 'income') monthTotals.income = round2(row.total);
    else monthTotals.expenses = round2(row.total);
  }
  monthTotals.balance = round2(monthTotals.income - monthTotals.expenses);

  // Spending by category: all time plus a bucket per month (last 12 months).
  const byCategory = { all: [], months: {} };
  const grouped = db
    .prepare(
      `SELECT substr(date, 1, 7) AS month, category, SUM(amount) AS total
       FROM transactions WHERE user_id IS ? AND type = 'expense'
       GROUP BY 1, category ORDER BY 1 DESC, total DESC`
    )
    .all(userId);

  for (const row of grouped) {
    const entry = { category: row.category, total: round2(row.total) };
    const bucket = byCategory.months[row.month] || (byCategory.months[row.month] = []);
    bucket.push(entry);
    const existing = byCategory.all.find((e) => e.category === row.category);
    if (existing) existing.total = round2(existing.total + row.total);
    else byCategory.all.push({ ...entry });
  }
  byCategory.all.sort((a, b) => b.total - a.total);

  const monthly = db
    .prepare(
      `SELECT substr(date, 1, 7) AS month,
              SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS income,
              SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS expenses
       FROM transactions WHERE user_id IS ? GROUP BY 1 ORDER BY 1 DESC LIMIT 12`
    )
    .all(userId)
    .map((row) => ({
      month: row.month,
      income: round2(row.income),
      expenses: round2(row.expenses),
    }));

  const budgets = db
    .prepare(
      `SELECT b.category, b.amount AS limit_amount,
              COALESCE(SUM(CASE WHEN t.type = 'expense' THEN t.amount END), 0) AS spent
       FROM budgets b
       LEFT JOIN transactions t
         ON t.category = b.category AND t.date LIKE b.month || '%' AND t.user_id IS b.user_id
       WHERE b.user_id IS ? AND b.month = ?
       GROUP BY b.id, b.category, b.amount
       ORDER BY spent DESC`
    )
    .all(userId, month)
    .map((row) => ({
      category: row.category,
      limit: round2(row.limit_amount),
      spent: round2(row.spent),
      remaining: round2(row.limit - row.spent),
    }));

  const recent = db
    .prepare(
      'SELECT type, amount, category, description, date FROM transactions WHERE user_id IS ? ORDER BY date DESC, created_at DESC LIMIT 5'
    )
    .all(userId)
    .map((row) => ({ ...row, amount: round2(row.amount) }));

  // Standard categories are always included so the assistant can recognise a
  // category the user hasn't used yet (e.g. "set a budget of 200 for education").
  const categories = [
    ...new Set([
      ...db
        .prepare(
          `SELECT DISTINCT category FROM transactions WHERE user_id IS ?
           UNION SELECT DISTINCT category FROM budgets WHERE user_id IS ?`
        )
        .all(userId, userId)
        .map((row) => row.category),
      ...ALL_CATEGORIES,
    ]),
  ];

  return {
    now: { date: todayIso(), month, label: month },
    currency,
    totals,
    month: { label: month, ...monthTotals },
    by_category: byCategory,
    monthly,
    budgets,
    recent,
    categories,
  };
}

router.get('/status', async (req, res) => {
  try {
    const data = await callAi('/health');
    res.json({ ...data, service_url: AI_SERVICE_URL });
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/suggest', validate(aiSuggestSchema), async (req, res) => {
  try {
    const data = await callAi('/categorize-one', { method: 'POST', body: req.body });
    res.json(data);
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/analyze', validate(aiAnalyzeSchema), async (req, res) => {
  try {
    const transactions =
      req.body.transactions && req.body.transactions.length
        ? req.body.transactions
        : db
            .prepare(
              'SELECT id, type, amount, category, description, date FROM transactions WHERE user_id IS ? ORDER BY date DESC'
            )
            .all(ownerId(req));

    if (!transactions.length) {
      return res.json({
        results: [],
        summary: { total: 0, suggestions: 0, anomalies: 0 },
        message: 'No transactions to analyse yet.',
      });
    }

    const data = await callAi('/categorize', { method: 'POST', body: { transactions } });
    res.json(data);
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/apply', validate(aiApplySchema), async (req, res) => {
  const updates = req.body.updates;
  const owner = ownerId(req);
  const errors = [];
  let updated = 0;

  try {
    db.exec('BEGIN');
    try {
      for (const update of updates) {
        const row = db
          .prepare('SELECT type FROM transactions WHERE id = ? AND user_id IS ?')
          .get(update.id, owner);
        if (!row) {
          errors.push({ id: update.id, error: 'Transaction not found' });
          continue;
        }

        const allowed = categoriesForType(row.type);
        if (!allowed.includes(update.category)) {
          errors.push({
            id: update.id,
            error: `Category "${update.category}" is not valid for an ${row.type} transaction`,
          });
          continue;
        }

        db.prepare(
          'UPDATE transactions SET category = ?, updated_at = ? WHERE id = ? AND user_id IS ?'
        ).run(update.category, new Date().toISOString(), update.id, owner);
        updated += 1;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.json({ updated, skipped: updates.length - updated, errors });
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/chat', validate(aiChatSchema), async (req, res) => {
  try {
    const owner = ownerId(req);
    const data = await callAi('/chat', {
      method: 'POST',
      body: {
        message: req.body.message,
        history: req.body.history,
        context: buildChatContext(req.body.currency, owner),
      },
    });
    res.json(enrichAction(data, req.body.currency, owner));
  } catch (error) {
    sendError(res, error);
  }
});

export default router;
