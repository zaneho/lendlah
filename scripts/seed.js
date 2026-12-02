// Fills the database with three demo neighbours and a few items.
// Usage: npm run seed  (wipes and recreates DB_PATH, default data/lendlah.db)
import { rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { createItem, borrowItem } from '../src/items.js';

// Test-only demo password, also listed in the README.
export const DEMO_PASSWORD = 'lendlah123';

export function seed(db) {
  const alice = createUser(db, { username: 'alice', unit: '#03-07', password: DEMO_PASSWORD });
  const bob = createUser(db, { username: 'bob', unit: '#05-12', password: DEMO_PASSWORD });
  const chen = createUser(db, { username: 'chen', unit: '#08-21', password: DEMO_PASSWORD });

  createItem(db, alice.id, { title: 'Cordless drill', description: '18V, two batteries and a box of bits. Please charge before returning!' });
  createItem(db, alice.id, { title: 'Step ladder (6 ft)', description: 'Aluminium, folds flat. Good for changing light bulbs.' });
  const badminton = createItem(db, bob.id, { title: 'Badminton set', description: 'Two rackets and a tube of shuttlecocks.' });
  createItem(db, bob.id, { title: 'Rice cooker', description: '10-cup. Handy when you have guests over.' });
  createItem(db, chen.id, { title: 'Camping tent (4-person)', description: 'Pop-up tent with groundsheet. Used twice.' });
  createItem(db, chen.id, { title: 'Board game bundle', description: 'Five family games. All pieces counted.' });

  borrowItem(db, chen.id, badminton.id);
  return { members: 3, items: 6 };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dbPath = process.env.DB_PATH ?? 'data/lendlah.db';
  for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
  const db = openDb(dbPath);
  const { members, items } = seed(db);
  db.close();
  console.log(`Seeded ${members} members and ${items} items into ${dbPath}`);
}
