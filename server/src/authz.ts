import fs from 'node:fs'; import crypto from 'node:crypto'; import jwt from 'jsonwebtoken'; import type express from 'express';
import { HttpError } from './scheduler.js';
/** Signing key: JWT_SECRET from the environment, otherwise a random key generated once and kept in server/.jwt-secret (git-ignored). */
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = new URL('../.jwt-secret', import.meta.url);
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { /* first run */ }
  const s = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}
export const SECRET = loadSecret();
export type Req = express.Request & { user?: any };
export const STAFF = ['admin', 'staff'];
/** Tokens of people who signed out. They stop working at once, even though the token itself has not expired. */
const revoked = new Map<string, number>();
export const revokeToken = (t: string) => { if (!t) return; const now = Date.now(); for (const [k, e] of revoked) if (e < now) revoked.delete(k); revoked.set(t, now + 13 * 3600e3); };
export const tokenOf = (req: express.Request) => (req.headers.authorization ?? '').replace('Bearer ', '') || (req.query.token as string) || '';
export const auth = (...roles: string[]) => (req: Req, _res: any, next: any) => {
  const t = tokenOf(req);
  if (revoked.has(t)) throw new HttpError(401, 'Please sign in');
  try { req.user = jwt.verify(t, SECRET); if (req.user.role === 'owner') req.user.role = 'admin'; } catch { throw new HttpError(401, 'Please sign in'); }
  if (roles.length && !roles.includes(req.user.role)) throw new HttpError(403, 'Not allowed for your role');
  next();
};
