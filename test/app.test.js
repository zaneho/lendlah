import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

const INVITE = 'test-invite-code';
let server, base;

beforeEach(async () => {
  const app = createApp(openDb(':memory:'), { inviteCode: INVITE });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(() => new Promise((resolve) => server.close(resolve)));

function post(path, form, cookie) {
  return fetch(base + path, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) },
    body: new URLSearchParams(form).toString(),
  });
}
const get = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: cookie ? { cookie } : {} });

function sidFrom(res) {
  const m = /sid=([0-9a-f]+)/.exec(res.headers.get('set-cookie') ?? '');
  return m ? `sid=${m[1]}` : null;
}

async function signup(username, unit = '#01-01') {
  const res = await post('/signup', { username, unit, password: 'password1', invite: INVITE });
  assert.equal(res.status, 302, `signup ${username} failed`);
  return sidFrom(res);
}

test('logged-out visitors are sent to /login', async () => {
  for (const path of ['/', '/items/new', '/items/1/edit']) {
    const res = await get(path);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/login');
  }
  assert.equal((await get('/login')).status, 200);
  assert.equal((await get('/signup')).status, 200);
});

test('signup logs you in and shows the board', async () => {
  const res = await post('/signup', { username: 'alice', unit: '#03-07', password: 'password1', invite: INVITE });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/');
  const setCookie = res.headers.get('set-cookie');
  assert.match(setCookie, /sid=[0-9a-f]{64}/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);

  const board = await get('/', sidFrom(res));
  assert.equal(board.status, 200);
  const html = await board.text();
  assert.ok(html.includes('alice · #03-07'));
  assert.ok(html.includes('1 / 10 members'));
});

test('signup errors are shown on the form', async () => {
  const res = await post('/signup', { username: 'ab', unit: '#01-01', password: 'password1', invite: INVITE });
  assert.equal(res.status, 400);
  assert.ok((await res.text()).includes('Username must be 3–20 letters, numbers or _'));
});

test('signup without the block invite code is refused and creates no account', async () => {
  const res = await post('/signup', { username: 'mallory', unit: '#01-01', password: 'password1' });
  assert.equal(res.status, 403);
  assert.ok((await res.text()).includes('Invite code is incorrect'));
  assert.equal(res.headers.get('set-cookie'), null);
  const login = await post('/login', { username: 'mallory', password: 'password1' });
  assert.equal(login.status, 401);
});

test('signup with a wrong invite code is refused, even with valid fields', async () => {
  const res = await post('/signup', { username: 'mallory', unit: '#01-01', password: 'password1', invite: 'guess' });
  assert.equal(res.status, 403);
  assert.equal((await post('/login', { username: 'mallory', password: 'password1' })).status, 401);
});

test('the invite code is checked before anything else on signup', async () => {
  // A taken username must not reveal itself to someone without the code.
  await signup('alice');
  const res = await post('/signup', { username: 'alice', unit: '#01-01', password: 'password1' });
  assert.equal(res.status, 403);
});

test('a pasted invite code with stray whitespace still works', async () => {
  const res = await post('/signup', { username: 'alice', unit: '#01-01', password: 'password1', invite: ` ${INVITE}\n` });
  assert.equal(res.status, 302);
});

test('signup page asks for the invite code and does not echo it back', async () => {
  const page = await (await get('/signup')).text();
  assert.ok(page.includes('name="invite"'));
  const bad = await post('/signup', { username: 'ab', unit: '#01-01', password: 'password1', invite: 'hunter2' });
  assert.ok(!(await bad.text()).includes('hunter2'));
});

test('login with the right password starts a session', async () => {
  await signup('alice');
  const res = await post('/login', { username: 'Alice', password: 'password1' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/');
  assert.equal((await get('/', sidFrom(res))).status, 200);
});

test('wrong password shows a generic error', async () => {
  await signup('alice');
  const res = await post('/login', { username: 'alice', password: 'wrongpass' });
  assert.equal(res.status, 401);
  assert.ok((await res.text()).includes('Invalid username or password'));
});

test('non-owner gets 403 on edit/delete over HTTP', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  assert.equal((await post('/items', { title: 'Cordless drill', description: '' }, alice)).status, 302);

  assert.equal((await get('/items/1/edit', bob)).status, 403);
  const upd = await post('/items/1', { title: 'Mine now', description: '' }, bob);
  assert.equal(upd.status, 403);
  assert.ok((await upd.text()).includes('Only the owner can change this item'));
  assert.equal((await post('/items/1/delete', {}, bob)).status, 403);

  const html = await (await get('/', alice)).text();
  assert.ok(html.includes('Cordless drill'));
  assert.ok(!html.includes('Mine now'));
});

test('owner can edit and delete over HTTP', async () => {
  const alice = await signup('alice');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);
  assert.equal((await get('/items/1/edit', alice)).status, 200);
  assert.equal((await post('/items/1', { title: 'Hammer drill', description: '' }, alice)).status, 302);
  assert.ok((await (await get('/', alice)).text()).includes('Hammer drill'));
  assert.equal((await post('/items/1/delete', {}, alice)).status, 302);
  assert.ok(!(await (await get('/', alice)).text()).includes('Hammer drill'));
});

test('add-item validation errors are shown on the form', async () => {
  const alice = await signup('alice');
  const res = await post('/items', { title: '   ', description: '' }, alice);
  assert.equal(res.status, 400);
  assert.ok((await res.text()).includes('Title is required'));
});

test('board shows only allowed buttons', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);

  const bobHtml = await (await get('/', bob)).text();
  assert.ok(bobHtml.includes('action="/items/1/borrow"'));
  assert.ok(!bobHtml.includes('href="/items/1/edit"'));
  assert.ok(!bobHtml.includes('action="/items/1/delete"'));

  const aliceHtml = await (await get('/', alice)).text();
  assert.ok(aliceHtml.includes('href="/items/1/edit"'));
  assert.ok(aliceHtml.includes('action="/items/1/delete"'));
  assert.ok(!aliceHtml.includes('action="/items/1/borrow"'));
});

// The return form carries the loan it ends (borrower + start time) as hidden fields.
function loanFrom(html) {
  const borrower_id = /name="borrower_id" value="(\d+)"/.exec(html)?.[1];
  const borrowed_at = /name="borrowed_at" value="(\d+)"/.exec(html)?.[1];
  assert.ok(borrower_id && borrowed_at, 'return form names the loan');
  return { borrower_id, borrowed_at };
}

test('borrow and return over HTTP', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);

  assert.equal((await post('/items/1/borrow', {}, bob)).status, 302);
  const lent = await (await get('/', alice)).text();
  assert.ok(lent.includes('Borrowed by bob'));
  assert.ok(!lent.includes('action="/items/1/delete"'), 'delete hidden while on loan');
  assert.ok(lent.includes('action="/items/1/return"'), 'owner can mark returned');

  assert.equal((await post('/items/1/return', loanFrom(lent), bob)).status, 302);
  assert.ok((await (await get('/', bob)).text()).includes('Available'));
});

test('a return without loan fields is refused and the loan stays', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);
  await post('/items/1/borrow', {}, bob);

  // A board action: the missing fields come back as a banner asking for a refresh.
  const res = await post('/items/1/return', {}, bob);
  assert.equal(res.status, 302);
  assert.match(res.headers.get('set-cookie'), /flash=Refresh%20the%20board/);
  assert.match(res.headers.get('set-cookie'), /flash_kind=error/);
  assert.ok((await (await get('/', alice)).text()).includes('Borrowed by bob'));
});

test('a stale Mark returned cannot end a newer loan', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  const chen = await signup('chen');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);

  await post('/items/1/borrow', {}, chen);
  const staleBoard = await (await get('/', alice)).text(); // alice's page, left open
  await post('/items/1/return', loanFrom(await (await get('/', chen)).text()), chen);
  assert.equal((await post('/items/1/borrow', {}, bob)).status, 302);

  const res = await post('/items/1/return', loanFrom(staleBoard), alice);
  assert.equal(res.status, 302);
  assert.match(res.headers.get('set-cookie'), /flash_kind=error/);
  assert.ok((await (await get('/', alice)).text()).includes('Borrowed by bob'));
});

test('bad item ids give 404', async () => {
  const alice = await signup('alice');
  assert.equal((await get('/items/999/edit', alice)).status, 404);
  assert.equal((await get('/items/abc/edit', alice)).status, 404);
  assert.equal((await post('/items/abc/borrow', {}, alice)).status, 404);
});

test('item text is HTML-escaped', async () => {
  const alice = await signup('alice');
  await post('/items', { title: '<script>alert(1)</script>', description: '' }, alice);
  const html = await (await get('/', alice)).text();
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('<script>alert(1)'));
});

test('a malformed cookie is ignored instead of crashing', async () => {
  const login = await get('/login', 'x=%');
  assert.equal(login.status, 200);
  const board = await get('/', 'x=%; flash=%E0');
  assert.equal(board.status, 302);
  assert.equal(board.headers.get('location'), '/login');
});

test('oversized form bodies get a clean 413, not a stack trace', async () => {
  const alice = await signup('alice');
  const res = await post('/items', { title: 'x', description: 'y'.repeat(200_000) }, alice);
  assert.equal(res.status, 413);
  const html = await res.text();
  assert.ok(html.includes('LendLah'));
  assert.ok(!/node_modules|\.js:\d+/.test(html), 'no stack trace in the page');
});

test('a malformed percent path is a 400, not a 500', async () => {
  const alice = await signup('alice');
  assert.equal((await get('/items/%E0/edit', alice)).status, 400);
});

test('static files do not consume the flash message', async () => {
  const res = await get('/style.css', 'flash=hello');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('set-cookie'), null);
});

test('a malformed static path is handled without a 500', async () => {
  const res = await get('/%E0.css');
  assert.ok(res.status < 500, `got ${res.status}`);
  const alice = await signup('alice');
  const loggedIn = await get('/%E0.css', alice);
  assert.equal(loggedIn.status, 404);
  assert.ok((await loggedIn.text()).includes('Page not found'));
});

test('a POST without a form body is handled, not a 500', async () => {
  const login = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual' });
  assert.equal(login.status, 401);
  const signupRes = await fetch(`${base}/signup`, { method: 'POST', redirect: 'manual' });
  assert.equal(signupRes.status, 403); // no invite code, so refused before field checks
  const alice = await signup('alice');
  const item = await fetch(`${base}/items`, { method: 'POST', redirect: 'manual', headers: { cookie: alice } });
  assert.equal(item.status, 400);
});

test('repeated form fields are rejected, not joined', async () => {
  const alice = await signup('alice');
  const res = await fetch(`${base}/items`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: alice, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'title=Drill&title=Saw',
  });
  assert.equal(res.status, 400);
  assert.ok(!(await (await get('/', alice)).text()).includes('Drill,Saw'));
});

test('emoji titles get a whole emoji in the thumbnail', async () => {
  const alice = await signup('alice');
  await post('/items', { title: '🔧 Wrench set', description: '' }, alice);
  const html = await (await get('/', alice)).text();
  assert.match(html, /<div class="thumb" aria-hidden="true">🔧<\/div>/);
});

test('logging in again ends the previous session', async () => {
  const alice = await signup('alice');
  await signup('bob');
  const res = await post('/login', { username: 'bob', password: 'password1' }, alice);
  assert.equal(res.status, 302);
  const old = await get('/', alice);
  assert.equal(old.status, 302);
  assert.equal(old.headers.get('location'), '/login');
});

test('cross-site form posts are refused', async () => {
  await signup('alice');
  const res = await fetch(`${base}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/x-www-form-urlencoded' },
    body: 'username=alice&password=password1',
  });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('set-cookie'), null);
  const same = await fetch(`${base}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: base, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'username=alice&password=password1',
  });
  assert.equal(same.status, 302);
});

test('logout ends the session', async () => {
  const alice = await signup('alice');
  const out = await post('/logout', {}, alice);
  assert.equal(out.status, 302);
  assert.equal(out.headers.get('location'), '/login');
  const res = await get('/', alice);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login');
});
