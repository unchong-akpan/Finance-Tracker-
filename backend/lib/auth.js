import jwt from 'jsonwebtoken';
import { db } from '../models/database.js';

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-in-production';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';

// Fail fast in production: never run with the forgeable dev fallback secret.
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set when NODE_ENV=production');
}

export function signToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

export function authMiddleware(req, res, next) {
  const authHeader = req.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid Authorization header' });
  }

  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = db.prepare('SELECT id, email, name FROM users WHERE id = ?').get(payload.sub);
    if (!user) {
      return res.status(401).json({ error: 'User not found' });
    }
    req.user = user;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired' });
    }
    return res.status(401).json({ error: 'Invalid token' });
  }
}

// Production always requires an account, so every visitor gets their own
// private data. Local development stays open until the first account exists
// (convenient for single-user local use and tests).
export function isAuthRequired() {
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') return true;
  return db.prepare('SELECT COUNT(*) as n FROM users').get().n > 0;
}

// The data owner for this request. Null only in local open mode (no accounts
// yet); production requests always carry req.user from authMiddleware.
export function ownerId(req) {
  return req.user?.id ?? null;
}

// Gate data routes: require a valid JWT whenever auth is required.
export function optionalAuth(req, res, next) {
  if (!isAuthRequired()) {
    req.user = null;
    return next();
  }

  const authHeader = req.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  return authMiddleware(req, res, next);
}
