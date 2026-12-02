import express from 'express';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { AppError } from './errors.js';
import {
  MAX_MEMBERS, countMembers, createUser, authenticate,
  createSession, getSessionUser, destroySession, inviteMatches,
} from './auth.js';
import {
  listItems, getItem, createItem, updateItem, deleteItem, borrowItem, returnItem, notOwnerError,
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
    res.locals.flashKind = req.cookies.flash_kind === 'error' ? 'error' : 'ok';
    if (req.cookies.flash) {
      res.append('Set-Cookie', cookie('flash', '', 0));
      res.append('Set-Cookie', cookie('flash_kind', '', 0));
    }
    next();
  });

  // Refuse form posts from other sites/ports (login CSRF). Same-origin
  // browser posts and non-browser clients (no Origin header) pass.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (req.method === 'POST' && origin) {
      let host = null;
      try { host = new URL(origin).host; } catch { /* "null" or junk → refuse */ }
      if (host !== req.headers.host) {
        throw new AppError(403, 'Form posts from other sites are not allowed',
          'Open LendLah directly in your browser and try again.');
      }
    }
    next();
  });

  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => { req.body ??= {}; next(); });

  const flash = (res, msg, kind = 'ok') => {
    res.append('Set-Cookie', cookie('flash', msg, 60));
    if (kind === 'error') res.append('Set-Cookie', cookie('flash_kind', 'error', 60));
  };
  // Board actions that hit a routine conflict (already borrowed, not yours, on loan...)
  // go back to the board with an error banner instead of a full-page error.
  // A malformed item id is still a plain 404, so it is parsed outside the try.
  const boardAction = (action) => (req, res) => {
    const id = itemId(req);
    try {
      action(req, res, id);
    } catch (err) {
      // Only routine conflicts (400 / 409) become banners; 403 and 404 use the error page.
      if (!(err instanceof AppError) || (err.status !== 400 && err.status !== 409)) throw err;
      flash(res, err.message, 'error');
      res.redirect('/');
    }
  };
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
    if (item.owner_id !== req.user.id) throw notOwnerError();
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

  app.post('/items/:id/delete', boardAction((req, res, id) => {
    const { title } = deleteItem(db, req.user.id, id);
    flash(res, `Removed “${title}”`);
    res.redirect('/');
  }));

  app.post('/items/:id/borrow', boardAction((req, res, id) => {
    const item = borrowItem(db, req.user.id, id);
    flash(res, `You borrowed “${item.title}”. Collect it from ${item.owner_username} at ${item.owner_unit}.`);
    res.redirect('/');
  }));

  // The form names the loan it ends. A return without it can't say which loan, so the
  // 400 is a board banner ("Refresh the board"), like the other routine refusals.
  app.post('/items/:id/return', boardAction((req, res, id) => {
    const borrowerId = req.body.borrower_id;
    const borrowedAt = req.body.borrowed_at;
    if (!/^\d+$/.test(borrowerId ?? '') || !/^\d+$/.test(borrowedAt ?? '')) {
      throw new AppError(400, 'Refresh the board and try again');
    }
    const loan = { borrowerId: Number(borrowerId), borrowedAt: Number(borrowedAt) };
    const item = returnItem(db, req.user.id, id, loan);
    flash(res, `“${item.title}” is back and available again`);
    res.redirect('/');
  }));

  // ---------- Errors ----------

  app.use((req, res) => {
    res.status(404).render('error', { status: 404, message: 'Page not found' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) {
      return res.status(err.status).render('error', { status: err.status, message: err.message, hint: err.hint });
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
