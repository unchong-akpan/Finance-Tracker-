import { Router } from 'express';
import crypto from 'crypto';
import { get, run, claimUnownedData } from '../models/database.js';
import { signToken, authMiddleware, isAuthRequired } from '../lib/auth.js';

const router = Router();

// Password hashing with scrypt (no external deps)
const SCRYPT_KEYLEN = 64;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const testHash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(testHash, 'hex'));
}

// Register
router.post('/register', async (req, res, next) => {
  try {
    const { email, password, name } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }

    const existing = await get('SELECT id FROM users WHERE email = ?', [email.toLowerCase()]);
    if (existing) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const id = crypto.randomUUID();
    const passwordHash = hashPassword(password);
    const now = new Date().toISOString();
    const countRow = await get('SELECT COUNT(*) as n FROM users');
    const isFirstUser = Number(countRow?.n || 0) === 0;

    await run('INSERT INTO users (id, email, password_hash, name, created_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      email.toLowerCase(),
      passwordHash,
      name || null,
      now,
    ]);

    // Data created before any account existed belongs to the first account.
    if (isFirstUser) await claimUnownedData(id);

    const token = signToken({ id, email: email.toLowerCase() });
    return res.status(201).json({
      token,
      user: { id, email: email.toLowerCase(), name: name || null },
    });
  } catch (err) {
    return next(err);
  }
});

// Login
router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const user = await get('SELECT * FROM users WHERE email = ?', [email.toLowerCase()]);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const token = signToken({ id: user.id, email: user.email });
    return res.json({
      token,
      user: { id: user.id, email: user.email, name: user.name },
    });
  } catch (err) {
    return next(err);
  }
});

// Get current user
router.get('/me', authMiddleware, (req, res) => {
  res.json({ user: req.user });
});

// Check if auth is required (always in production, or once any user exists)
router.get('/status', async (req, res, next) => {
  try {
    res.json({ authRequired: await isAuthRequired() });
  } catch (err) {
    next(err);
  }
});

export default router;
