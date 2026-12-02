import { openDb } from './db.js';
import { createApp } from './app.js';

const dbPath = process.env.DB_PATH ?? 'data/lendlah.db';
const port = Number(process.env.PORT ?? 3000);

createApp(openDb(dbPath)).listen(port, () => {
  console.log(`LendLah running at http://localhost:${port}`);
});
