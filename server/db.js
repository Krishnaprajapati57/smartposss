// db.js — Real SQL storage. Uses Postgres when DATABASE_URL is provided,
// otherwise a local SQLite file (Node 22.5+ built-in node:sqlite, no native build).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

const DATABASE_URL = process.env.DATABASE_URL || '';
const USE_POSTGRES = DATABASE_URL.startsWith('postgres');

let pool = null;
let sqlite = null;
// node:sqlite uses one synchronous connection; serialize write transactions.
let sqliteTxQueue = Promise.resolve();

function pgParams(sql) {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
}

export async function initDb() {
  if (USE_POSTGRES) {
    const pg = await import('pg');
    pool = new pg.Pool({
      connectionString: DATABASE_URL,
      ssl: process.env.PGSSL === 'false' ? false : { rejectUnauthorized: false }
    });
  } else {
    // Resolve relative to the project root, not process.cwd(), so the database
    // lands in the same place when started from /server, from the project root,
    // or from inside the Docker container.
    const configured = process.env.SQLITE_PATH || 'data';
    const dir = path.resolve(PROJECT_ROOT, configured);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'smartpos.db');
    sqlite = new DatabaseSync(file);
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    console.log(`[db] SQLite database ready at ${file}`);
  }
  await migrate();
  await seed();
  console.log(`[db] Storage backend: ${USE_POSTGRES ? 'Postgres' : 'SQLite'}`);
}

function schemaStatements() {
  const id = USE_POSTGRES ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  const real = USE_POSTGRES ? 'NUMERIC(12,2)' : 'REAL';
  const ts = USE_POSTGRES ? 'TIMESTAMP' : 'TEXT';
  return [
    `CREATE TABLE IF NOT EXISTS products (
       id ${id},
       barcode TEXT NOT NULL UNIQUE,
       name TEXT NOT NULL,
       price ${real} NOT NULL DEFAULT 0,
       stock INTEGER NOT NULL DEFAULT 0,
       image_url TEXT,
       created_at ${ts} NOT NULL DEFAULT CURRENT_TIMESTAMP
     )`,
    `CREATE TABLE IF NOT EXISTS bills (
       id ${id},
       invoice_no TEXT NOT NULL UNIQUE,
       client_ref TEXT,
       bill_date ${ts} NOT NULL,
       subtotal ${real} NOT NULL DEFAULT 0,
       discount_amt ${real} NOT NULL DEFAULT 0,
       tax_amt ${real} NOT NULL DEFAULT 0,
       total ${real} NOT NULL DEFAULT 0,
       operator TEXT,
       created_at ${ts} NOT NULL DEFAULT CURRENT_TIMESTAMP
     )`,
    `CREATE TABLE IF NOT EXISTS bill_items (
       id ${id},
       bill_id INTEGER NOT NULL,
       barcode TEXT,
       name TEXT,
       price ${real} NOT NULL DEFAULT 0,
       qty INTEGER NOT NULL DEFAULT 1,
       FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE CASCADE
     )`,
    `CREATE TABLE IF NOT EXISTS lookup_cache (
       barcode TEXT PRIMARY KEY,
       payload TEXT NOT NULL,
       fetched_at ${ts} NOT NULL
     )`
  ];
}

// Adds columns/indexes introduced after the first release, for existing databases.
async function ensureBillClientRef() {
  if (USE_POSTGRES) {
    await pool.query('ALTER TABLE bills ADD COLUMN IF NOT EXISTS client_ref TEXT');
    await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_bills_client_ref ON bills(client_ref)');
    return;
  }
  const cols = sqlite.prepare('PRAGMA table_info(bills)').all();
  if (!cols.some(c => c.name === 'client_ref')) {
    sqlite.exec('ALTER TABLE bills ADD COLUMN client_ref TEXT');
  }
  sqlite.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_bills_client_ref ON bills(client_ref)');
}

async function migrate() {
  for (const sql of schemaStatements()) {
    if (USE_POSTGRES) await pool.query(sql);
    else sqlite.exec(sql);
  }
  await ensureBillClientRef();
}

async function seed() {
  const demo = [
    ['890101', 'A4 Spiral Notebook', 65, 50],
    ['890102', 'Gel Pen Pack (Blue)', 45, 80],
    ['890103', 'Organic Green Tea', 140, 30],
    ['890104', 'Whole Wheat Bread', 42, 40],
    ['890105', 'Geometry Box Set', 110, 25],
    ['890106', 'Almond Milk 1L', 185, 20]
  ];
  for (const [barcode, name, price, stock] of demo) {
    const sql = USE_POSTGRES
      ? 'INSERT INTO products (barcode, name, price, stock) VALUES ($1,$2,$3,$4) ON CONFLICT (barcode) DO NOTHING'
      : 'INSERT OR IGNORE INTO products (barcode, name, price, stock) VALUES (?,?,?,?)';
    await query(sql, [barcode, name, price, stock]);
  }
}

// Returns an array of rows for SELECT / INSERT ... RETURNING statements.
export async function query(sql, params = []) {
  if (USE_POSTGRES) {
    const { rows } = await pool.query(pgParams(sql), params);
    return rows;
  }
  return sqlite.prepare(sql).all(...params);
}

export async function run(sql, params = []) {
  if (USE_POSTGRES) {
    await pool.query(pgParams(sql), params);
    return;
  }
  sqlite.prepare(sql).run(...params);
}

// Run several statements atomically. The callback receives a scoped { query, run }
// bound to one transaction, so a failed item insert rolls back its bill as well.
export async function withTransaction(callback) {
  if (USE_POSTGRES) {
    const client = await pool.connect();
    const tx = {
      query: async (sql, params = []) => (await client.query(pgParams(sql), params)).rows,
      run: async (sql, params = []) => { await client.query(pgParams(sql), params); }
    };
    try {
      await client.query('BEGIN');
      const result = await callback(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const runQueued = async () => {
    sqlite.exec('BEGIN IMMEDIATE');
    const tx = {
      query: (sql, params = []) => Promise.resolve(sqlite.prepare(sql).all(...params)),
      run: (sql, params = []) => { sqlite.prepare(sql).run(...params); return Promise.resolve(); }
    };
    try {
      const result = await callback(tx);
      sqlite.exec('COMMIT');
      return result;
    } catch (err) {
      sqlite.exec('ROLLBACK');
      throw err;
    }
  };
  const pending = sqliteTxQueue.then(runQueued, runQueued);
  sqliteTxQueue = pending.catch(() => {});
  return pending;
}

export { USE_POSTGRES };
