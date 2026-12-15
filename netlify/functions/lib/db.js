const { Pool } = require("pg");

let pool = null;

function hasDatabase() {
  return Boolean((process.env.DATABASE_URL || "").trim());
}

function getPool() {
  if (!hasDatabase()) {
    throw new Error("DATABASE_URL is not configured");
  }
  if (!pool) {
    const connStr = process.env.DATABASE_URL.trim();
    const needsSsl = !/localhost|127\.0\.0\.1/i.test(connStr);
    pool = new Pool({
      connectionString: connStr,
      max: 5,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 5000,
      ssl: needsSsl ? { rejectUnauthorized: false } : false,
    });
  }
  return pool;
}

async function query(text, params = [], opts = {}) {
  const timeoutMs = Number(opts && opts.queryTimeoutMs) || 0;
  if (timeoutMs > 0) {
    // pg-level timeout: cancels the query server-side instead of letting a
    // wedged connection hold the pool for the full platform timeout.
    return getPool().query({
      text,
      values: params,
      query_timeout: timeoutMs,
      statement_timeout: timeoutMs,
    });
  }
  return getPool().query(text, params);
}

async function withTx(fn) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const res = await fn(client);
    await client.query("COMMIT");
    return res;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { hasDatabase, getPool, query, withTx };
