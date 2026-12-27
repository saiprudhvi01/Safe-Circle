import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import type { AccountStatus, AuthUser, Role } from '../types/domain.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function signAccessToken(user: { id: string; email: string; role: Role }): string {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role },
    config.jwtAccessSecret,
    { expiresIn: config.jwtAccessExpiresIn as jwt.SignOptions['expiresIn'] }
  );
}

export function issueTokenPair(user: { id: string; email: string; role: Role }): {
  accessToken: string;
  refreshToken: string;
  refreshId: string;
} {
  const db = getDb();
  const accessToken = signAccessToken(user);
  const refreshId = uuidv4();
  const refreshToken = crypto.randomBytes(40).toString('hex');
  const tokenHash = hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + config.jwtRefreshDays * 86_400_000).toISOString();

  db.prepare(`
    INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(refreshId, user.id, tokenHash, expiresAt, new Date().toISOString());

  return { accessToken, refreshToken, refreshId };
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, config.jwtAccessSecret) as { sub: string; role: Role };
    const db = getDb();
    const row = db
      .prepare('SELECT id, email, phone, full_name, role, status FROM users WHERE id = ?')
      .get(payload.sub) as
      | { id: string; email: string; phone: string; full_name: string; role: Role; status: AccountStatus }
      | undefined;

    if (!row) {
      res.status(401).json({ error: 'Account not found' });
      return;
    }
    if (row.status === 'SUSPENDED') {
      res.status(403).json({ error: 'Account is suspended. Contact SafeCircle support.' });
      return;
    }

    req.user = {
      id: row.id,
      email: row.email,
      phone: row.phone,
      fullName: row.full_name,
      role: row.role,
      status: row.status,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired access token' });
  }
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: `Forbidden: requires role ${roles.join(' or ')}` });
      return;
    }
    next();
  };
}

export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please wait and retry.' },
});

export const sosLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'SOS endpoint rate limit exceeded. Active alerts remain tracked.' },
});
