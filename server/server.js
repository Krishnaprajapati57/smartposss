// server.js — SmartPOS REST API + static frontend hosting
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDb, query, run, withTransaction, PROJECT_ROOT } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

// PIN login issues a signed, self-contained token. No server-side sessions, so
// restarts and multi-instance deploys do not invalidate logged-in devices.
const LOGIN_PIN = process.env.SMARTPOS_PIN || '1234';
const TOKEN_SECRET = process.env.SMARTPOS_SECRET || 'smartpos-change-this-secret-in-production';
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const AUTH_ENABLED = process.env.SMARTPOS_AUTH !== 'false';

await initDb();

const app = express();
app.disable('x-powered-by');
app.use(cors({
  origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : '*'
}));
app.use(express.json({ limit: '1mb' }));

const number = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

function sign(payload) {
  return crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
}

function issueToken() {
  const payload = Buffer.from(JSON.stringify({ v: 1, exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function tokenIsValid(token) {
  try {
    const [payload, signature] = String(token || '').split('.');
    if (!payload || !signature) return false;
    const expected = sign(payload);
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return claims.v === 1 && typeof claims.exp === 'number' && claims.exp > Date.now();
  } catch {
    return false;
  }
}

function pinMatches(value) {
  const a = Buffer.from(String(value ?? ''));
  const b = Buffer.from(LOGIN_PIN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- Auth (public) ----------
app.post('/api/login', (req, res) => {
  if (!pinMatches(req.body?.pin)) return res.status(401).json({ error: 'Invalid PIN' });
  res.json({ token: issueToken(), operator: req.body?.operator || null });
});

// ---------- Health (public, used by uptime checks and the ⚙ Test button) ----------
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'SmartPOS API', time: new Date().toISOString() });
});

// Everything below this line requires a valid token (unless SMARTPOS_AUTH=false).
app.use('/api', (req, res, next) => {
  if (!AUTH_ENABLED) return next();
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!tokenIsValid(token)) return res.status(401).json({ error: 'Unauthorized' });
  next();
});

// ---------- Products ----------
app.get('/api/products', async (_req, res) => {
  try {
    const rows = await query('SELECT * FROM products ORDER BY name ASC');
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/products/:barcode', async (req, res) => {
  try {
    const rows = await query('SELECT * FROM products WHERE barcode = ? LIMIT 1', [req.params.barcode]);
    if (!rows.length) return res.status(404).json({ error: 'Product not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/products', async (req, res) => {
  try {
    const { barcode, name, price, stock, imageUrl } = req.body || {};
    if (!barcode || !name) return res.status(400).json({ error: 'barcode and name are required' });
    const rows = await query(
      `INSERT INTO products (barcode, name, price, stock, image_url)
       VALUES (?, ?, ?, ?, ?) RETURNING *`,
      [String(barcode).trim(), String(name).trim(), number(price), number(stock, 0), imageUrl || null]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(409).json({ error: err.message.includes('UNIQUE') ? 'Barcode already exists' : err.message });
  }
});

app.put('/api/products/:barcode', async (req, res) => {
  try {
    const { name, price, stock, imageUrl } = req.body || {};
    const rows = await query(
      `UPDATE products SET name = ?, price = ?, stock = ?, image_url = ?
       WHERE barcode = ? RETURNING *`,
      [String(name).trim(), number(price), number(stock, 0), imageUrl || null, req.params.barcode]
    );
    if (!rows.length) return res.status(404).json({ error: 'Product not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/products/:barcode', async (req, res) => {
  try {
    await run('DELETE FROM products WHERE barcode = ?', [req.params.barcode]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- Live barcode lookup (real product data from Open Food Facts) ----------
async function lookupBarcode(code) {
  const cached = await query(
    'SELECT payload, fetched_at FROM lookup_cache WHERE barcode = ? LIMIT 1', [code]
  );
  if (cached.length && Date.now() - new Date(cached[0].fetched_at).getTime() < 7 * 864e5) {
    return { ...JSON.parse(cached[0].payload), cached: true };
  }

  const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json` +
    `?fields=product_name,product_name_en,generic_name,brands,quantity,image_front_url`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': 'SmartPOS-Billing/1.0 (barcode lookup for own store)' }
  });
  if (!response.ok) throw new Error(`Lookup service returned ${response.status}`);
  const data = await response.json();
  const p = data.product || {};
  const result = {
    found: data.status === 1,
    barcode: code,
    name: p.product_name || p.product_name_en || p.generic_name || '',
    brand: p.brands || '',
    quantity: p.quantity || '',
    imageUrl: p.image_front_url || '',
    source: 'Open Food Facts'
  };
  await run(
    `INSERT INTO lookup_cache (barcode, payload, fetched_at) VALUES (?, ?, ?)
     ON CONFLICT(barcode) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`,
    [code, JSON.stringify(result), new Date().toISOString()]
  ).catch(async () => {
    // SQLite fallback for upsert
    await run('DELETE FROM lookup_cache WHERE barcode = ?', [code]);
    await run('INSERT INTO lookup_cache (barcode, payload, fetched_at) VALUES (?, ?, ?)',
      [code, JSON.stringify(result), new Date().toISOString()]);
  });
  return result;
}

app.get('/api/lookup/:barcode', async (req, res) => {
  try {
    const result = await lookupBarcode(req.params.barcode);
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: 'Live lookup failed', detail: err.message });
  }
});

// ---------- Bills ----------
function newInvoiceNo() {
  const time = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `INV-${time}-${rand}`;
}

async function uniqueInvoice(db) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = newInvoiceNo();
    const taken = await db.query('SELECT 1 FROM bills WHERE invoice_no = ? LIMIT 1', [candidate]);
    if (!taken.length) return candidate;
  }
  throw new Error('Could not generate a unique invoice number');
}

// `db` is either the normal query/run pair or a transaction-scoped pair.
async function saveBill(body, db) {
  const backend = db || { query, run };
  const clientRef = String(body.clientRef || body.client_ref || '').trim() || crypto.randomUUID();

  // Replaying an offline queued bill returns the original instead of duplicating it.
  const prior = await backend.query('SELECT * FROM bills WHERE client_ref = ? LIMIT 1', [clientRef]);
  if (prior.length) {
    const items = await backend.query('SELECT * FROM bill_items WHERE bill_id = ?', [prior[0].id]);
    return { ...prior[0], items, deduplicated: true };
  }

  const items = Array.isArray(body.items) ? body.items : [];
  const rows = await backend.query(
    `INSERT INTO bills (invoice_no, client_ref, bill_date, subtotal, discount_amt, tax_amt, total, operator)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    [
      await uniqueInvoice(backend),
      clientRef,
      body.date || body.billDate || new Date().toISOString(),
      number(body.subtotal), number(body.discountAmt), number(body.taxAmt), number(body.total),
      body.operator || null
    ]
  );
  const bill = rows[0];

  for (const item of items) {
    const barcode = item.barcode || '';
    const qty = number(item.qty, 1);
    await backend.run(
      'INSERT INTO bill_items (bill_id, barcode, name, price, qty) VALUES (?, ?, ?, ?, ?)',
      [bill.id, barcode, item.name || '', number(item.price), qty]
    );
    // Showroom stock is informational; never go negative for products that were
    // discovered online (stock 0) or sold before their stock was counted.
    if (barcode) {
      await backend.run(
        'UPDATE products SET stock = MAX(0, stock - ?) WHERE barcode = ? AND stock > 0',
        [qty, barcode]
      );
    }
  }
  const withItems = await backend.query('SELECT * FROM bill_items WHERE bill_id = ?', [bill.id]);
  return { ...bill, items: withItems };
}

app.post('/api/bills', async (req, res) => {
  try {
    const bill = await withTransaction(tx => saveBill(req.body || {}, tx));
    res.status(201).json(bill);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Bulk endpoint used by the app to upload bills created while offline.
// The whole batch is atomic and client_ref makes retries safe.
app.post('/api/bills/sync', async (req, res) => {
  try {
    const bills = Array.isArray(req.body?.bills) ? req.body.bills : [];
    const saved = await withTransaction(async tx => {
      const results = [];
      // Sequential: two queued copies of the same bill must see the first insert.
      for (const body of bills) results.push(await saveBill(body, tx));
      return results;
    });
    const created = saved.filter(b => !b.deduplicated).length;
    res.json({ saved: saved.length, created, duplicates: saved.length - created, bills: saved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/bills', async (_req, res) => {
  try {
    const bills = await query('SELECT * FROM bills ORDER BY created_at DESC, id DESC');
    const items = await query('SELECT * FROM bill_items');
    const grouped = items.reduce((acc, item) => {
      (acc[item.bill_id] ||= []).push(item);
      return acc;
    }, {});
    res.json(bills.map(b => ({ ...b, items: grouped[b.id] || [] })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/reports', async (_req, res) => {
  try {
    const rows = await query(
      'SELECT COUNT(*) AS totalBills, COALESCE(SUM(total),0) AS totalRevenue, COALESCE(AVG(total),0) AS avgBill FROM bills'
    );
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- Serve the frontend from the same origin ----------
const webDir = path.resolve(PROJECT_ROOT, 'www');
app.use(express.static(webDir));
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(webDir, 'index.html'));
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`SmartPOS API + app running on http://localhost:${PORT}`);
});
