import express from 'express';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { AppError } from './errors.js';
import {
  MAX_MEMBERS, countMembers, createUser, authenticate,
  createSession, getSessionUser, destroySession, inviteMatches,
} from './auth.js';
import {
  listItems, getItem, createItem, updateItem, deleteItem, borrowItem, returnItem,
} from './items.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COOKIE_MAX_AGE = 7 * 24 * 60 * 60; // seconds

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const raw = part.slice(i + 1).trim();
    try { out[part.slice(0, i).trim()] = decodeURIComponent(raw); } catch { /* skip malformed cookie */ }
  }
  return out;
}

const cookie = (name, value, maxAge) =>
  `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

// Route ids must be positive integers; anything else is simply "not found".
function itemId(req) {
  if (!/^\d+$/.test(req.params.id)) throw new AppError(404, 'Item not found');
  return Number(req.params.id);
}

// inviteCode is the block's shared secret that gates signup. It must be non-empty.
export function createApp(db, { inviteCode } = {}) {
  if (typeof inviteCode !== 'string' || inviteCode.length === 0) {
    throw new Error('createApp needs an inviteCode (set INVITE_CODE for the server)');
  }
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', join(ROOT, 'views'));
  app.disable('x-powered-by');

  // Safe defaults so any page (error pages included) can render.
  app.use((req, res, next) => {
    Object.assign(res.locals, { user: null, flash: null, memberCount: 0, maxMembers: MAX_MEMBERS });
    next();
  });

  app.use(express.static(join(ROOT, 'public')));

  // Who is logged in? Plus a one-shot "flash" message for after redirects.
  app.use((req, res, next) => {
    req.cookies = parseCookies(req.headers.cookie);
    req.user = getSessionUser(db, req.cookies.sid);
    res.locals.user = req.user;
    res.locals.memberCount = countMembers(db);
    res.locals.flash = req.cookies.flash || null;
    if (req.cookies.flash) res.append('Set-Cookie', cookie('flash', '', 0));
    next();
  });

  // Refuse form posts from other sites/ports (login CSRF). Same-origin
  // browser posts and non-browser clients (no Origin header) pass.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (req.method === 'POST' && origin) {
      let host = null;
      try { host = new URL(origin).host; } catch { /* "null" or junk → refuse */ }
      if (host !== req.headers.host) throw new AppError(403, 'Form posts from other sites are not allowed');
    }
    next();
  });

  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => { req.body ??= {}; next(); });

  const flash = (res, msg) => res.append('Set-Cookie', cookie('flash', msg, 60));
  const startSession = (res, userId) =>
    res.append('Set-Cookie', cookie('sid', createSession(db, userId), COOKIE_MAX_AGE));

  // ---------- Login / signup (the only pages logged-out visitors can see) ----------

  app.get('/login', (req, res) => {
    if (req.user) return res.redirect('/');
    res.render('login', { error: null, values: {} });
  });

  app.post('/login', (req, res) => {
    const user = authenticate(db, req.body.username, req.body.password);
    if (!user) {
      return res.status(401).render('login', {
        error: 'Invalid username or password',
        values: { username: req.body.username },
      });
    }
    destroySession(db, req.cookies.sid);
    startSession(res, user.id);
    res.redirect('/');
  });

  app.get('/signup', (req, res) => {
    if (req.user) return res.redirect('/');
    res.render('signup', { error: null, values: {} });
  });

  app.post('/signup', (req, res) => {
    try {
      if (!inviteMatches(inviteCode, req.body.invite)) throw new AppError(403, 'Invite code is incorrect');
      const user = createUser(db, req.body);
      startSession(res, user.id);
      flash(res, `Welcome to the block, ${user.username}!`);
      res.redirect('/');
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      res.status(err.status).render('signup', {
        error: err.message,
        values: { username: req.body.username, unit: req.body.unit },
      });
    }
  });

  app.post('/logout', (req, res) => {
    destroySession(db, req.cookies.sid);
    res.append('Set-Cookie', cookie('sid', '', 0));
    res.redirect('/login');
  });

  // ---------- Everything below needs a login ----------

  app.use((req, res, next) => (req.user ? next() : res.redirect('/login')));

  app.get('/', (req, res) => {
    const items = listItems(db);
    res.render('board', { items, onLoan: items.filter((i) => i.borrower_id !== null).length });
  });

  app.get('/items/new', (req, res) => {
    res.render('item-form', { item: null, error: null, values: {} });
  });

  app.post('/items', (req, res) => {
    try {
      const item = createItem(db, req.user.id, req.body);
      flash(res, `Listed “${item.title}” for the block`);
      res.redirect('/');
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 400) throw err;
      res.status(400).render('item-form', { item: null, error: err.message, values: req.body });
    }
  });

  app.get('/items/:id/edit', (req, res) => {
    const item = getItem(db, itemId(req));
    if (!item) throw new AppError(404, 'Item not found');
    if (item.owner_id !== req.user.id) throw new AppError(403, 'Only the owner can change this item');
    res.render('item-form', { item, error: null, values: item });
  });

  app.post('/items/:id', (req, res) => {
    const id = itemId(req);
    try {
      const item = updateItem(db, req.user.id, id, req.body);
      flash(res, `Saved changes to “${item.title}”`);
      res.redirect('/');
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 400) throw err;
      res.status(400).render('item-form', { item: getItem(db, id), error: err.message, values: req.body });
    }
  });

  app.post('/items/:id/delete', (req, res) => {
    const { title } = deleteItem(db, req.user.id, itemId(req));
    flash(res, `Removed “${title}”`);
    res.redirect('/');
  });

  app.post('/items/:id/borrow', (req, res) => {
    const item = borrowItem(db, req.user.id, itemId(req));
    flash(res, `You borrowed “${item.title}”. Collect it from ${item.owner_username} at ${item.owner_unit}.`);
    res.redirect('/');
  });

  app.post('/items/:id/return', (req, res) => {
    // The form names the loan it ends; a return without it can't say which loan.
    const borrowerId = req.body.borrower_id;
    const borrowedAt = req.body.borrowed_at;
    if (!/^\d+$/.test(borrowerId ?? '') || !/^\d+$/.test(borrowedAt ?? '')) {
      throw new AppError(400, 'Refresh the board and try again');
    }
    const loan = { borrowerId: Number(borrowerId), borrowedAt: Number(borrowedAt) };
    const item = returnItem(db, req.user.id, itemId(req), loan);
    flash(res, `“${item.title}” is back and available again`);
    res.redirect('/');
  });

  // ---------- Errors ----------

  app.use((req, res) => {
    res.status(404).render('error', { status: 404, message: 'Page not found' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) {
      return res.status(err.status).render('error', { status: err.status, message: err.message });
    }
    // Express/body-parser client errors (bad URL encoding, body too large, ...).
    const status = err.status ?? err.statusCode;
    if (status >= 400 && status < 500) {
      const message = status === 413 ? 'That form was too big to send' : 'That request looked malformed';
      return res.status(status).render('error', { status, message });
    }
    console.error(err);
    res.status(500).render('error', { status: 500, message: 'Something went wrong' });
  });

  return app;
}
