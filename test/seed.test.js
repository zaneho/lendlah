import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createItem } from '../src/items.js';
import { resetAndSeed } from '../scripts/seed.js';

test('re-seeding resets an open database in place (no file delete)', () => {
  const db = openDb(':memory:');
  resetAndSeed(db);
  const alice = db.prepare("SELECT id FROM users WHERE username = 'alice'").get();
  createItem(db, alice.id, { title: 'Extra thing', description: '' });
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run('t', alice.id, Date.now() + 1e6);

  resetAndSeed(db);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM items').get().n, 6);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM items WHERE title = 'Extra thing'").get().n, 0);
});
