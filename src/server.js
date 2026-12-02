import { openDb } from './db.js';
import { createApp } from './app.js';
import { resolveInviteCode } from './auth.js';

const dbPath = process.env.DB_PATH ?? 'data/lendlah.db';
const port = Number(process.env.PORT ?? 3000);
let inviteCode;
try {
  inviteCode = resolveInviteCode(process.env);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
if (!process.env.INVITE_CODE?.trim()) {
  console.warn(`INVITE_CODE is not set; signup uses the local dev code "lendlah-dev". Set INVITE_CODE before sharing this server.`);
}

createApp(openDb(dbPath), { inviteCode }).listen(port, () => {
  console.log(`LendLah running at http://localhost:${port}`);
});
