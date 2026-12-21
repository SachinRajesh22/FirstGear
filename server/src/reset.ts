import { pool } from './db.js';
import { resetAll } from './setup.js';

// Wipes ALL data (including users) and rebuilds an empty system. Requires --yes.
if (!process.argv.includes('--yes')) {
  console.log('This deletes every record in the database. Run again with --yes to confirm.');
} else {
  await resetAll();
  console.log('Database reset. Open the app and create the admin account.');
}
await pool.end();
