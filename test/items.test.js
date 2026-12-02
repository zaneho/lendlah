import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import {
  listItems, getItem, createItem, updateItem, deleteItem, borrowItem, returnItem,
} from '../src/items.js';

let db, alice, bob, chen, drill;
beforeEach(() => {
  db = openDb(':memory:');
  alice = createUser(db, { username: 'alice', unit: '#03-07', password: 'password1' });
  bob = createUser(db, { username: 'bob', unit: '#05-12', password: 'password1' });
  chen = createUser(db, { username: 'chen', unit: '#08-21', password: 'password1' });
  drill = createItem(db, alice.id, { title: 'Cordless drill', description: 'Comes with bits' });
});

test('owner can create, edit and delete an available item', () => {
  assert.equal(drill.title, 'Cordless drill');
  assert.equal(drill.owner_username, 'alice');
  assert.equal(drill.owner_unit, '#03-07');
  assert.equal(drill.borrower_id, null);

  const edited = updateItem(db, alice.id, drill.id, { title: 'Cordless drill (18V)', description: 'Bits included' });
  assert.equal(edited.title, 'Cordless drill (18V)');
  assert.equal(edited.description, 'Bits included');

  deleteItem(db, alice.id, drill.id);
  assert.equal(getItem(db, drill.id), null);
});

test('every member sees every item, newest first', () => {
  createItem(db, bob.id, { title: 'Rice cooker', description: '' });
  const titles = listItems(db).map((i) => i.title);
  assert.deepEqual(titles, ['Rice cooker', 'Cordless drill']);
});

test('non-owner cannot edit or delete', () => {
  assert.throws(() => updateItem(db, bob.id, drill.id, { title: 'Mine now', description: '' }),
    { status: 403, message: 'Only the owner can change this item' });
  assert.throws(() => deleteItem(db, bob.id, drill.id),
    { status: 403, message: 'Only the owner can change this item' });
  assert.equal(getItem(db, drill.id).title, 'Cordless drill');
});

test("a member can borrow someone else's available item", () => {
  const item = borrowItem(db, bob.id, drill.id);
  assert.equal(item.borrower_id, bob.id);
  assert.equal(item.borrower_username, 'bob');
  assert.ok(item.borrowed_at > 0);
});

test('cannot borrow your own item', () => {
  assert.throws(() => borrowItem(db, alice.id, drill.id),
    { status: 400, message: "You can't borrow your own item" });
});

test('second borrow of an item on loan is refused and keeps the borrower', () => {
  borrowItem(db, bob.id, drill.id);
  assert.throws(() => borrowItem(db, chen.id, drill.id),
    { status: 409, message: 'Already borrowed by bob' });
  assert.equal(getItem(db, drill.id).borrower_username, 'bob');
});

test('returning an item that is not on loan is a 409 for everyone, including a third member', () => {
  assert.throws(() => returnItem(db, chen.id, drill.id),
    { status: 409, message: 'This item is already back and available' });
  assert.equal(getItem(db, drill.id).borrower_id, null);
});

test('borrowing an item you already have is a no-op success', () => {
  const first = borrowItem(db, bob.id, drill.id);
  const again = borrowItem(db, bob.id, drill.id);
  assert.equal(again.borrower_id, bob.id);
  assert.equal(again.borrowed_at, first.borrowed_at);
});

test('borrower or owner can return; anyone else cannot', () => {
  borrowItem(db, bob.id, drill.id);
  assert.throws(() => returnItem(db, chen.id, drill.id),
    { status: 403, message: 'Only the borrower or owner can return this item' });

  const back = returnItem(db, bob.id, drill.id);
  assert.equal(back.borrower_id, null);
  assert.equal(back.borrowed_at, null);
  assert.throws(() => returnItem(db, alice.id, drill.id),
    { status: 409, message: 'This item is already back and available' });

  borrowItem(db, chen.id, drill.id);
  assert.equal(returnItem(db, alice.id, drill.id).borrower_id, null);
});

test('a return aimed at an earlier loan cannot end a newer one', () => {
  const earlier = borrowItem(db, chen.id, drill.id);
  returnItem(db, chen.id, drill.id);
  borrowItem(db, bob.id, drill.id);

  // alice's board was still showing chen's loan when she clicked "Mark returned"
  assert.throws(() => returnItem(db, alice.id, drill.id, {
    borrowerId: chen.id, borrowedAt: earlier.borrowed_at,
  }), { status: 409, message: 'This loan already ended' });
  assert.equal(getItem(db, drill.id).borrower_id, bob.id);
});

test('a stale return by a previous borrower gets 409, not 403', () => {
  const earlier = borrowItem(db, chen.id, drill.id);
  returnItem(db, chen.id, drill.id);
  borrowItem(db, bob.id, drill.id);

  // chen's old page still shows "Return it" for the loan he already ended
  assert.throws(() => returnItem(db, chen.id, drill.id, {
    borrowerId: chen.id, borrowedAt: earlier.borrowed_at,
  }), { status: 409, message: 'This loan already ended' });
  assert.equal(getItem(db, drill.id).borrower_id, bob.id);
});

test('cannot delete an item while it is on loan', () => {
  borrowItem(db, bob.id, drill.id);
  assert.throws(() => deleteItem(db, alice.id, drill.id),
    { status: 409, message: "Can't delete an item while it's on loan" });
  assert.ok(getItem(db, drill.id));
});

test('item text is trimmed and length-limited', () => {
  assert.throws(() => createItem(db, alice.id, { title: '   ', description: '' }),
    { status: 400, message: 'Title is required' });
  assert.throws(() => createItem(db, alice.id, { title: 'x'.repeat(81), description: '' }),
    { status: 400, message: 'Title must be 80 characters or fewer' });
  assert.throws(() => createItem(db, alice.id, { title: 'Ok', description: 'x'.repeat(501) }),
    { status: 400, message: 'Description must be 500 characters or fewer' });
  assert.throws(() => updateItem(db, alice.id, drill.id, { title: '', description: '' }),
    { status: 400, message: 'Title is required' });
  assert.equal(createItem(db, alice.id, { title: ' Drill ', description: ' bits ' }).title, 'Drill');
  assert.equal(createItem(db, alice.id, { title: 'x'.repeat(80) }).description, '');
});

test('non-string item fields are rejected', () => {
  assert.throws(() => createItem(db, alice.id, { title: ['Drill', 'Saw'], description: '' }),
    { status: 400, message: 'Title is required' });
  assert.throws(() => createItem(db, alice.id, { title: 'Drill', description: ['a', 'b'] }),
    { status: 400, message: 'Description must be text' });
});

test('unknown item id gives 404', () => {
  assert.equal(getItem(db, 999), null);
  for (const fn of [
    () => updateItem(db, alice.id, 999, { title: 'x', description: '' }),
    () => deleteItem(db, alice.id, 999),
    () => borrowItem(db, bob.id, 999),
    () => returnItem(db, bob.id, 999),
  ]) assert.throws(fn, { status: 404, message: 'Item not found' });
});
