# LendLah — design

Date: 2026-12-02 · Status: awaiting approval

## Intent

A pocket-sized, Carousell-style board for borrowing and lending within one
block. At most ten neighbours log in, list things they're happy to lend, and
borrow each other's things. It's a workshop submission (Tinkertanker Agentic
Engineering, Project 3), so it must:

- run on a laptop with one command, with no external accounts or keys
- live in a public GitHub repo
- be easy to show in a short recorded demo
- stay deliberately small: **one record type, one shared action, one access rule,
  plus a login and a database**

## Scope

| Limit | Choice |
|---|---|
| One record | **Item**: title, description, owner, borrower (empty = available), timestamps |
| One shared action | **Borrow**: any member can borrow someone else's available item, then return it |
| One rule | **Everyone in the group can view every item; only the item's owner can edit or delete it** |
| Login | Username + password; a signup page; the group is capped at **10 members** |
| Database | SQLite file (Node 22's built-in `node:sqlite`) |

### Behaviour details (my calls, open to correction)

- **Borrow**: only when the item is available and you're not its owner.
- **Return**: the current borrower or the owner can mark it returned (the
  owner may get it back in person).
- **Delete** is blocked while an item is out on loan, so nothing goes missing
  from the record. **Edit** is allowed anytime (owner only).
- **Signup** is refused once 10 members exist ("This block's group is full").
- Each member also gives their **unit number** (e.g. `#05-12`), shown on their
  items so borrowers know where to collect.
- The rule is enforced **on the server**, not just by hiding buttons: a
  non-owner who sends an edit/delete request gets `403 Forbidden`.
- Logged-out visitors see only the login/signup pages.

## Approaches considered

1. **Node + Express + built-in SQLite, server-rendered pages: chosen.** One
   `npm install && npm start`, no native modules to compile on Windows,
   Playwright (same toolchain) drives both the tests' browser check and the
   recorded demo.
2. **Python Flask + SQLite**: equally simple; no advantage here beyond
   language preference.
3. **React front end + hosted auth/DB (e.g. Supabase)**: slicker and
   hostable, but needs accounts/keys and has more to break in a live demo.
   Overkill for ten users.

## How it's built

- **Stack**: Node 22, Express, EJS templates, `node:sqlite`. Passwords hashed
  with Node's `crypto.scrypt` (random salt, constant-time compare).
- **Sessions**: random token in an `HttpOnly`, `SameSite=Lax` cookie, stored in
  a `sessions` table, so logins survive a server restart.
- **Tables**: `users(id, username UNIQUE, unit, password_hash, created_at)`,
  `items(id, owner_id, title, description, borrower_id NULL, borrowed_at,
  created_at, updated_at)`, `sessions(token, user_id, expires_at)`.
- **Pages**: login, signup, item board (home), new item, edit item. The board
  shows each item as a card with owner + unit, an *Available* / *Borrowed by X*
  badge, and only the buttons the current user is allowed to use.
- **Seed data**: `npm run seed` creates three demo neighbours with a handful of
  items, so the demo starts with a lived-in board. Demo passwords live in the
  seed script and README (test values only).
- **Tests**: `npm test` uses `node:test` against a throwaway database and
  covers the rule (non-owner edit/delete → 403), borrow/return rules, the
  10-member cap, and the login gate.
- **Demo video**: `npm run demo` runs a Playwright script that drives the app
  in a real browser and records `demo/lendlah-demo.webm`: log in, list an item,
  switch user, borrow it, show a non-owner can't edit, return it.

## Non-goals

Chat/messaging, photos, search/filters, due dates, notifications, password
reset, admin roles, hosting/deployment.

## Anti-goals

- The access rule enforced only in the UI.
- Anything that needs an internet service or API key to run or demo.

## Left to the builder

Visual styling (clean, mobile-friendly, a little Carousell-ish), exact copy,
file layout, and the demo script's pacing.
