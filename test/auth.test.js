import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import {
  hashPassword, verifyPassword, createUser, authenticate,
  createSession, getSessionUser, destroySession, MAX_MEMBERS,
  resolveInviteCode, DEV_INVITE_CODE,
} from '../src/auth.js';

let db;
beforeEach(() => { db = openDb(':memory:'); });

test('invite code comes from INVITE_CODE, trimmed, with a dev fallback outside production', () => {
  assert.equal(resolveInviteCode({ INVITE_CODE: ' my-code\n' }), 'my-code');
  assert.equal(resolveInviteCode({}), DEV_INVITE_CODE);
  assert.equal(resolveInviteCode({ NODE_ENV: 'development' }), DEV_INVITE_CODE);
  assert.equal(resolveInviteCode({ INVITE_CODE: '   ' }), DEV_INVITE_CODE);
});

test('production refuses to start without a real INVITE_CODE', () => {
  assert.throws(() => resolveInviteCode({ NODE_ENV: 'production' }), /INVITE_CODE must be set/);
  assert.throws(() => resolveInviteCode({ NODE_ENV: 'production', INVITE_CODE: '  ' }), /INVITE_CODE must be set/);
  assert.equal(resolveInviteCode({ NODE_ENV: 'production', INVITE_CODE: 'my-code' }), 'my-code');
});

test('password hash round-trips and rejects a wrong password', () => {
  const h = hashPassword('lendlah123');
  assert.match(h, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(verifyPassword('lendlah123', h), true);
  assert.equal(verifyPassword('lendlah124', h), false);
});

test('signup is capped at 10 members', () => {
  assert.equal(MAX_MEMBERS, 10);
  for (let i = 1; i <= 10; i++) createUser(db, { username: `user${i}`, unit: '#01-01', password: 'password1' });
  assert.throws(
    () => createUser(db, { username: 'user11', unit: '#01-01', password: 'password1' }),
    { status: 403, message: "This block's group is full (10 members)" },
  );
});

test('usernames are trimmed, lowercased and unique', () => {
  const u = createUser(db, { username: ' Alice ', unit: '#03-07', password: 'password1' });
  assert.equal(u.username, 'alice');
  assert.equal(u.unit, '#03-07');
  assert.throws(
    () => createUser(db, { username: 'ALICE', unit: '#01-01', password: 'password1' }),
    { status: 409, message: 'That username is taken' },
  );
  assert.equal(authenticate(db, 'Alice', 'password1').id, u.id);
});

test('signup rejects bad fields', () => {
  assert.throws(() => createUser(db, { username: 'ab', unit: '#01-01', password: 'password1' }),
    { status: 400, message: 'Username must be 3–20 letters, numbers or _' });
  assert.throws(() => createUser(db, { username: 'abc', unit: '#01-01', password: 'short' }),
    { status: 400, message: 'Password must be at least 8 characters' });
  assert.throws(() => createUser(db, { username: 'abc', unit: '   ', password: 'password1' }),
    { status: 400, message: 'Unit number is required (max 12 characters)' });
  assert.throws(() => createUser(db, { username: 'abc', unit: '#01-01-really-long', password: 'password1' }),
    { status: 400 });
});

test('authenticate returns null for a wrong password or unknown user', () => {
  createUser(db, { username: 'alice', unit: '#03-07', password: 'password1' });
  assert.equal(authenticate(db, 'alice', 'password2'), null);
  assert.equal(authenticate(db, 'nobody', 'password1'), null);
});

test('creating a session purges expired ones', () => {
  const u = createUser(db, { username: 'alice', unit: '#03-07', password: 'password1' });
  createSession(db, u.id);
  db.prepare('UPDATE sessions SET expires_at = 0').run();
  createSession(db, u.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1);
});

test('non-string signup fields are treated as missing', () => {
  assert.throws(() => createUser(db, { username: ['alice', 'bob'], unit: '#01-01', password: 'password1' }),
    { status: 400 });
});

test('sessions resolve to the user, and stop after destroy or expiry', () => {
  const u = createUser(db, { username: 'alice', unit: '#03-07', password: 'password1' });
  const t1 = createSession(db, u.id);
  assert.match(t1, /^[0-9a-f]{64}$/);
  assert.equal(getSessionUser(db, t1).username, 'alice');
  destroySession(db, t1);
  assert.equal(getSessionUser(db, t1), null);

  const t2 = createSession(db, u.id);
  db.prepare('UPDATE sessions SET expires_at = 0').run();
  assert.equal(getSessionUser(db, t2), null);
  assert.equal(getSessionUser(db, undefined), null);
});
