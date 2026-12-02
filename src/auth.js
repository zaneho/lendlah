import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { AppError } from './errors.js';

export const MAX_MEMBERS = 10;
// Used when INVITE_CODE is not set. Fine for local dev and workshops; set your own before sharing a server.
export const DEV_INVITE_CODE = 'lendlah-dev';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

// Form fields sent twice arrive as arrays; treat anything non-string as empty.
const text = (v) => (typeof v === 'string' ? v : '');
const normalizeUsername = (username) => text(username).trim().toLowerCase();
const publicUser = (row) => (row ? { id: row.id, username: row.username, unit: row.unit } : null);

// Stray spaces or a newline from a pasted code are ignored on both sides.
// Compare digests so the check is constant-time and length-independent.
export function inviteMatches(expected, given) {
  const a = createHash('sha256').update(String(expected).trim()).digest();
  const b = createHash('sha256').update(text(given).trim()).digest();
  return timingSafeEqual(a, b);
}

// Reads INVITE_CODE. Production must set it; elsewhere the documented dev code is the fallback.
export function resolveInviteCode(env) {
  const code = typeof env.INVITE_CODE === 'string' ? env.INVITE_CODE.trim() : '';
  if (code) return code;
  if (env.NODE_ENV === 'production') {
    throw new Error('INVITE_CODE must be set when NODE_ENV=production (refusing to fall back to the public dev code)');
  }
  return DEV_INVITE_CODE;
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [scheme, saltHex, keyHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const actual = scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

export function countMembers(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

export function createUser(db, { username, unit, password }) {
  const name = normalizeUsername(username);
  const unitNo = text(unit).trim();
  const pw = text(password);

  if (!/^[a-z0-9_]{3,20}$/.test(name)) throw new AppError(400, 'Username must be 3–20 letters, numbers or _');
  if (pw.length < 8) throw new AppError(400, 'Password must be at least 8 characters');
  if (unitNo.length < 1 || unitNo.length > 12) throw new AppError(400, 'Unit number is required (max 12 characters)');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(name)) throw new AppError(409, 'That username is taken');
  if (countMembers(db) >= MAX_MEMBERS) {
    throw new AppError(403, `This block's group is full (${MAX_MEMBERS} members)`);
  }

  const { lastInsertRowid } = db
    .prepare('INSERT INTO users (username, unit, password_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(name, unitNo, hashPassword(pw), Date.now());
  return { id: Number(lastInsertRowid), username: name, unit: unitNo };
}

export function authenticate(db, username, password) {
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(normalizeUsername(username));
  if (!row || !verifyPassword(text(password), row.password_hash)) return null;
  return publicUser(row);
}

export function createSession(db, userId) {
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)')
    .run(token, userId, Date.now() + SESSION_MS);
  return token;
}

export function getSessionUser(db, token) {
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.id, u.username, u.unit FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?`).get(token, Date.now());
  return publicUser(row);
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}
