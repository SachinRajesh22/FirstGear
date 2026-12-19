import jwt from 'jsonwebtoken'; import type express from 'express';
import { HttpError } from './scheduler.js';
export const SECRET = process.env.JWT_SECRET ?? 'firstgear-dev-secret';
export type Req = express.Request & { user?: any };
export const STAFF = ['owner', 'staff'];
export const auth = (...roles: string[]) => (req: Req, _res: any, next: any) => {
  const t = (req.headers.authorization ?? '').replace('Bearer ', '') || (req.query.token as string);
  try { req.user = jwt.verify(t, SECRET); } catch { throw new HttpError(401, 'Please sign in'); }
  if (roles.length && !roles.includes(req.user.role)) throw new HttpError(403, 'Not allowed for your role');
  next();
};
