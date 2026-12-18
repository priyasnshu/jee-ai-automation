import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from '../config/env.js';

const databaseUrl = String(env.DATABASE_URL || '');
const postgres = /^postgres(?:ql)?:\/\//i.test(databaseUrl);
const dbPath = postgres ? null : path.resolve(process.cwd(), databaseUrl);
let sqlite;
let poolPromise;
const txStorage = new AsyncLocalStorage();
let savepointCounter = 0;

export function getDbEngine() {
  return postgres ? 'postgres' : 'sqlite';
}

function getSqlite() {
  if (postgres) throw new Error('getDb() is SQLite-only during the async database transition; use dbGet/dbAll/dbRun/dbExec/dbTransaction.');
  if (!sqlite) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    sqlite = new Database(dbPath);
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('busy_timeout = 5000');
  }
  return sqlite;
}

// Retained for legacy synchronous callers until the remaining migration batches land.
export function getDb() { return getSqlite(); }

async function getPool() {
  if (!postgres) return null;
  if (!poolPromise) {
    poolPromise = import('pg').then(({ Pool }) => {
      const url = new URL(databaseUrl);
      const isNeon = url.hostname.endsWith('.neon.tech') || url.hostname.endsWith('.neon.build');
      const pool = new Pool({
        connectionString: databaseUrl,
        max: 5,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 10_000,
        ...(isNeon ? { ssl: { rejectUnauthorized: false } } : {})
      });
      pool.on('error', error => console.error('Unexpected PostgreSQL pool error:', error.message));
      return pool;
    }).catch(error => { poolPromise = undefined; throw error; });
  }
  return poolPromise;
}

function convertPlaceholders(sql) {
  let output = '', index = 0, state = 'normal';
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i], next = sql[i + 1];
    if (state === 'single' || state === 'double' || state === 'backtick') {
      output += char;
      const end = state === 'single' ? "'" : state === 'double' ? '"' : '`';
      if (char === end) {
        if (next === end) { output += next; i += 1; } else state = 'normal';
      } else if (char === '\\' && state === 'single' && next) { output += next; i += 1; }
      continue;
    }
    if (state === 'line-comment') { output += char; if (char === '\n') state = 'normal'; continue; }
    if (state === 'block-comment') {
      output += char;
      if (char === '*' && next === '/') { output += next; i += 1; state = 'normal'; }
      continue;
    }
    if (char === "'") { state = 'single'; output += char; continue; }
    if (char === '"') { state = 'double'; output += char; continue; }
    if (char === '`') { state = 'backtick'; output += char; continue; }
    if (char === '-' && next === '-') { state = 'line-comment'; output += '--'; i += 1; continue; }
    if (char === '/' && next === '*') { state = 'block-comment'; output += '/*'; i += 1; continue; }
    if (char === '?') { index += 1; output += '$' + index; continue; }
    output += char;
  }
  return output;
}

function sqliteStatement(sql, params) { return getSqlite().prepare(sql); }
async function executeQuery(sql, params = [], mode = 'run', client = null) {
  if (!postgres) {
    const statement = sqliteStatement(sql, params);
    if (mode === 'get') return statement.get(...params);
    if (mode === 'all') return statement.all(...params);
    return statement.run(...params);
  }
  const executor = client || txStorage.getStore() || await getPool();
  const result = await executor.query(convertPlaceholders(sql), params);
  if (mode === 'get') return result.rows[0];
  if (mode === 'all') return result.rows;
  return { changes: result.rowCount, rowCount: result.rowCount, rows: result.rows };
}

export const dbGet = (sql, params = []) => executeQuery(sql, params, 'get');
export const dbAll = (sql, params = []) => executeQuery(sql, params, 'all');
export const dbRun = (sql, params = []) => executeQuery(sql, params, 'run');

export async function dbExec(sql) {
  if (!postgres) return getSqlite().exec(sql);
  const client = txStorage.getStore();
  return (client || await getPool()).query(sql);
}

export async function dbTransaction(asyncFn) {
  if (typeof asyncFn !== 'function') throw new TypeError('dbTransaction requires a callback');
  if (postgres) {
    const activeClient = txStorage.getStore();
    if (activeClient) {
      const savepoint = `sp_${++savepointCounter}`;
      const tx = {
        get: (sql, params = []) => executeQuery(sql, params, 'get', activeClient),
        all: (sql, params = []) => executeQuery(sql, params, 'all', activeClient),
        run: (sql, params = []) => executeQuery(sql, params, 'run', activeClient),
        exec: sql => activeClient.query(sql)
      };
      await activeClient.query(`SAVEPOINT ${savepoint}`);
      try {
        const value = await asyncFn(tx);
        await activeClient.query(`RELEASE SAVEPOINT ${savepoint}`);
        return value;
      } catch (error) {
        try { await activeClient.query(`ROLLBACK TO SAVEPOINT ${savepoint}`); } catch {}
        try { await activeClient.query(`RELEASE SAVEPOINT ${savepoint}`); } catch {}
        throw error;
      }
    }

    const client = await (await getPool()).connect();
    const tx = {
      get: (sql, params = []) => executeQuery(sql, params, 'get', client),
      all: (sql, params = []) => executeQuery(sql, params, 'all', client),
      run: (sql, params = []) => executeQuery(sql, params, 'run', client),
      exec: sql => client.query(sql)
    };
    try {
      await client.query('BEGIN');
      const value = await txStorage.run(client, () => asyncFn(tx));
      await client.query('COMMIT');
      return value;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      throw error;
    } finally { client.release(); }
  }

  const database = getSqlite();
  const tx = {
    get: (sql, params = []) => database.prepare(sql).get(...params),
    all: (sql, params = []) => database.prepare(sql).all(...params),
    run: (sql, params = []) => database.prepare(sql).run(...params),
    exec: sql => database.exec(sql)
  };
  if (database.inTransaction) {
    const savepoint = `sp_${++savepointCounter}`;
    database.exec(`SAVEPOINT ${savepoint}`);
    try {
      const value = await asyncFn(tx);
      database.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return value;
    } catch (error) {
      try { database.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`); } catch {}
      try { database.exec(`RELEASE SAVEPOINT ${savepoint}`); } catch {}
      throw error;
    }
  }

  database.exec('BEGIN');
  try {
    const value = await asyncFn(tx);
    database.exec('COMMIT');
    return value;
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

export async function runMigrations() {
  const dir = path.resolve(process.cwd(), postgres ? 'src/database/migrations-pg' : 'src/database/migrations');
  const files = fs.readdirSync(dir).filter(file => file.endsWith('.sql')).sort();
  await dbExec(postgres
    ? 'CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    : 'CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  const applied = new Set((await dbAll('SELECT id FROM schema_migrations')).map(row => row.id));
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    await dbTransaction(async tx => {
      await tx.exec(sql);
      await tx.run('INSERT INTO schema_migrations (id) VALUES (?)', [file]);
    });
  }
}

export async function checkDbConnection() {
  await dbGet('SELECT 1 AS ok');
  return true;
}

export async function closeDb() {
  if (sqlite) { sqlite.close(); sqlite = undefined; }
  if (poolPromise) { const pool = await poolPromise; await pool.end(); poolPromise = undefined; }
}
