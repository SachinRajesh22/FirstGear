import { pool } from './db.js';
import { ensureSchema } from './setup.js';

// Safe to run any time: builds the schema only if the database is empty, never deletes data.
console.log((await ensureSchema()) ? 'Empty database created. Open the app to create the owner account.' : 'Schema already in place, nothing changed.');
await pool.end();
