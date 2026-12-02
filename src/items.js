import { AppError } from './errors.js';

// The one record type: an item a neighbour is happy to lend.
// The one shared action: borrow (and return).
// The one rule: everyone can view every item; only the owner can edit or delete it.

const SELECT_ITEM = `
  SELECT i.id, i.title, i.description, i.owner_id,
         o.username AS owner_username, o.unit AS owner_unit,
         i.borrower_id, b.username AS borrower_username, i.borrowed_at,
         i.created_at, i.updated_at
  FROM items i
  JOIN users o ON o.id = i.owner_id
  LEFT JOIN users b ON b.id = i.borrower_id`;

const toView = (row) => (row ? { ...row } : null);

function cleanFields({ title, description } = {}) {
  // Form fields sent twice arrive as arrays; treat anything non-string as invalid.
  if (description !== undefined && typeof description !== 'string') {
    throw new AppError(400, 'Description must be text');
  }
  const t = typeof title === 'string' ? title.trim() : '';
  const d = (description ?? '').trim();
  if (!t) throw new AppError(400, 'Title is required');
  if (t.length > 80) throw new AppError(400, 'Title must be 80 characters or fewer');
  if (d.length > 500) throw new AppError(400, 'Description must be 500 characters or fewer');
  return { title: t, description: d };
}

function mustGet(db, id) {
  const item = getItem(db, id);
  if (!item) throw new AppError(404, 'Item not found');
  return item;
}

export const OWNER_ONLY_HINT =
  'Everyone in the group can see every item, but only the person who listed it can change it.';

export const notOwnerError = () =>
  new AppError(403, 'Only the owner can change this item', OWNER_ONLY_HINT);

function mustOwn(item, userId) {
  if (item.owner_id !== userId) throw notOwnerError();
}

export function listItems(db) {
  return db.prepare(`${SELECT_ITEM} ORDER BY i.created_at DESC, i.id DESC`).all().map(toView);
}

export function getItem(db, id) {
  return toView(db.prepare(`${SELECT_ITEM} WHERE i.id = ?`).get(id));
}

export function createItem(db, userId, fields) {
  const { title, description } = cleanFields(fields);
  const now = Date.now();
  const { lastInsertRowid } = db
    .prepare('INSERT INTO items (owner_id, title, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, title, description, now, now);
  return getItem(db, Number(lastInsertRowid));
}

export function updateItem(db, userId, itemId, fields) {
  mustOwn(mustGet(db, itemId), userId);
  const { title, description } = cleanFields(fields);
  db.prepare('UPDATE items SET title = ?, description = ?, updated_at = ? WHERE id = ?')
    .run(title, description, Date.now(), itemId);
  return getItem(db, itemId);
}

export function deleteItem(db, userId, itemId) {
  const item = mustGet(db, itemId);
  mustOwn(item, userId);
  if (item.borrower_id !== null) throw new AppError(409, "Can't delete an item while it's on loan");
  db.prepare('DELETE FROM items WHERE id = ?').run(itemId);
  return item;
}

export function borrowItem(db, userId, itemId) {
  // One conditional UPDATE, so two borrowers can never both "win".
  const { changes } = db.prepare(`
    UPDATE items SET borrower_id = ?, borrowed_at = ?
    WHERE id = ? AND borrower_id IS NULL AND owner_id != ?`)
    .run(userId, Date.now(), itemId, userId);
  if (changes === 0) {
    const item = mustGet(db, itemId);
    // A double-click or retry: the borrow already happened, so treat it as success.
    if (item.borrower_id === userId) return item;
    if (item.owner_id === userId) throw new AppError(400, "You can't borrow your own item");
    throw new AppError(409, `Already borrowed by ${item.borrower_username}`);
  }
  return getItem(db, itemId);
}

// `loan` names the loan being ended ({ borrowerId, borrowedAt }), so a return
// sent from an out-of-date page can't end someone else's newer loan.
// Without it, the return applies to whichever loan is current.
// Limitation: a loan is identified by (borrower, borrow time in ms), so the same
// user re-borrowing within the same millisecond would look like the same loan.
export function returnItem(db, userId, itemId, loan) {
  const item = mustGet(db, itemId);
  // Not on loan: a repeat (double-click) or a stale board. Refuse for everyone with a
  // 409, which the board shows as a gentle banner; nothing changes.
  if (item.borrower_id === null) throw new AppError(409, 'This item is already back and available');
  const expected = loan ?? { borrowerId: item.borrower_id, borrowedAt: item.borrowed_at };
  // Check the loan before the permission rule: a stale request from the previous
  // borrower is a stale loan (409), not a permission problem (403).
  if (expected.borrowerId !== item.borrower_id || expected.borrowedAt !== item.borrowed_at) {
    throw new AppError(409, 'This loan already ended');
  }
  if (userId !== item.borrower_id && userId !== item.owner_id) {
    throw new AppError(403, 'Only the borrower or owner can return this item');
  }
  const { changes } = db.prepare(`
    UPDATE items SET borrower_id = NULL, borrowed_at = NULL
    WHERE id = ? AND borrower_id = ? AND borrowed_at = ?`)
    .run(itemId, expected.borrowerId, expected.borrowedAt);
  if (changes === 0) throw new AppError(409, 'This loan already ended');
  return getItem(db, itemId);
}
