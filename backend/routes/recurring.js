import { Router } from 'express';
import { all, batch, create, remove, getAll, newId } from '../models/database.js';
import { ownerId } from '../lib/auth.js';
import { validate, createRecurringSchema, generateRecurringSchema } from '../lib/validate.js';

const router = Router();

const currentMonth = () => new Date().toISOString().slice(0, 7);

function daysInMonth(month) {
  const [year, mon] = month.split('-').map(Number);
  return new Date(year, mon, 0).getDate();
}

router.get('/', async (req, res, next) => {
  try {
    const rules = await getAll('recurring', ownerId(req));
    res.json(rules);
  } catch (err) {
    next(err);
  }
});

router.post('/', validate(createRecurringSchema), async (req, res, next) => {
  try {
    const { type, amount, category, description, day_of_month, start_month, end_month } = req.body;

    const rule = await create(
      'recurring',
      {
        type,
        amount,
        category,
        description,
        day_of_month,
        start_month: start_month || currentMonth(),
        end_month: end_month || null,
        active: true,
      },
      ownerId(req)
    );

    res.status(201).json(rule);
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const deleted = await remove('recurring', req.params.id, ownerId(req));
    if (!deleted) {
      return res.status(404).json({ error: 'Recurring rule not found' });
    }
    res.json({ message: 'Recurring rule deleted' });
  } catch (err) {
    next(err);
  }
});

router.post('/generate', validate(generateRecurringSchema), async (req, res, next) => {
  try {
    const month = req.body.month;
    const owner = ownerId(req);

    const rules = await getAll('recurring', owner);
    const generated = [];
    const now = new Date().toISOString();

    for (const rule of rules) {
      if (!rule.active) continue;
      if (rule.start_month && month < rule.start_month) continue;
      if (rule.end_month && month > rule.end_month) continue;

      const alreadyExists = await all(
        'SELECT 1 FROM transactions WHERE user_id IS ? AND recurring_id = ? AND date LIKE ? LIMIT 1',
        [owner, rule.id, `${month}%`]
      );
      if (alreadyExists.length) continue;

      const day = Math.min(rule.day_of_month, daysInMonth(month));
      const date = `${month}-${String(day).padStart(2, '0')}`;

      generated.push({
        id: newId(),
        user_id: owner,
        type: rule.type,
        amount: rule.amount,
        category: rule.category,
        description: rule.description || '',
        date,
        recurring_id: rule.id,
        created_at: now,
      });
    }

    if (generated.length) {
      await batch(
        generated.map((t) => ({
          sql: 'INSERT INTO transactions (id, user_id, type, amount, category, description, date, recurring_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          args: [t.id, t.user_id, t.type, t.amount, t.category, t.description, t.date, t.recurring_id, t.created_at],
        }))
      );
    }

    res.json({ month, created: generated.length, transactions: generated });
  } catch (err) {
    next(err);
  }
});

export default router;
