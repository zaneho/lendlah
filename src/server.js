import { openDb } from './db.js';
import { createApp } from './app.js';
import { DEV_INVITE_CODE } from './auth.js';

const dbPath = process.env.DB_PATH ?? 'data/lendlah.db';
const port = Number(process.env.PORT ?? 3000);
const inviteCode = process.env.INVITE_CODE || DEV_INVITE_CODE;
if (!process.env.INVITE_CODE) {
  console.warn(`INVITE_CODE is not set; signup uses the local dev code "${DEV_INVITE_CODE}". Set INVITE_CODE before sharing this server.`);
}

createApp(openDb(dbPath), { inviteCode }).listen(port, () => {
  console.log(`LendLah running at http://localhost:${port}`);
});
