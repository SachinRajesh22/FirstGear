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
export const STAFF = ['owner', 'staff'];
export const auth = (...roles: string[]) => (req: Req, _res: any, next: any) => {
  const t = (req.headers.authorization ?? '').replace('Bearer ', '') || (req.query.token as string);
  try { req.user = jwt.verify(t, SECRET); } catch { throw new HttpError(401, 'Please sign in'); }
  if (roles.length && !roles.includes(req.user.role)) throw new HttpError(403, 'Not allowed for your role');
  next();
};
