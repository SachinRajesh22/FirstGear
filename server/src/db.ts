import pg from 'pg';
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/firstgear', max: 20 });
export const q = <T = any>(text: string, params: any[] = []) => pool.query(text, params).then(r => r.rows as T[]);
/** Runs fn in a transaction. Retries on deadlock / serialization failures. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>, attempt = 1): Promise<T> {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e: any) { await c.query('ROLLBACK').catch(() => {}); if ((e.code === '40P01' || e.code === '40001') && attempt < 4) { c.release(); return tx(fn, attempt + 1); } throw e; }
  finally { try { c.release(); } catch { /* already released */ } }
}
