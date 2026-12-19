import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
const dir = process.env.PGDATA_DIR ?? 'D:/firstgear/pgdata';
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port: 5433, persistent: true });
if (!fs.existsSync(dir + '/PG_VERSION')) await pg.initialise();
await pg.start();
try { await pg.createDatabase('firstgear'); } catch { /* exists */ }
console.log('Postgres ready on 5433');
process.on('SIGINT', async () => { await pg.stop(); process.exit(0); });
setInterval(() => {}, 1 << 30);
