import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

// Board-action UX from issue #9: repeats get a gentle banner, conflicts land on the
// board with an error flash, signup is hidden when the group is full, and 403 hints
// match the cause.

const INVITE = 'test-invite-code';
let server, base;

beforeEach(async () => {
  const app = createApp(openDb(':memory:'), { inviteCode: INVITE });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(() => new Promise((resolve) => server.close(resolve)));

function post(path, form, cookie, headers = {}) {
  return fetch(base + path, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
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

// The return form carries the loan it ends (borrower + start time) as hidden fields.
function loanFrom(html) {
  const borrower_id = /name="borrower_id" value="(\d+)"/.exec(html)?.[1];
  const borrowed_at = /name="borrowed_at" value="(\d+)"/.exec(html)?.[1];
  assert.ok(borrower_id && borrowed_at, 'return form names the loan');
  return { borrower_id, borrowed_at };
}

test('a double-click Return by the borrower lands on the board with a gentle banner', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);
  await post('/items/1/borrow', {}, bob);
  const loan = loanFrom(await (await get('/', bob)).text());

  const first = await post('/items/1/return', loan, bob);
  assert.equal(first.status, 302);
  assert.doesNotMatch(first.headers.get('set-cookie') ?? '', /flash_kind=error/);
  assert.ok((await (await get('/', bob)).text()).includes('Available'));

  const second = await post('/items/1/return', loan, bob);
  assert.equal(second.status, 302);
  assert.equal(second.headers.get('location'), '/');
  assert.match(second.headers.get('set-cookie'), /flash=This%20item%20is%20already%20back/);
  assert.match(second.headers.get('set-cookie'), /flash_kind=error/);
  assert.ok((await (await get('/', bob)).text()).includes('Available'));
});

test('a double-click Mark returned on a stale page never ends a newer loan', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  const chen = await signup('chen');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);
  await post('/items/1/borrow', {}, bob);
  const staleLoan = loanFrom(await (await get('/', alice)).text()); // alice's page, left open

  assert.equal((await post('/items/1/return', staleLoan, alice)).status, 302); // first click
  const again = await post('/items/1/return', staleLoan, alice); // double-click
  assert.equal(again.status, 302);
  assert.match(again.headers.get('set-cookie'), /flash=This%20item%20is%20already%20back/);

  assert.equal((await post('/items/1/borrow', {}, chen)).status, 302); // a newer loan starts
  const stale = await post('/items/1/return', staleLoan, alice);
  assert.equal(stale.status, 302);
  assert.match(stale.headers.get('set-cookie'), /flash=This%20loan%20already%20ended/);
  assert.match(stale.headers.get('set-cookie'), /flash_kind=error/);
  assert.ok((await (await get('/', alice)).text()).includes('Borrowed by chen'), 'newer loan untouched');
});

test('a conflicting board action redirects to the board with an error flash', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  const chen = await signup('chen');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);
  await post('/items/1/borrow', {}, bob);

  const borrowRes = await post('/items/1/borrow', {}, chen);
  assert.equal(borrowRes.status, 302);
  assert.equal(borrowRes.headers.get('location'), '/');
  const borrowCookie = borrowRes.headers.get('set-cookie');
  assert.match(borrowCookie, /flash=Already%20borrowed%20by%20bob/);
  assert.match(borrowCookie, /flash_kind=error/);

  const delRes = await post('/items/1/delete', {}, alice);
  assert.equal(delRes.status, 302);
  assert.equal(delRes.headers.get('location'), '/');
  assert.match(delRes.headers.get('set-cookie'), /flash_kind=error/);

  // The next board render shows the conflict as an error banner.
  const board = await get('/', `${chen}; flash=Already%20borrowed%20by%20bob; flash_kind=error`);
  assert.equal(board.status, 200);
  assert.ok((await board.text()).includes('flash-error'));
});

test('signup form and link are hidden once the group is full', async () => {
  for (let i = 1; i <= 10; i++) await signup(`user${i}`);

  const signupHtml = await (await get('/signup')).text();
  assert.ok(!signupHtml.includes('action="/signup"'), 'no signup form when full');
  assert.ok(!signupHtml.includes('name="invite"'), 'no invite field when full');
  assert.ok(signupHtml.includes('group is full'));

  const loginHtml = await (await get('/login')).text();
  assert.ok(!loginHtml.includes('href="/signup"'), 'no signup link when full');
  assert.ok(!loginHtml.includes('spots left'));
});

test('a cross-site 403 does not claim the item is owner-only', async () => {
  const res = await post('/login', { username: 'x', password: 'y' }, null, { origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  const html = await res.text();
  assert.ok(html.includes('Form posts from other sites are not allowed'));
  assert.ok(!html.includes('only the person who listed it'), 'no ownership hint on a cross-site 403');
  assert.ok(html.includes('href="/login"'), 'logged-out visitors are offered login');
});

const OWNER_HINT = 'Everyone in the group can see every item, but only the person who listed it can change it.';

test('a non-owner opening the edit page gets the ownership explanation', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);

  const res = await get('/items/1/edit', bob);
  assert.equal(res.status, 403);
  assert.ok((await res.text()).includes(OWNER_HINT));
});

test('board banners use role=alert for errors and role=status for normal flashes', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);

  const errHtml = await (await get('/', `${bob}; flash=Nope; flash_kind=error`)).text();
  assert.match(errHtml, /class="flash flash-error" role="alert"/);

  const okHtml = await (await get('/', `${bob}; flash=Yay`)).text();
  assert.match(okHtml, /class="flash" role="status"/);
});

test('a non-owner delete is a plain 403, not a board banner', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);

  const res = await post('/items/1/delete', {}, bob);
  assert.equal(res.status, 403);
  assert.ok((await res.text()).includes('Only the owner can change this item'));
});

test('a third member returning an item that is already back gets the banner and nothing changes', async () => {
  const alice = await signup('alice');
  const bob = await signup('bob');
  const chen = await signup('chen');
  await post('/items', { title: 'Cordless drill', description: '' }, alice);
  await post('/items/1/borrow', {}, bob);
  const loan = loanFrom(await (await get('/', bob)).text());
  await post('/items/1/return', loan, bob);

  const res = await post('/items/1/return', loan, chen);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/');
  assert.match(res.headers.get('set-cookie'), /flash_kind=error/);
  assert.ok((await (await get('/', bob)).text()).includes('Available'));
});
