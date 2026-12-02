# LendLah

**A tiny, Carousell-style lending board where up to ten neighbours in one block list things they're happy to lend and borrow each other's things.**

Built for the Tinkertanker *Agentic Engineering* workshop (Project 3: a small CRUD app with a login and a database).

▶️ **[Watch the 45-second demo](demo/lendlah-demo.webm)**: log in, list an item, borrow it as a neighbour, get refused when editing someone else's item, return it.

## The three limits

| | |
|---|---|
| **One record** | **Item**: title, description, owner, and who has borrowed it (if anyone) |
| **One shared action** | **Borrow**: any member can borrow someone else's available item, then return it |
| **One rule** | **Everyone in the group can view every item; only the item's owner can edit or delete it** |

The rule is enforced on the server, not just by hiding buttons. A neighbour who tries to edit someone else's item gets `403 Only the owner can change this item`.

There's also:
- **Login:** username and password. Passwords are hashed with scrypt, and sessions are kept in the database.
- **Invite code:** signup needs the block's invite code, so strangers can't join. See [Invite code](#invite-code).
- **Database:** SQLite, using Node's built-in `node:sqlite`, so there's nothing to install.
- **Group size:** capped at **10 members**. The 11th signup is refused.
- **Returns:** the borrower or the owner can mark an item returned.
- **Deleting:** an item can't be deleted while it's on loan.

## Quick start

Requires **Node 22.13+**.

```bash
npm install
npm run seed     # optional: 3 demo neighbours + 6 items
npm start        # http://localhost:3000
```

## Invite code

Signup is refused unless the form's **Invite code** matches the server's `INVITE_CODE` environment variable. The check is constant-time, and the code is never shown back on the page.

- **Local dev and workshops:** if `INVITE_CODE` is not set, the server uses the documented dev code `lendlah-dev` and prints a warning at startup. `npm start` still works with no setup.
- **Production:** with `NODE_ENV=production`, the server refuses to start unless `INVITE_CODE` is set. It never falls back to the public dev code. Set your own code first, for example `INVITE_CODE=some-long-secret NODE_ENV=production npm start` (PowerShell: `$env:INVITE_CODE="some-long-secret"; $env:NODE_ENV="production"; npm start`).
- Leading and trailing spaces in `INVITE_CODE` and in the form are ignored, so a pasted code still works.
- Existing members log in as before. The code only gates new signups. The seed script creates members directly and doesn't need it.

Demo logins (test data from `scripts/seed.js`):

| Username | Unit | Password |
|---|---|---|
| alice | #03-07 | lendlah123 |
| bob | #05-12 | lendlah123 |
| chen | #08-21 | lendlah123 |

## Tests

```bash
npm test
```

There are 50 tests, using `node:test`. They cover:
- signup and login, including the invite code, the 10-member cap and usernames that differ only in case
- sessions
- the owner-only rule, tested directly and over HTTP
- borrow and return, including double borrows and returns by someone who isn't the borrower or owner
- input limits
- HTML escaping
- bad item IDs
- malformed cookies, URLs, oversized forms, repeated fields and cross-site form posts
- re-seeding a database that is in use

## Demo video

```bash
npx playwright install chromium   # first time only
npm run demo                      # writes demo/lendlah-demo.webm
```

The demo script seeds a throwaway database and drives the app in a headless browser while recording a captioned video.

## Project layout

```
src/
  db.js       SQLite connection + schema
  auth.js     signup (10-member cap, invite-code check), password hashing, sessions
  items.js    the item record, borrow/return, and the owner-only rule
  app.js      Express routes → calls auth/items, renders views
  server.js   entry point (PORT, DB_PATH, INVITE_CODE)
views/        EJS pages (login, signup, board, item form, error)
public/       stylesheet
scripts/      seed.js, demo.js
test/         auth, items, and HTTP tests
docs/         design spec and implementation plan
```
